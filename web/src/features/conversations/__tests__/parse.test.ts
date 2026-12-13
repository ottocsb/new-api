import { describe, expect, it } from 'vitest'

import {
  buildConversation,
  groupFoldable,
  messageSegments,
  parseRequestMessages,
  parseResponseParts,
  parseResponseText,
  splitReminders,
  type ChatMessage,
} from '../lib/parse'

const plain = (list: ChatMessage[]) =>
  list.map((m) => ({ role: m.role, text: m.text }))

describe('conversation parse', () => {
  it('parses OpenAI chat request and stream response', () => {
    const request = JSON.stringify({
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
        { role: 'user', content: [{ type: 'text', text: 'again' }] },
      ],
    })
    const response = [
      'data: {"choices":[{"delta":{"content":"he"}}]}',
      'data: {"choices":[{"delta":{"content":"y"}}]}',
      'data: [DONE]',
    ].join('\n\n')
    expect(plain(buildConversation([{ request, response }]))).toEqual([
      { role: 'system', text: 'sys' },
      { role: 'user', text: 'hi' },
      { role: 'assistant', text: 'hello' },
      { role: 'user', text: 'again' },
      { role: 'assistant', text: 'hey' },
    ])
  })

  it('parses Claude system and stream deltas', () => {
    const request = JSON.stringify({
      system: [{ type: 'text', text: 'be nice' }],
      messages: [{ role: 'user', content: 'q' }],
    })
    expect(plain(parseRequestMessages(request))[0]).toEqual({
      role: 'system',
      text: 'be nice',
    })
    const response = [
      'event: content_block_delta',
      'data: {"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}',
    ].join('\n')
    expect(parseResponseText(response)).toBe('ok')
  })

  it('parses Gemini contents and non-stream response', () => {
    const request = JSON.stringify({
      contents: [{ role: 'model', parts: [{ text: 'm' }] }],
    })
    expect(plain(parseRequestMessages(request))).toEqual([
      { role: 'assistant', text: 'm' },
    ])
    const response = JSON.stringify({
      candidates: [{ content: { parts: [{ text: 'g' }] } }],
    })
    expect(parseResponseText(response)).toBe('g')
  })

  it('tolerates truncated or non-JSON bodies', () => {
    expect(parseRequestMessages('{"messages":[')).toEqual([])
    expect(parseResponseText('garbage')).toBe('')
  })

  it('splits system-reminder blocks for folding', () => {
    const text =
      '<system-reminder>env info</system-reminder>\n你好\n<system-reminder>tail'
    expect(
      splitReminders(text).map((s) => ({ text: s.text, folded: s.folded }))
    ).toEqual([
      { text: 'env info', folded: true },
      // 未闭合的标签不算 reminder，按普通文本展示
      { text: '你好\n<system-reminder>tail', folded: false },
    ])
    expect(splitReminders(text)[0].label).toBe('system-reminder')
    expect(splitReminders('plain')).toEqual([
      { id: 0, text: 'plain', folded: false },
    ])
  })

  it('keeps tool calls and results as typed parts', () => {
    const request = JSON.stringify({
      messages: [
        {
          role: 'assistant',
          content: [{ type: 'tool_use', name: 'search', input: { q: 'x' } }],
        },
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              content: 'long <system-reminder>r</system-reminder> result',
            },
            { type: 'text', text: 'next' },
          ],
        },
        {
          role: 'assistant',
          content: null,
          tool_calls: [{ function: { name: 'f', arguments: '{}' } }],
        },
        { role: 'tool', content: 'out' },
      ],
    })
    const [call, result, openaiCall, tool] = parseRequestMessages(request)
    expect(messageSegments(call)).toEqual([
      { id: 0, text: 'search {"q":"x"}', folded: true, label: 'tool-call' },
    ])
    expect(messageSegments(result).map((s) => [s.label, s.text])).toEqual([
      ['tool-result', 'long <system-reminder>r</system-reminder> result'],
      [undefined, 'next'],
    ])
    expect(messageSegments(openaiCall)[0].label).toBe('tool-call')
    expect(messageSegments(tool)[0]).toMatchObject({
      label: 'tool-result',
      text: 'out',
    })
  })

  it('shows main thread fully and folds side requests', () => {
    const msg = (text: string) =>
      JSON.stringify({
        type: 'message',
        content: [{ type: 'text', text }],
      })
    const req = (system: string, messages: unknown[]) =>
      JSON.stringify({ system, messages })
    const history = [
      { role: 'user', content: 'a' },
      { role: 'assistant', content: 'A' },
      { role: 'user', content: 'b' },
    ]
    const rounds = [
      { request: req('s', history.slice(0, 1)), response: msg('A') },
      {
        request: req('naming', [{ role: 'user', content: 'x' }]),
        response: msg('T'),
      },
      { request: req('s', history), response: msg('B') },
      {
        request: req('s', [
          ...history.slice(0, 1),
          { role: 'user', content: 'recap' },
        ]),
        response: msg('R'),
      },
    ]
    expect(
      plain(buildConversation(rounds)).map((m) => `${m.role}:${m.text}`)
    ).toEqual([
      'system:s',
      'user:a',
      'assistant:A',
      'user:b',
      'assistant:B',
      'side:[system]\nnaming\n\n[user]\nx\n\n[assistant]\nT',
      'side:[user]\nrecap\n\n[assistant]\nR',
    ])
  })

  it('shows independent rounds without system prompt in order', () => {
    const rounds = ['1', '2'].map((n) => ({
      request: JSON.stringify({ messages: [{ role: 'user', content: n }] }),
      response: JSON.stringify({
        type: 'message',
        content: [{ type: 'text', text: 'OK' }],
      }),
    }))
    expect(
      plain(buildConversation(rounds)).map((m) => `${m.role}:${m.text}`)
    ).toEqual(['user:1', 'assistant:OK', 'user:2', 'assistant:OK'])
  })

  it('stitches incremental rounds and folds side requests', () => {
    const msg = (text: string) =>
      JSON.stringify({ type: 'message', content: [{ type: 'text', text }] })
    const req = (omitted: number, hash: string, body: object) =>
      JSON.stringify({ ...body, _omitted: omitted, _system_hash: hash })
    const rounds = [
      {
        request: req(0, 'm', {
          system: 's',
          messages: [{ role: 'user', content: 'a' }],
        }),
        response: msg('A'),
      },
      {
        request: req(0, 'x', {
          system: 'naming',
          messages: [{ role: 'user', content: 'n' }],
        }),
        response: msg('T'),
      },
      {
        request: req(2, 'm', { messages: [{ role: 'user', content: 'b' }] }),
        response: msg('B'),
      },
    ]
    expect(
      plain(buildConversation(rounds)).map((m) => `${m.role}:${m.text}`)
    ).toEqual([
      'system:s',
      'user:a',
      'assistant:A',
      'user:b',
      'assistant:B',
      'side:[system]\nnaming\n\n[user]\nn\n\n[assistant]\nT',
    ])
  })

  it('keeps streamed Claude tool_use blocks as tool-call parts', () => {
    const events = [
      {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'text', text: '' },
      },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: 'hi' },
      },
      { type: 'content_block_stop', index: 0 },
      {
        type: 'content_block_start',
        index: 1,
        content_block: { type: 'tool_use', name: 'WebSearch' },
      },
      {
        type: 'content_block_delta',
        index: 1,
        delta: { type: 'input_json_delta', partial_json: '{"q":' },
      },
      {
        type: 'content_block_delta',
        index: 1,
        delta: { type: 'input_json_delta', partial_json: '"x"}' },
      },
      { type: 'content_block_stop', index: 1 },
    ]
    const raw = events.map((e) => `data: ${JSON.stringify(e)}`).join('\n')
    expect(parseResponseParts(raw)).toEqual([
      { kind: 'text', text: 'hi' },
      { kind: 'tool-call', text: 'WebSearch {"q":"x"}' },
    ])
  })

  it('groups consecutive foldable items', () => {
    expect(groupFoldable([1, 2, 4, 6, 7, 8], (n) => n % 2 === 0)).toEqual([
      1,
      [2, 4, 6],
      7,
      8,
    ])
  })

  it('folds client auto requests in place', () => {
    const msg = (text: string) =>
      JSON.stringify({ type: 'message', content: [{ type: 'text', text }] })
    const req = (omitted: number, content: string) =>
      JSON.stringify({
        messages: [{ role: 'user', content }],
        _omitted: omitted,
        _system_hash: 'm',
      })
    const recap = 'The user stepped away and is coming back. Recap'
    const rounds = [
      { request: req(0, 'a'), response: msg('A') },
      { request: req(1, 'recap?'), response: msg('R') },
      { request: req(1, 'b'), response: msg('B') },
      { request: req(3, recap), response: msg('S') },
    ]
    expect(plain(buildConversation(rounds)).map((m) => m.role)).toEqual([
      'user',
      'assistant',
      'auto',
      'user',
      'assistant',
      'auto',
    ])
  })

  it('folds the Tool loaded. note into the tool_reference result', () => {
    const request = JSON.stringify({
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'tool_result',
              content: [{ type: 'tool_reference', tool_name: 'WebSearch' }],
            },
            { type: 'text', text: 'Tool loaded.' },
          ],
        },
      ],
    })
    const [message] = parseRequestMessages(request)
    expect(messageSegments(message)).toEqual([
      {
        id: 0,
        text: 'loaded: WebSearch\nTool loaded.',
        folded: true,
        label: 'tool-result',
      },
    ])
    // 不紧跟工具加载结果时，同样的文字按普通用户输入展示
    const typed = JSON.stringify({
      messages: [
        { role: 'user', content: [{ type: 'text', text: 'Tool loaded.' }] },
      ],
    })
    expect(parseRequestMessages(typed)[0].text).toBe('Tool loaded.')
  })

  it('does not treat tag-like text as tool parts', () => {
    const request = JSON.stringify({
      messages: [
        {
          role: 'user',
          content: [
            { type: 'tool_result', content: 'a </tool-result> b <tool-call>' },
            { type: 'text', text: 'see <tool-result>x</tool-result>' },
          ],
        },
      ],
    })
    const [message] = parseRequestMessages(request)
    expect(messageSegments(message).map((s) => [s.label, s.text])).toEqual([
      ['tool-result', 'a </tool-result> b <tool-call>'],
      [undefined, 'see <tool-result>x</tool-result>'],
    ])
  })

  it('only splits system-reminder in user messages', () => {
    const request = JSON.stringify({
      messages: [
        { role: 'user', content: '<system-reminder>r</system-reminder>q' },
        {
          role: 'assistant',
          content: 'tag <system-reminder>x</system-reminder> mention',
        },
      ],
    })
    const [user, assistant] = parseRequestMessages(request)
    expect(messageSegments(user).map((s) => s.folded)).toEqual([true, false])
    expect(messageSegments(assistant)).toEqual([
      {
        id: 0,
        text: 'tag <system-reminder>x</system-reminder> mention',
        folded: false,
      },
    ])
  })

  it('folds Claude Code local command tags into one block', () => {
    const request = JSON.stringify({
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: '<system-reminder>r</system-reminder>' },
            {
              type: 'text',
              text: '<local-command-caveat>c</local-command-caveat>',
            },
            {
              type: 'text',
              text: '<command-name>/clear</command-name>\n  <command-args></command-args>',
            },
            {
              type: 'text',
              text: '<local-command-stdout></local-command-stdout>',
            },
            { type: 'text', text: 'hi <command-name> literal' },
          ],
        },
      ],
    })
    const [message] = parseRequestMessages(request)
    expect(messageSegments(message).map((s) => [s.label, s.text])).toEqual([
      ['system-reminder', 'r'],
      [
        'local-command',
        '<local-command-caveat>c</local-command-caveat>\n<command-name>/clear</command-name>\n<command-args></command-args>\n<local-command-stdout></local-command-stdout>',
      ],
      [undefined, 'hi <command-name> literal'],
    ])
  })
})
