import { describe, expect, it } from 'vitest'
import { buildCompressLines, contentToCompressText } from '@shared/compress-text'
import { estimateTokens } from '@shared/token'

const absPath = (key: string): string => `/abs/${key}`

describe('contentToCompressText', () => {
  it('普通正文原样保留（用户原话是摘要里最不能丢的）', () => {
    const out = contentToCompressText([
      { type: 'text', text: '帮我改一下登录页的样式' },
      { type: 'text', text: '顺便跑测试' }
    ])
    expect(out).toBe('帮我改一下登录页的样式\n顺便跑测试')
  })

  it('内联附件只留「名称 + 路径 + 少量节选」，不抄全文', () => {
    const out = contentToCompressText(
      [{ type: 'text', text: '报错日志'.repeat(2000), file_name: 'build.log' }],
      { absPath, attachmentBodyTokens: 50 }
    )
    expect(out).toContain('[附件：build.log]')
    expect(out).toContain('正文节选')
    expect(out).toContain('已省略')
    // 节选预算生效：远小于原文（原文 ≈ 4k+ tokens）
    expect(estimateTokens(out)).toBeLessThan(200)
  })

  it('落盘附件带上路径（摘要要记住「在哪」，这是重读的唯一入口）', () => {
    const out = contentToCompressText([
      { type: 'text', text: '[附件] a.pdf', file_name: 'a.pdf', file_path: '/abs/s1/a.pdf' }
    ])
    expect(out).toBe('[附件：a.pdf（/abs/s1/a.pdf）]')
  })

  it('dropAttachmentBody 时不带正文节选（降级重试档）', () => {
    const out = contentToCompressText(
      [{ type: 'text', text: '很长的内容'.repeat(1000), file_name: 'x.txt' }],
      { absPath, dropAttachmentBody: true }
    )
    expect(out).toBe('[附件：x.txt]')
  })

  it('技能块只留 id，不抄 SKILL.md 全文', () => {
    const out = contentToCompressText([
      { type: 'text', text: '# 技能说明\n'.repeat(500), skill_name: 'pdf-tools' }
    ])
    expect(out).toBe('[技能：pdf-tools]')
  })

  it('图片块转成带绝对路径的占位，base64 绝不进摘要', () => {
    const out = contentToCompressText([{ type: 'image', data: 'file:s1/a.png#1000x1000' }], {
      absPath
    })
    expect(out).toBe('[图片：/abs/s1/a.png]')
  })

  it('内存态 base64 图片（无引用）只写 [图片]', () => {
    const out = contentToCompressText([{ type: 'image', data: 'AAAABBBB' }], { absPath })
    expect(out).toBe('[图片]')
  })
})

describe('buildCompressLines', () => {
  const msg = (role: string, text: string): { role: string; content: unknown } => ({
    role,
    content: [{ type: 'text', text }]
  })

  it('预算充足时全部保留，顺序与输入一致', () => {
    const out = buildCompressLines([msg('user', '一'), msg('assistant', '二')], 10_000)
    expect(out).toBe('user: 一\nassistant: 二')
  })

  it('预算不足时优先保留最新的消息（从后往前累加）', () => {
    const out = buildCompressLines(
      [msg('user', '很久以前的'.repeat(100)), msg('user', '刚刚说过的话')],
      30
    )
    expect(out).toContain('刚刚说过的话')
    expect(out).not.toContain('很久以前的')
  })

  it('挤不下的消息退化为省略标记而不是消失（指针会推进过它）', () => {
    const out = buildCompressLines(
      [msg('user', '甲'.repeat(2000)), msg('user', '乙'.repeat(2000)), msg('user', '最近一字')],
      700
    )
    expect(out).toContain('最近一字')
    expect(out).toContain('已省略')
    expect(out).toContain('可按路径重读')
  })

  it('预算 Infinity 时不裁剪', () => {
    const out = buildCompressLines([msg('user', '长'.repeat(5000))], Infinity)
    expect(out.startsWith('user: 长长长')).toBe(true)
  })

  it('附件在压缩输入里只留指针（降级档）', () => {
    const out = buildCompressLines(
      [{ role: 'user', content: [{ type: 'text', text: '正文'.repeat(500), file_name: 'a.txt' }] }],
      10_000,
      { absPath, dropAttachmentBody: true }
    )
    expect(out).toBe('user: [附件：a.txt]')
  })
})
