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

  it('appends only new messages for continued rounds and all for independent ones', () => {
    const req = (messages: unknown[]) =>
      JSON.stringify({ system: 's', messages })
    const rounds = [
      {
        request: req([{ role: 'user', content: 'a' }]),
        response: '{"type":"message","content":[{"type":"text","text":"A"}]}',
      },
      {
        request: req([
          { role: 'user', content: 'a' },
          { role: 'assistant', content: 'A' },
          { role: 'user', content: 'b' },
        ]),
        response: '{"type":"message","content":[{"type":"text","text":"B"}]}',
      },
      {
        request: req([{ role: 'user', content: 'side' }]),
        response: '{"type":"message","content":[{"type":"text","text":"S"}]}',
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
      'system:s',
      'user:side',
      'assistant:S',
    ])
  })
})
