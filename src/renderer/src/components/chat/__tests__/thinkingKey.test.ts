import { describe, expect, it } from 'vitest'
import type { ProcessItem } from '../processTypes'
import { thinkingKey } from '../thinkingKey'

const think = (text: string): ProcessItem => ({ kind: 'thinking', text })
const tool = (id: string): ProcessItem => ({
  kind: 'tool',
  call: { id, name: 'read_file', arguments: {} } as unknown as ProcessItem extends {
    kind: 'tool'
    call: infer C
  }
    ? C
    : never
})

describe('thinkingKey：思考行展开态的身份', () => {
  it('流式追加文字不改键（点开的行不会被下一个 token 关掉）', () => {
    // 真实流式：同一段思考从 5 字长到 200 字，只有尾部在变
    const snapshots = [
      '我先看一',
      '我先看一下目录结构',
      '我先看一下目录结构，确认入口在',
      '我先看一下目录结构，确认入口在 src/main 下'
    ]
    const keys = snapshots.map((t) => thinkingKey([think(t)], 0))
    expect(new Set(keys).size).toBe(1)
    expect(keys[0]).toBe(keys[keys.length - 1])
  })

  it('首字之后的每一段追加都不改键（含文本不足 16 字的前期）', () => {
    const base = '我一'
    expect(thinkingKey([think(base)], 0)).toBe(
      thinkingKey([think(base + '一二三四五六七八九十')], 0)
    )
  })

  it('内容被整体替换时换键（重新生成/压缩重放 → 退回收起，不错位）', () => {
    expect(thinkingKey([think('重新想一遍：先确认目录结构')], 0)).not.toBe(
      thinkingKey([think('我先看一下目录结构，确认入口')], 0)
    )
  })

  it('下标移位时换键（前面插入过程项 → 不错位到另一段文字）', () => {
    // 首字相同，只有下标不同 —— 证明下标确实参与键
    const before = [think('甲甲甲')]
    const after = [think('甲甲甲'), tool('c1')]
    expect(thinkingKey(before, 0)).not.toBe(thinkingKey(after, 1))
  })

  it('非思考项返回稳定键（模板里对同一下标的判定不会抖）', () => {
    const items = [tool('c1')]
    expect(thinkingKey(items, 0)).toBe(thinkingKey(items, 0))
    expect(thinkingKey(items, 0)).toBe('0:')
  })

  it('越界下标不抛错', () => {
    expect(() => thinkingKey([], 3)).not.toThrow()
  })
})
