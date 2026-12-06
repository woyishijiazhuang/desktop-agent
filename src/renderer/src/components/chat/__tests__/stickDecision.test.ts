import { describe, expect, it } from 'vitest'
import { decideStick, type StickSnapshot } from '../stickDecision'

/**
 * 锁住「工具报错后偶发不滚动」这个回归：
 * 报错卡片自动展开会让内容在**一帧内**变高几百像素，距底瞬间超阈值，但 scrollTop 没变。
 * 旧逻辑（距底 > 70px 即解除跟随）在这里会永久停掉跟随，于是后续输出全部不滚。
 */

/** 跟随中、贴在底部的基线：视口 800，内容 2000，scrollTop 1200。 */
const atBottom: StickSnapshot = { stick: true, stickTop: 1200, stickHeight: 2000 }

describe('decideStick', () => {
  it('内容瞬间变高、scrollTop 未变 → 保持跟随（旧的「距底超阈值即解除」在此误判）', () => {
    const next = decideStick(atBottom, {
      scrollTop: 1200,
      scrollHeight: 2600, // 报错卡片瞬间撑高 600px
      nearBottom: false // 距底 600px > 70px
    })
    expect(next.stick).toBe(true)
    expect(next.stickHeight).toBe(2600)
  })

  it('用户上滚（scrollTop 明显变小）→ 解除跟随', () => {
    const next = decideStick(atBottom, {
      scrollTop: 1100,
      scrollHeight: 2000,
      nearBottom: false
    })
    expect(next.stick).toBe(false)
  })

  it('2px 抖动 / 锚定补偿 → 保持跟随', () => {
    const next = decideStick(atBottom, {
      scrollTop: 1198,
      scrollHeight: 2000,
      nearBottom: true
    })
    expect(next.stick).toBe(true)
  })

  it('内容变矮导致 scrollTop 被夹紧 → 保持跟随（卡片自动收起不是用户操作）', () => {
    const next = decideStick(atBottom, {
      scrollTop: 900, // 600px 内容被收起，滚动位置被夹到新的最大值
      scrollHeight: 1700,
      nearBottom: true
    })
    expect(next.stick).toBe(true)
  })

  it('未跟随 + 用户滚回底部 → 恢复跟随并重设基线', () => {
    const next = decideStick(
      { stick: false, stickTop: 1100, stickHeight: 2000 },
      { scrollTop: 1950, scrollHeight: 2000, nearBottom: true }
    )
    expect(next.stick).toBe(true)
    expect(next.stickTop).toBe(1950)
  })

  it('未跟随 + 仍在历史中 → 保持不跟随（不打扰阅读）', () => {
    const next = decideStick(
      { stick: false, stickTop: 1100, stickHeight: 2000 },
      { scrollTop: 400, scrollHeight: 2000, nearBottom: false }
    )
    expect(next.stick).toBe(false)
  })
})
