import { describe, expect, it } from 'vitest'
import { formatBuildTime } from '@shared/build-info'

describe('formatBuildTime', () => {
  it('把 ISO 时间转成本地时区的 YYYY-MM-DD HH:mm', () => {
    // 用本地时间构造再转 ISO，断言就与运行机器的时区无关
    const local = new Date(2026, 11, 5, 23, 19, 42)
    expect(formatBuildTime(local.toISOString())).toBe('2026-12-05 23:19')
  })

  it('个位月/日/时/分补零', () => {
    const local = new Date(2026, 0, 2, 3, 4)
    expect(formatBuildTime(local.toISOString())).toBe('2026-01-02 03:04')
  })

  it('空值与非法的 ISO 返回空串（界面据此隐藏这一行）', () => {
    expect(formatBuildTime('')).toBe('')
    expect(formatBuildTime('not-a-date')).toBe('')
  })
})
