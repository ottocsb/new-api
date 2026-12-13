// 将 OpenAI Chat / Claude Messages / OpenAI Responses / Gemini 的原始请求与响应
// 解析为统一的消息列表，用于以对话形式展示。消息内容保留为按类型区分的片段
// （文本 / 思考 / 工具调用 / 工具结果），类型直接取自原始 JSON，不靠文本标签识别。

export type PartKind = 'text' | 'thinking' | 'tool-call' | 'tool-result'

export interface Part {
  kind: PartKind
  text: string
}

export interface ChatMessage {
  id: number
  role: string
  parts: Part[]
  // 由 parts 派生的纯文本，用于比较与整体折叠展示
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

const text = (value: string): Part => ({ kind: 'text', text: value })

function toolCall(name: unknown, args: unknown): Part {
  return {
    kind: 'tool-call',
    text: `${stringify(name)} ${stringify(args ?? '')}`,
  }
}

function toolResult(value: unknown): Part {
  return { kind: 'tool-result', text: flatten(value) }
}

// 单个内容块转片段。
function partOf(part: unknown): Part | undefined {
  if (typeof part === 'string') return text(part)
  if (!isObject(part)) return undefined
  if (typeof part.thinking === 'string') {
    return { kind: 'thinking', text: part.thinking }
  }
  switch (part.type) {
    case 'tool_use':
    case 'server_tool_use':
    case 'function_call':
      return toolCall(part.name, part.input ?? part.arguments)
    case 'tool_result':
    case 'function_call_output':
      return toolResult(part.content ?? part.output)
    case 'tool_reference':
      return text(`loaded: ${stringify(part.tool_name)}`)
    case 'image':
    case 'image_url':
    case 'input_image':
      return text('[image]')
  }
  if (typeof part.text === 'string') return text(part.text)
  if (isObject(part.inlineData)) return text('[file]')
  if (isObject(part.functionCall)) {
    return toolCall(part.functionCall.name, part.functionCall.args)
  }
  if (isObject(part.functionResponse)) {
    return toolResult(part.functionResponse.response ?? '')
  }
  return undefined
}

// Claude Code 加载工具（tool_reference）后紧跟附带的固定文本，并入该工具结果一起折叠（不丢弃）。
const TOOL_LOADED_TEXT = 'Tool loaded.'

function isToolLoad(part: unknown): boolean {
  return (
    isObject(part) &&
    part.type === 'tool_result' &&
    Array.isArray(part.content) &&
    part.content.some(
      (item) => isObject(item) && item.type === 'tool_reference'
    )
  )
}

function contentParts(content: unknown): Part[] {
  const list = Array.isArray(content) ? content : [content]
  const parts: Part[] = []
  list.forEach((item, i) => {
    const part = partOf(item)
    if (!part) return
    const previous = parts.at(-1)
    if (
      part.text === TOOL_LOADED_TEXT &&
      isToolLoad(list[i - 1]) &&
      previous?.kind === 'tool-result'
    ) {
      previous.text += `\n${part.text}`
      return
    }
    parts.push(part)
  })
  return parts
}

// 内容转纯文本（用于工具结果、系统提示词等整体展示的内容）。
function flatten(content: unknown): string {
  return contentParts(content)
    .map((part) => part.text)
    .join('\n')
}

function partsText(parts: Part[]): string {
  return parts
    .map((part) =>
      part.kind === 'text' ? part.text : `[${part.kind}] ${part.text}`
    )
    .join('\n')
}

function pushMessage(list: ChatMessage[], role: string, parts: Part[]) {
  const kept = parts.filter((part) => part.text.trim())
  if (kept.length === 0) return
  list.push({ id: list.length, role, parts: kept, text: partsText(kept) })
}

export function parseRequestMessages(raw: string): ChatMessage[] {
  const body = parseJson(raw)
  const messages: ChatMessage[] = []
  if (!isObject(body)) return messages

  // 系统提示词：Claude system / Responses instructions / Gemini systemInstruction
  if (body.system !== undefined) {
    pushMessage(messages, 'system', [text(flatten(body.system))])
  }
  if (typeof body.instructions === 'string') {
    pushMessage(messages, 'system', [text(body.instructions)])
  }
  const systemInstruction = body.systemInstruction ?? body.system_instruction
  if (isObject(systemInstruction)) {
    pushMessage(messages, 'system', [text(flatten(systemInstruction.parts))])
  }

  const list = body.messages ?? body.input ?? body.contents
  if (typeof list === 'string') {
    pushMessage(messages, 'user', [text(list)])
    return messages
  }
  if (!Array.isArray(list)) return messages
  for (const item of list) {
    if (!isObject(item)) continue
    let role = typeof item.role === 'string' ? item.role : 'tool'
    if (role === 'model') role = 'assistant'
    const content = item.parts ?? item.content
    let parts =
      content === undefined ? contentParts(item) : contentParts(content)
    // OpenAI Chat 的 assistant.tool_calls
    if (Array.isArray(item.tool_calls)) {
      for (const call of item.tool_calls) {
        if (isObject(call) && isObject(call.function)) {
          parts.push(toolCall(call.function.name, call.function.arguments))
        }
      }
    }
    // OpenAI Chat 的 tool 角色消息整条是工具结果
    if (role === 'tool' && content !== undefined) parts = [toolResult(content)]
    pushMessage(messages, role, parts)
  }
  return messages
}

// 往片段列表末尾追加增量：同类文本/思考续写到上一片段，否则新建片段。
function append(parts: Part[], kind: PartKind, value: string) {
  if (!value) return
  const last = parts.at(-1)
  if (last && last.kind === kind && kind !== 'tool-call') last.text += value
  else parts.push({ kind, text: value })
}

// 处理一个响应对象（非流式响应或流式中的一个事件），结果写入 parts。
// blocks 记录 Claude 流式中按 index 打开的内容块。
function collectChunk(
  parts: Part[],
  chunk: unknown,
  blocks: Map<unknown, Part>
) {
  if (!isObject(chunk)) return
  // OpenAI Chat
  if (Array.isArray(chunk.choices)) {
    for (const choice of chunk.choices) {
      if (!isObject(choice)) continue
      const message = isObject(choice.delta) ? choice.delta : choice.message
      if (!isObject(message)) continue
      if (typeof message.reasoning_content === 'string') {
        append(parts, 'thinking', message.reasoning_content)
      }
      for (const part of contentParts(message.content)) {
        append(parts, part.kind, part.text)
      }
      if (!Array.isArray(message.tool_calls)) continue
      for (const call of message.tool_calls) {
        if (!isObject(call) || !isObject(call.function)) continue
        // 流式时 name 只在首个增量出现，arguments 分段到达
        if (call.function.name) {
          parts.push({
            kind: 'tool-call',
            text: `${stringify(call.function.name)} `,
          })
        }
        const last = parts.at(-1)
        if (
          typeof call.function.arguments === 'string' &&
          last?.kind === 'tool-call'
        ) {
          last.text += call.function.arguments
        }
      }
    }
    return
  }
  // Claude 流式：按 index 打开内容块，增量写入对应片段
  if (chunk.type === 'content_block_start' && isObject(chunk.content_block)) {
    const block = chunk.content_block
    let part: Part
    if (block.type === 'tool_use' || block.type === 'server_tool_use') {
      part = { kind: 'tool-call', text: `${stringify(block.name)} ` }
    } else if (block.type === 'thinking') {
      part = { kind: 'thinking', text: String(block.thinking ?? '') }
    } else {
      part = text(String(block.text ?? ''))
    }
    parts.push(part)
    blocks.set(chunk.index, part)
    return
  }
  if (chunk.type === 'content_block_delta' && isObject(chunk.delta)) {
    const delta = chunk.delta
    const value = String(
      delta.text ?? delta.thinking ?? delta.partial_json ?? ''
    )
    const part = blocks.get(chunk.index)
    if (part) part.text += value
    else append(parts, 'text', value)
    return
  }
  // OpenAI Responses 流式
  if (chunk.type === 'response.output_text.delta') {
    append(parts, 'text', String(chunk.delta ?? ''))
    return
  }
  // Claude 非流式
  if (chunk.type === 'message' && Array.isArray(chunk.content)) {
    parts.push(...contentParts(chunk.content))
    return
  }
  // OpenAI Responses 非流式
  if (Array.isArray(chunk.output)) {
    for (const item of chunk.output) {
      if (isObject(item)) parts.push(...contentParts(item.content ?? item))
    }
    return
  }
  // Gemini
  if (Array.isArray(chunk.candidates)) {
    const candidate = chunk.candidates[0]
    if (isObject(candidate) && isObject(candidate.content)) {
      for (const part of contentParts(candidate.content.parts)) {
        append(parts, part.kind, part.text)
      }
    }
    return
  }
  if (isObject(chunk.error)) {
    append(
      parts,
      'text',
      `[error] ${stringify(chunk.error.message ?? chunk.error)}`
    )
  }
}

export function parseResponseParts(raw: string): Part[] {
  const parts: Part[] = []
  const blocks = new Map<unknown, Part>()
  const whole = parseJson(raw)
  if (whole !== undefined) {
    // Gemini 非 SSE 流式返回 JSON 数组
    for (const chunk of Array.isArray(whole) ? whole : [whole]) {
      collectChunk(parts, chunk, blocks)
    }
    return parts
  }
  for (const line of raw.split('\n')) {
    if (!line.startsWith('data:')) continue
    const data = line.slice(5).trim()
    if (!data || data === '[DONE]') continue
    collectChunk(parts, parseJson(data), blocks)
  }
  return parts
}

export function parseResponseText(raw: string): string {
  return partsText(parseResponseParts(raw))
}

export interface TextSegment {
  id: number
  text: string
  // 客户端注入的 <system-reminder>、工具调用/结果、思考过程等，展示时默认折叠
  folded: boolean
  // 折叠片段的标签，如 system-reminder / tool-call / tool-result / thinking
  label?: string
}

// 客户端（Claude Code）直接写进用户文本的标签，只能按标签识别；必须成对出现，
// 避免把正文中提到的标签名误判。system-reminder 折叠时去掉外层标签，
// 本地命令相关标签（/clear 等斜杠命令、! 命令）保留原文并合并为一个 local-command 折叠块。
const COMMAND_TAGS = [
  'local-command-caveat',
  'command-name',
  'command-message',
  'command-args',
  'local-command-stdout',
  'local-command-stderr',
  'bash-input',
  'bash-stdout',
  'bash-stderr',
]
const CLIENT_TAG_PATTERN = new RegExp(
  `<(system-reminder|${COMMAND_TAGS.join('|')})>([\\s\\S]*?)</\\1>`,
  'g'
)

// 把用户文本切成普通文本和客户端注入的标签片段。
export function splitReminders(value: string): TextSegment[] {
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
  for (const match of value.matchAll(CLIENT_TAG_PATTERN)) {
    push(value.slice(last, match.index))
    if (match[1] === 'system-reminder') push(match[2], 'system-reminder')
    else push(match[0], 'local-command')
    last = match.index + match[0].length
  }
  push(value.slice(last))
  return segments
}

// 一条消息的展示片段：用户文本按客户端注入的标签（只会出现在用户消息）切分，
// 其他文本原样展示，非文本类型整体折叠。
export function messageSegments(message: ChatMessage): TextSegment[] {
  return message.parts
    .flatMap((part): TextSegment[] => {
      if (part.kind !== 'text') {
        return [
          { id: 0, text: part.text.trim(), folded: true, label: part.kind },
        ]
      }
      if (message.role === 'user') return splitReminders(part.text)
      return [{ id: 0, text: part.text.trim(), folded: false }]
    })
    .reduce<TextSegment[]>((list, segment) => {
      // 相邻的本地命令片段合并为一个折叠块
      const previous = list.at(-1)
      if (
        segment.label === 'local-command' &&
        previous?.label === 'local-command'
      ) {
        previous.text += `\n${segment.text}`
      } else {
        list.push(segment)
      }
      return list
    }, [])
    .map((segment, id) => ({ ...segment, id }))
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
    response: parseResponseParts(round.response),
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
      for (const m of round.request) pushMessage(messages, m.role, m.parts)
      pushMessage(messages, 'assistant', round.response)
      continue
    }
    sides.push(
      roundText({
        request: round.request.slice(common),
        response: round.response,
      })
    )
  }
  for (const value of sides) pushMessage(messages, 'side', [text(value)])
  return messages
}

