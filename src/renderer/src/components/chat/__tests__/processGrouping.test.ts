import { describe, expect, it } from 'vitest'
import { isFoldableContent, isProcessNote } from '@renderer/components/chat/processGrouping'

/**
 * 简约模式的折叠判定是「一轮收成一条工作条」的核心规则：
 * 判太松会把结论折成灰字（丢 markdown 结构），判太紧则工作条一条都出不来。
 * 这里把两侧边界都钉住。
 */

describe('isProcessNote', () => {
  it('短过渡语算过程说明', () => {
    expect(isProcessNote('我先看一下目录结构')).toBe(true)
    expect(isProcessNote('接下来读取配置文件。')).toBe(true)
  })

  it('空内容 / 纯空白不算', () => {
    expect(isProcessNote('')).toBe(false)
    expect(isProcessNote('   \n  ')).toBe(false)
  })

  it('超过 160 字算正文', () => {
    expect(isProcessNote('啊'.repeat(161))).toBe(false)
    expect(isProcessNote('啊'.repeat(160))).toBe(true)
  })

  it('含换行的多段文字算正文', () => {
    expect(isProcessNote('第一行\n第二行')).toBe(false)
  })

  it('带 markdown 结构的算正文（塞进灰字条会露裸语法）', () => {
    expect(isProcessNote('# 标题')).toBe(false)
    expect(isProcessNote('- 列表项')).toBe(false)
    expect(isProcessNote('1. 第一项')).toBe(false)
    expect(isProcessNote('```ts')).toBe(false)
    expect(isProcessNote('> 引用')).toBe(false)
  })
})

describe('isFoldableContent', () => {
  const thinking = { type: 'thinking', thinking: '想了想' }
  const tool = (name: string, id = 'c1'): { type: string; name: string; id: string } => ({
    type: 'toolCall',
    name,
    id
  })

  it('纯过程（思考 + 普通工具）可折', () => {
    expect(isFoldableContent([thinking, tool('read_file')])).toBe(true)
  })

  it('没有过程块的消息不可折（没有可收起的东西）', () => {
    expect(isFoldableContent([{ type: 'text', text: '结论' }])).toBe(false)
    expect(isFoldableContent([])).toBe(false)
  })

  it('碰文件的工具不可折（撤销 / 产物入口挂在消息行上）', () => {
    expect(isFoldableContent([tool('write_file'), thinking])).toBe(false)
    expect(isFoldableContent([tool('edit_file')])).toBe(false)
    expect(isFoldableContent([tool('download')])).toBe(false)
  })

  it('正文带 file:// 链接不可折（产物卡会丢）', () => {
    expect(
      isFoldableContent([thinking, { type: 'text', text: '见 [报告](file:///tmp/a.docx)' }])
    ).toBe(false)
  })

  it('短过渡语可折，长正文不可折', () => {
    expect(isFoldableContent([thinking, { type: 'text', text: '我先读一下文件' }])).toBe(true)
    expect(
      isFoldableContent([thinking, { type: 'text', text: '# 结果\n\n下面是详细说明。' }])
    ).toBe(false)
  })

  it('字符串形态的 content 没有过程块 → 不可折', () => {
    expect(isFoldableContent('就只有一句话')).toBe(false)
  })
})
