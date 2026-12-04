import { describe, expect, it } from 'vitest'
import { extractMessageText } from '@shared/message-text'

describe('extractMessageText', () => {
  it('字符串原样返回', () => {
    expect(extractMessageText('hello')).toBe('hello')
  })

  it('拼接全部 text block，忽略非 text block', () => {
    const content = [
      { type: 'text', text: '第一段' },
      { type: 'thinking', thinking: '思考' },
      { type: 'text', text: '第二段' }
    ]
    expect(extractMessageText(content)).toBe('第一段第二段')
    expect(extractMessageText(content, '\n')).toBe('第一段\n第二段')
  })

  it('非数组 / 空值返回空串', () => {
    expect(extractMessageText(null)).toBe('')
    expect(extractMessageText(undefined)).toBe('')
    expect(extractMessageText(42)).toBe('')
    expect(extractMessageText([])).toBe('')
  })
})
