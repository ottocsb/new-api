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

// 工具调用/结果用标签包裹，展示时与 <system-reminder> 一样默认折叠。
function toolCall(name: unknown, args: unknown): string {
  return `<tool-call>${stringify(name)} ${stringify(args ?? '')}</tool-call>`
}

function toolResult(text: string): string {
  return `<tool-result>${text}</tool-result>`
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
      return toolCall(part.name, part.input ?? part.arguments)
    case 'tool_result':
    case 'function_call_output':
      return toolResult(contentText(part.content ?? part.output))
  }
  if (isObject(part.inlineData)) return '[file]'
  if (isObject(part.functionCall)) {
    return toolCall(part.functionCall.name, part.functionCall.args)
  }
  if (isObject(part.functionResponse)) {
    return toolResult(stringify(part.functionResponse.response ?? ''))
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
    let text = content === undefined ? partText(item) : contentText(content)
    // OpenAI Chat 的 assistant.tool_calls
    if (Array.isArray(item.tool_calls)) {
      for (const call of item.tool_calls) {
        if (isObject(call) && isObject(call.function)) {
          text += `\n${toolCall(call.function.name, call.function.arguments)}`
        }
      }
    }
    // OpenAI Chat 的 tool 角色消息整条是工具结果
    if (role === 'tool' && content !== undefined) text = toolResult(text)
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
  // 客户端注入的 <system-reminder>、工具调用/结果等内容，展示时默认折叠
  folded: boolean
  // 折叠片段的标签名，如 system-reminder / tool-call / tool-result
  label?: string
}

const FOLD_PATTERN =
  /<(system-reminder|tool-call|tool-result)>([\s\S]*?)(<\/\1>|$)/g

// 把消息文本切成普通文本和需折叠的标签片段（折叠片段去掉外层标签）。
export function splitReminders(text: string): TextSegment[] {
  const segments: TextSegment[] = []
  const push = (part: string, label?: string) => {
    if (part.trim()) {
      segments.push({
        id: segments.length,
        text: part.trim(),
        folded: label !== undefined,
        ...(label && { label }),
      })
    }
  }
  let last = 0
  for (const match of text.matchAll(FOLD_PATTERN)) {
    push(text.slice(last, match.index))
    push(match[2], match[1])
    last = match.index + match[0].length
  }
  push(text.slice(last))
  return segments
}

// 两组消息的公共前缀长度。
function commonPrefix(a: ChatMessage[], b: ChatMessage[]): number {
  let n = 0
  while (
    n < a.length &&
    n < b.length &&
    a[n].role === b[n].role &&
    a[n].text === b[n].text
  ) {
    n++
  }
  return n
}

// 旧格式（每轮存完整历史）的展示。客户端每轮带完整历史，某轮请求若是后面某轮请求的开头，
// 它只是同一线程的中间状态，跳过；只保留各线程的最后一轮（完整历史 + 回复）。
// 历史最长的为主线程，完整展示；无系统提示词且与主线程毫无公共前缀的独立请求也展开展示；
// 其余（会话命名、安全分类、搜索子调用、基于主历史的摘要等旁路请求）只折叠展示
// 与主线程不同的部分，放在最后。
function buildLegacyConversation(
  rounds: { request: string; response: string }[]
): ChatMessage[] {
  const parsed = rounds.map((round) => ({
    request: parseRequestMessages(round.request),
    response: parseResponseText(round.response),
  }))
  const ends = parsed.filter(
    (round, i) =>
      !parsed
        .slice(i + 1)
        .some(
          (later) =>
            commonPrefix(later.request, round.request) === round.request.length
        )
  )
  const main = ends.reduce(
    (best, round) =>
      round.request.length >= best.request.length ? round : best,
    ends[0]
  )

  const messages: ChatMessage[] = []
  const sides: string[] = []
  for (const round of ends) {
    const common = commonPrefix(round.request, main.request)
    const independent =
      common === 0 &&
      round.request[0]?.role !== 'system' &&
      main.request[0]?.role !== 'system'
    if (round === main || independent) {
      for (const m of round.request) pushMessage(messages, m.role, m.text)
      pushMessage(messages, 'assistant', round.response)
      continue
    }
    const lines = round.request
      .slice(common)
      .map((m) => `[${m.role}]\n${m.text}`)
    if (round.response) lines.push(`[assistant]\n${round.response}`)
    sides.push(lines.join('\n\n'))
  }
  for (const text of sides) pushMessage(messages, 'side', text)
  return messages
}

// 新格式（后端只存每轮新增消息，带 _omitted / _system_hash 标记）的展示：
// 系统提示词与主对话（最近一次续接轮次）相同的轮次按顺序拼接「新增消息 + 回复」，
// 其余（会话命名、安全分类、搜索子调用等旁路请求）整体折叠放在最后。
export function buildConversation(
  rounds: { request: string; response: string }[]
): ChatMessage[] {
  const parsed = rounds.flatMap((round) => {
    const body = parseJson(round.request)
    if (!isObject(body) || typeof body._omitted !== 'number') return []
    return [
      {
        omitted: body._omitted,
        hash: String(body._system_hash ?? ''),
        request: parseRequestMessages(round.request),
        response: parseResponseText(round.response),
      },
    ]
  })
  if (parsed.length === 0) return buildLegacyConversation(rounds)
  const continued = parsed.filter((r) => r.omitted > 0)
  const mainHash = (continued.at(-1) ?? parsed.at(-1))?.hash

  const messages: ChatMessage[] = []
  const sides: string[] = []
  for (const round of parsed) {
    if (round.hash === mainHash) {
      for (const m of round.request) pushMessage(messages, m.role, m.text)
      pushMessage(messages, 'assistant', round.response)
      continue
    }
    const lines = round.request.map((m) => `[${m.role}]\n${m.text}`)
    if (round.response) lines.push(`[assistant]\n${round.response}`)
    sides.push(lines.join('\n\n'))
  }
  for (const text of sides) pushMessage(messages, 'side', text)
  return messages
}
