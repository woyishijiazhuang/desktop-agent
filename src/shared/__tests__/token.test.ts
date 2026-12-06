import { describe, expect, it } from 'vitest'
import { estimateContentTokens, estimateTokens, truncateMiddle } from '@shared/token'

describe('estimateContentTokens', () => {
  it('纯文本按字符权重估算（与 estimateTokens 一致）', () => {
    const text = '看看这个设计稿'
    expect(estimateContentTokens([{ type: 'text', text }])).toBe(estimateTokens(text))
  })

  it('图片按像素尺寸算，不再贡献 0', () => {
    // Anthropic 口径：⌈w/28⌉ × ⌈h/28⌉；1000×1000 → 36×36 = 1296
    const tokens = estimateContentTokens([{ type: 'image', data: 'file:s/a.png#1000x1000' }])
    expect(tokens).toBe(1296)
  })

  it('超过长边上限的图片按 1568 封顶（等比缩小后才进模型）', () => {
    // 3840×2160 等比缩到 1568×882 → ⌈1568/28⌉ × ⌈882/28⌉ = 56 × 32 = 1792，
    // 而不是按原始 3840×2160 的像素无限增长
    expect(estimateContentTokens([{ type: 'image', data: 'file:s/a.png#3840x2160' }])).toBe(1792)
  })

  it('没有尺寸的 base64 图片按字节分档，宁高勿低', () => {
    const tiny = estimateContentTokens([{ type: 'image', data: 'A'.repeat(10_000) }])
    const big = estimateContentTokens([{ type: 'image', data: 'A'.repeat(900_000) }])
    expect(tiny).toBe(400)
    expect(big).toBe(1600)
    expect(big).toBeGreaterThan(tiny)
  })

  it('混合内容逐块累加', () => {
    const tokens = estimateContentTokens([
      { type: 'text', text: '看这张图' },
      { type: 'image', data: 'file:s/a.png#400x300' },
      { type: 'text', text: '有什么问题' }
    ])
    expect(tokens).toBe(estimateTokens('看这张图') + 15 * 11 + estimateTokens('有什么问题'))
  })

  it('空值/非数组/未知 block 返回 0', () => {
    expect(estimateContentTokens(null)).toBe(0)
    expect(estimateContentTokens(undefined)).toBe(0)
    expect(estimateContentTokens([{ type: 'toolCall', id: 'x' }])).toBe(0)
  })
})

describe('truncateMiddle', () => {
  it('未超预算原样返回', () => {
    expect(truncateMiddle('短文本', 100)).toBe('短文本')
  })

  it('超预算保留头尾并标注省略', () => {
    const out = truncateMiddle('中'.repeat(500), 50)
    expect(out).toContain('…[中间内容过长已省略]…')
    // 省略标记本身也占 token，允许一点超出
    expect(estimateTokens(out)).toBeLessThanOrEqual(70)
  })

  it('预算为 0 返回空串', () => {
    expect(truncateMiddle('abc', 0)).toBe('')
  })
})
