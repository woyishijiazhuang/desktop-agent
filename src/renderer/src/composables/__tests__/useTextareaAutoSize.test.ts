import { describe, expect, it } from 'vitest'
import { resolveTextareaHeight } from '../useTextareaAutoSize'

/** 输入框实际取值：14px 字号、line-height 1.6 → 行高 22.4，上下内边距各 8 → 合计 16。 */
const LINE = 22.4
const PAD = 16
const at = (content: number, minRows = 3, maxRows = 12): ReturnType<typeof resolveTextareaHeight> =>
  resolveTextareaHeight({ content, lineHeight: LINE, paddingY: PAD, minRows, maxRows })

describe('resolveTextareaHeight', () => {
  it('内容不足 minRows 时按 minRows 撑住（不会缩成一条）', () => {
    expect(at(30)).toEqual({ height: PAD + LINE * 3, scrolls: false })
  })

  it('内容在区间内时按内容高度走', () => {
    const content = PAD + LINE * 7
    expect(at(content)).toEqual({ height: content, scrolls: false })
  })

  it('超过 maxRows 时夹住并转为内部滚动', () => {
    const r = at(PAD + LINE * 30)
    expect(r.height).toBeCloseTo(PAD + LINE * 12)
    expect(r.scrolls).toBe(true)
  })

  it('正好等于 maxRows 不算滚动（避免边界上闪一条滚动条）', () => {
    const content = PAD + LINE * 12
    expect(at(content)).toEqual({ height: content, scrolls: false })
  })

  it('非法行数兜底：minRows < 1 按 1 算、maxRows 小于 minRows 时跟随 minRows', () => {
    expect(at(0, 0, 0)).toEqual({ height: PAD + LINE, scrolls: false })
    expect(at(PAD + LINE * 5, 4, 2)).toEqual({ height: PAD + LINE * 4, scrolls: true })
  })
})
