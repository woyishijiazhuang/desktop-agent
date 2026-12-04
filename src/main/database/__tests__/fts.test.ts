import { describe, expect, it } from 'vitest'
import {
  bigramTokens,
  extractSearchableText,
  makeSnippet,
  toFtsIndexText,
  toFtsMatchQuery,
  toFtsOrQuery
} from '@main/database/fts'

describe('bigramTokens', () => {
  it('中文按 2-gram 切分，单字保留', () => {
    expect(bigramTokens('人工智能')).toEqual(['人工', '工智', '智能'])
    expect(bigramTokens('云')).toEqual(['云'])
  })

  it('中英混排各自切分', () => {
    expect(bigramTokens('用 Node 跑')).toEqual(['用', 'Node', '跑'])
  })

  it('纯标点无 token', () => {
    expect(bigramTokens('，。！')).toEqual([])
  })
})

describe('toFtsIndexText / toFtsMatchQuery', () => {
  it('索引侧与查询侧使用同一套 token', () => {
    expect(toFtsIndexText('会话压缩')).toBe('会话 话压 压缩')
    expect(toFtsMatchQuery('会话压缩')).toBe('"会话" "话压" "压缩"')
  })

  it('查询转为小写，标点查询返回空串', () => {
    expect(toFtsMatchQuery('Compress')).toBe('"compress"')
    expect(toFtsMatchQuery('，。')).toBe('')
  })

  it('宽松查询用 OR 连接', () => {
    expect(toFtsOrQuery('会话压缩')).toBe('"会话" OR "话压" OR "压缩"')
  })
})

describe('extractSearchableText', () => {
  it('字符串直接返回', () => {
    expect(extractSearchableText('hello')).toBe('hello')
  })

  it('提取 text / thinking / toolCall 参数，递归内嵌 content', () => {
    const text = extractSearchableText([
      { type: 'text', text: '正文' },
      { type: 'thinking', thinking: '思考' },
      { type: 'toolCall', name: 'bash', args: { cmd: 'ls' } },
      { type: 'toolResult', content: [{ type: 'text', text: '嵌套' }] }
    ])
    expect(text).toContain('正文')
    expect(text).toContain('思考')
    expect(text).toContain('bash')
    expect(text).toContain('ls')
    expect(text).toContain('嵌套')
  })

  it('对象序列化为 JSON，null/undefined 返回空串', () => {
    expect(extractSearchableText({ a: 1 })).toBe('{"a":1}')
    expect(extractSearchableText(null)).toBe('')
    expect(extractSearchableText(undefined)).toBe('')
  })
})

describe('makeSnippet', () => {
  it('长文本截断并加省略号，空白压缩为单空格', () => {
    const text = `${'a'.repeat(100)}关键词${'b'.repeat(100)}`
    const snippet = makeSnippet(text, 100, 3)
    expect(snippet.startsWith('…')).toBe(true)
    expect(snippet.endsWith('…')).toBe(true)
    expect(snippet).toContain('关键词')
  })

  it('短文本不截断', () => {
    expect(makeSnippet('短文本', 0, 2)).toBe('短文本')
  })
})
