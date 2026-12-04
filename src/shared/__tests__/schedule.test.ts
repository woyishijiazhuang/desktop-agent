import { describe, expect, it } from 'vitest'
import {
  computeNextRunAt,
  describeSchedule,
  parseClockTime,
  validateSchedule,
  type TaskSchedule
} from '@shared/schedule'

/** 本地时区的固定时刻（避免测试依赖运行机器的时区）。 */
function local(y: number, mo: number, d: number, h = 0, mi = 0): number {
  return new Date(y, mo - 1, d, h, mi, 0, 0).getTime()
}

describe('parseClockTime', () => {
  it('接受合法时刻', () => {
    expect(parseClockTime('09:05')).toEqual({ hour: 9, minute: 5 })
    expect(parseClockTime('23:59')).toEqual({ hour: 23, minute: 59 })
    expect(parseClockTime('0:00')).toEqual({ hour: 0, minute: 0 })
  })

  it('拒绝越界与格式错误', () => {
    expect(parseClockTime('24:00')).toBeNull()
    expect(parseClockTime('12:60')).toBeNull()
    expect(parseClockTime('9-30')).toBeNull()
    expect(parseClockTime('')).toBeNull()
    expect(parseClockTime(undefined)).toBeNull()
  })
})

describe('validateSchedule', () => {
  it('一次任务必须有执行时间', () => {
    expect(validateSchedule({ kind: 'once' })).not.toBeNull()
    expect(validateSchedule({ kind: 'once', at: local(2026, 12, 5, 9) })).toBeNull()
  })

  it('间隔任务限制在 1 分钟 ~ 7 天', () => {
    expect(validateSchedule({ kind: 'interval', everyMinutes: 0 })).not.toBeNull()
    expect(validateSchedule({ kind: 'interval', everyMinutes: 1 })).toBeNull()
    expect(validateSchedule({ kind: 'interval', everyMinutes: 30 })).toBeNull()
    expect(validateSchedule({ kind: 'interval', everyMinutes: 7 * 24 * 60 + 1 })).not.toBeNull()
  })

  it('每天/每周必须有时刻，每周还要有星期', () => {
    expect(validateSchedule({ kind: 'daily', time: '9:00' })).toBeNull()
    expect(validateSchedule({ kind: 'daily', time: '25:00' })).not.toBeNull()
    expect(validateSchedule({ kind: 'weekly', time: '09:00', weekday: 3 })).toBeNull()
    expect(validateSchedule({ kind: 'weekly', time: '09:00', weekday: 0 })).not.toBeNull()
    expect(validateSchedule({ kind: 'weekly', time: '09:00', weekday: 8 })).not.toBeNull()
  })
})

describe('computeNextRunAt', () => {
  const from = local(2026, 12, 4, 10, 30) // 2026-12-04 10:30 本地时间（周五）

  it('一次任务：未到期返回原时刻，过期返回 null', () => {
    const future = local(2026, 12, 4, 12)
    expect(computeNextRunAt({ kind: 'once', at: future }, from)).toBe(future)
    expect(computeNextRunAt({ kind: 'once', at: from - 1000 }, from)).toBeNull()
  })

  it('间隔任务：从现在起加 N 分钟', () => {
    expect(computeNextRunAt({ kind: 'interval', everyMinutes: 15 }, from)).toBe(from + 15 * 60_000)
  })

  it('每天：当天时刻未到取今天，已过取明天', () => {
    expect(computeNextRunAt({ kind: 'daily', time: '18:00' }, from)).toBe(local(2026, 12, 4, 18))
    expect(computeNextRunAt({ kind: 'daily', time: '08:00' }, from)).toBe(local(2026, 12, 5, 8))
  })

  it('每天：恰好等于当前时刻时顺延到明天（严格大于 from）', () => {
    expect(computeNextRunAt({ kind: 'daily', time: '10:30' }, from)).toBe(
      local(2026, 12, 5, 10, 30)
    )
  })

  it('每周：取本周目标日，已过则下周', () => {
    // 2026-12-04 是周五 → 周六（6）= 12-05
    expect(computeNextRunAt({ kind: 'weekly', weekday: 6, time: '09:00' }, from)).toBe(
      local(2026, 12, 5, 9)
    )
    // 周五当天时刻已过 → 下周
    expect(computeNextRunAt({ kind: 'weekly', weekday: 5, time: '09:00' }, from)).toBe(
      local(2026, 12, 11, 9)
    )
    // 周日（7）→ 12-06
    expect(computeNextRunAt({ kind: 'weekly', weekday: 7, time: '09:00' }, from)).toBe(
      local(2026, 12, 6, 9)
    )
  })

  it('非法规则返回 null', () => {
    expect(computeNextRunAt({ kind: 'daily', time: 'bad' }, from)).toBeNull()
    expect(computeNextRunAt({ kind: 'interval' }, from)).toBeNull()
  })
})

describe('describeSchedule', () => {
  const cases: [TaskSchedule, string][] = [
    [{ kind: 'once', at: local(2026, 12, 5, 9, 30) }, '仅一次 · 12-05 09:30'],
    [{ kind: 'interval', everyMinutes: 30 }, '每 30 分钟'],
    [{ kind: 'interval', everyMinutes: 120 }, '每 2 小时'],
    [{ kind: 'daily', time: '09:00' }, '每天 09:00'],
    [{ kind: 'weekly', weekday: 3, time: '18:00' }, '每周三 18:00']
  ]

  it.each(cases)('%o → %s', (schedule, expected) => {
    expect(describeSchedule(schedule)).toBe(expected)
  })
})
