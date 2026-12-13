import { describe, expect, it } from 'vitest'

import {
  buildConversation,
  parseRequestMessages,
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
      { text: '你好', folded: false },
      { text: 'tail', folded: true },
    ])
    expect(splitReminders(text)[0].label).toBe('system-reminder')
    expect(splitReminders('plain')).toEqual([
      { id: 0, text: 'plain', folded: false },
    ])
  })

  it('wraps tool calls and results for folding', () => {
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
    expect(splitReminders(call.text)).toEqual([
      { id: 0, text: 'search {"q":"x"}', folded: true, label: 'tool-call' },
    ])
    expect(splitReminders(result.text).map((s) => [s.label, s.text])).toEqual([
      ['tool-result', 'long <system-reminder>r</system-reminder> result'],
      [undefined, 'next'],
    ])
    expect(splitReminders(openaiCall.text)[0].label).toBe('tool-call')
    expect(splitReminders(tool.text)[0]).toMatchObject({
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
})
