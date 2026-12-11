// 将 OpenAI Chat / Claude Messages / OpenAI Responses / Gemini 的原始请求与响应
// 解析为统一的 { role, text } 消息列表，用于以对话形式展示。

export interface ChatMessage {
  id: number
  role: string
  text: string
}

type Json = Record<string, unknown>

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function stringify(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value)
}

// 单个内容块转文本：文本直接取，图片/工具调用等用简短标记表示。
function partText(part: unknown): string {
  if (typeof part === 'string') return part
  if (!isObject(part)) return ''
  if (typeof part.text === 'string') return part.text
  if (typeof part.thinking === 'string') return `[thinking]\n${part.thinking}`
  switch (part.type) {
    case 'image':
    case 'image_url':
    case 'input_image':
      return '[image]'
    case 'tool_use':
    case 'function_call':
      return `[tool call: ${stringify(part.name)}] ${stringify(part.input ?? part.arguments ?? '')}`
    case 'tool_result':
    case 'function_call_output':
      return `[tool result] ${contentText(part.content ?? part.output)}`
  }
  if (isObject(part.inlineData)) return '[file]'
  if (isObject(part.functionCall)) {
    return `[tool call: ${stringify(part.functionCall.name)}] ${stringify(part.functionCall.args ?? '')}`
  }
  if (isObject(part.functionResponse)) {
    return `[tool result] ${stringify(part.functionResponse.response ?? '')}`
  }
  return ''
}

function contentText(content: unknown): string {
  if (Array.isArray(content)) {
    return content.map(partText).filter(Boolean).join('\n')
  }
  return partText(content)
}

function pushMessage(list: ChatMessage[], role: string, text: string) {
  if (text.trim()) list.push({ id: list.length, role, text })
}

export function parseRequestMessages(raw: string): ChatMessage[] {
  const body = parseJson(raw)
  const messages: ChatMessage[] = []
  if (!isObject(body)) return messages

  // 系统提示词：Claude system / Responses instructions / Gemini systemInstruction
  if (body.system !== undefined) {
    pushMessage(messages, 'system', contentText(body.system))
  }
  if (typeof body.instructions === 'string') {
    pushMessage(messages, 'system', body.instructions)
  }
  const systemInstruction = body.systemInstruction ?? body.system_instruction
  if (isObject(systemInstruction)) {
    pushMessage(messages, 'system', contentText(systemInstruction.parts))
  }

  const list = body.messages ?? body.input ?? body.contents
  if (typeof list === 'string') {
    pushMessage(messages, 'user', list)
    return messages
  }
  if (!Array.isArray(list)) return messages
  for (const item of list) {
    if (!isObject(item)) continue
    let role = typeof item.role === 'string' ? item.role : 'tool'
    if (role === 'model') role = 'assistant'
    const content = item.parts ?? item.content
    const text = content === undefined ? partText(item) : contentText(content)
    pushMessage(messages, role, text)
  }
  return messages
}

// 从单个响应对象（非流式响应或流式中的一个事件）中取出文本增量。
function responseChunkText(chunk: unknown): string {
  if (!isObject(chunk)) return ''
  // OpenAI Chat
  if (Array.isArray(chunk.choices)) {
    return chunk.choices
      .map((choice: unknown) => {
        if (!isObject(choice)) return ''
        const message = isObject(choice.delta) ? choice.delta : choice.message
        if (!isObject(message)) return ''
        return contentText(message.content)
      })
      .join('')
  }
  // Claude 流式
  if (chunk.type === 'content_block_delta' && isObject(chunk.delta)) {
    return String(chunk.delta.text ?? chunk.delta.partial_json ?? '')
  }
  if (chunk.type === 'content_block_start' && isObject(chunk.content_block)) {
    const block = chunk.content_block
    return block.type === 'tool_use'
      ? `[tool call: ${stringify(block.name)}] `
      : ''
  }
  // OpenAI Responses 流式
  if (chunk.type === 'response.output_text.delta') {
    return String(chunk.delta ?? '')
  }
  // Claude 非流式
  if (chunk.type === 'message' && Array.isArray(chunk.content)) {
    return contentText(chunk.content)
  }
  // OpenAI Responses 非流式
  if (Array.isArray(chunk.output)) {
    return chunk.output
      .map((item: unknown) =>
        isObject(item) ? contentText(item.content ?? item) : ''
      )
      .filter(Boolean)
      .join('\n')
  }
  // Gemini
  if (Array.isArray(chunk.candidates)) {
    const candidate = chunk.candidates[0]
    if (isObject(candidate) && isObject(candidate.content)) {
      return contentText(candidate.content.parts)
    }
  }
  if (isObject(chunk.error)) {
    return `[error] ${stringify(chunk.error.message ?? chunk.error)}`
  }
  return ''
}

export function parseResponseText(raw: string): string {
  const whole = parseJson(raw)
  if (whole !== undefined) {
    // Gemini 非 SSE 流式返回 JSON 数组
    if (Array.isArray(whole)) return whole.map(responseChunkText).join('')
    return responseChunkText(whole)
  }
  let text = ''
  for (const line of raw.split('\n')) {
    if (!line.startsWith('data:')) continue
    const data = line.slice(5).trim()
    if (!data || data === '[DONE]') continue
    text += responseChunkText(parseJson(data))
  }
  return text
}

export interface TextSegment {
  id: number
  text: string
  // 客户端注入的 <system-reminder> 等内容，展示时默认折叠
  folded: boolean
}

const REMINDER_PATTERN = /<system-reminder>[\s\S]*?(<\/system-reminder>|$)/g

// 把消息文本切成普通文本和 <system-reminder> 片段。
export function splitReminders(text: string): TextSegment[] {
  const segments: TextSegment[] = []
  const push = (part: string, folded: boolean) => {
    if (part.trim()) {
      segments.push({ id: segments.length, text: part.trim(), folded })
    }
  }
  let last = 0
  for (const match of text.matchAll(REMINDER_PATTERN)) {
    push(text.slice(last, match.index), false)
    push(match[0], true)
    last = match.index + match[0].length
  }
  push(text.slice(last), false)
  return segments
}

// 一段对话的完整展示：取最后一轮请求中的完整历史，加上最后一轮的回复。
export function buildConversation(
  rounds: { request: string; response: string }[]
): ChatMessage[] {
  const last = rounds.at(-1)
  if (!last) return []
  const messages = parseRequestMessages(last.request)
  pushMessage(messages, 'assistant', parseResponseText(last.response))
  return messages
}
