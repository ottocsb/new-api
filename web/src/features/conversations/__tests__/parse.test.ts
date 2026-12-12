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
      { text: '<system-reminder>env info</system-reminder>', folded: true },
      { text: '你好', folded: false },
      { text: '<system-reminder>tail', folded: true },
    ])
    expect(splitReminders('plain')).toEqual([
      { id: 0, text: 'plain', folded: false },
    ])
  })
})
