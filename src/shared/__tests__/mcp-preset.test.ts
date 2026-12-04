import { describe, expect, it } from 'vitest'
import { isLegacyPlaywrightArgs, legacyPlaywrightArgs, playwrightArgs } from '@shared/mcp-preset'

/**
 * 这些断言守的是「内置 Playwright 的登录态升级」这件事：
 * v1 参数带 --isolated（登录态不落盘，每次重新登录），v2 去掉它。
 * 迁移只认「与 v1 完全一致」的行，用户改过的必须原样保留。
 */
describe('playwright 预设参数模板', () => {
  it('v2 不再包含 --isolated（否则登录态不落盘）', () => {
    expect(playwrightArgs('chrome')).toEqual([
      '-y',
      '@playwright/mcp@latest',
      '--browser',
      'chrome',
      '--headless'
    ])
    expect(playwrightArgs('chrome')).not.toContain('--isolated')
    expect(playwrightArgs('msedge')).toContain('msedge')
  })

  it('v1 = v2 + --isolated，仅用于识别存量', () => {
    expect(legacyPlaywrightArgs('chrome')).toEqual([...playwrightArgs('chrome'), '--isolated'])
  })

  it('完全等于 v1 默认值才判定为旧参数', () => {
    expect(isLegacyPlaywrightArgs(legacyPlaywrightArgs('chrome'), 'chrome')).toBe(true)
    expect(isLegacyPlaywrightArgs(legacyPlaywrightArgs('msedge'), 'msedge')).toBe(true)
  })

  it('已在 v2 的配置不会被重复迁移', () => {
    expect(isLegacyPlaywrightArgs(playwrightArgs('chrome'), 'chrome')).toBe(false)
  })

  it('用户改过的参数一律不认（宁可不动也不猜）', () => {
    // 去掉 --headless：用户想要可见窗口
    expect(
      isLegacyPlaywrightArgs(
        playwrightArgs('chrome').filter((a) => a !== '--headless'),
        'chrome'
      )
    ).toBe(false)
    // 顺序变化：位置参数顺序变了语义就变
    const reordered = [...legacyPlaywrightArgs('chrome')].reverse()
    expect(isLegacyPlaywrightArgs(reordered, 'chrome')).toBe(false)
    // 长度相同但内容不同
    const swapped = legacyPlaywrightArgs('chrome').map((a) => (a === 'chrome' ? 'msedge' : a))
    expect(isLegacyPlaywrightArgs(swapped, 'chrome')).toBe(false)
  })

  it('平台不匹配的旧参数也不算（避免跨平台误判）', () => {
    expect(isLegacyPlaywrightArgs(legacyPlaywrightArgs('chrome'), 'msedge')).toBe(false)
  })

  it('非数组输入安全返回 false', () => {
    expect(isLegacyPlaywrightArgs(null, 'chrome')).toBe(false)
    expect(isLegacyPlaywrightArgs('--isolated', 'chrome')).toBe(false)
    expect(isLegacyPlaywrightArgs([], 'chrome')).toBe(false)
    expect(isLegacyPlaywrightArgs({ args: legacyPlaywrightArgs('chrome') }, 'chrome')).toBe(false)
  })
})