// 新格式（后端只存每轮新增消息，带 _omitted / _system_hash 标记）的展示：
// 系统提示词与主对话（最近一次续接轮次）相同的轮次按顺序拼接「新增消息 + 回复」，
// 其余（会话命名、安全分类、搜索子调用等旁路请求）整体折叠放在最后；
// 主对话中客户端自动发起的请求原位折叠为 auto。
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
        response: parseResponseParts(round.response),
      },
    ]
  })
  if (parsed.length === 0) return buildLegacyConversation(rounds)
  const continued = parsed.filter((r) => r.omitted > 0)
  const mainHash = (continued.at(-1) ?? parsed.at(-1))?.hash

  // 客户端自动发起的请求（如 Claude Code 的离开回来摘要、出错重试）：后面有同一主对话的
  // 轮次从同一位置（_omitted 相同）继续，说明它的结果没进入后续历史；或命中已知自动提示语。
  const isAuto = (round: (typeof parsed)[number], index: number) => {
    const next = parsed
      .slice(index + 1)
      .find((later) => later.hash === round.hash)
    if (round.omitted > 0 && next?.omitted === round.omitted) return true
    const last = round.request.at(-1)
    return (
      last?.role === 'user' &&
      AUTO_PROMPTS.some((prompt) => last.text.startsWith(prompt))
    )
  }

  const messages: ChatMessage[] = []
  const sides: string[] = []
  parsed.forEach((round, index) => {
    if (round.hash !== mainHash) {
      sides.push(roundText(round))
    } else if (isAuto(round, index)) {
      pushMessage(messages, 'auto', [text(roundText(round))])
    } else {
      for (const m of round.request) pushMessage(messages, m.role, m.parts)
      pushMessage(messages, 'assistant', round.response)
    }
  })
  for (const value of sides) pushMessage(messages, 'side', [text(value)])
  return messages
}

// 已知的客户端自动提示语（非用户主动发送）。
const AUTO_PROMPTS = ['The user stepped away and is coming back.']

// 一轮请求的全部内容拼成一段文本，用于整体折叠展示。
function roundText(round: { request: ChatMessage[]; response: Part[] }) {
  const lines = round.request.map((m) => `[${m.role}]\n${m.text}`)
  if (round.response.length > 0) {
    lines.push(`[assistant]\n${partsText(round.response)}`)
  }
  return lines.join('\n\n')
}

// 把连续满足 foldable 的项合成一组（数组），其余项原样保留；用于把连续折叠块再套一层折叠。
export function groupFoldable<T>(
  items: T[],
  foldable: (item: T) => boolean
): (T | T[])[] {
  const result: (T | T[])[] = []
  let run: T[] = []
  const flush = () => {
    if (run.length > 1) result.push(run)
    else result.push(...run)
    run = []
  }
  for (const item of items) {
    if (foldable(item)) {
      run.push(item)
    } else {
      flush()
      result.push(item)
    }
  }
  flush()
  return result
}
