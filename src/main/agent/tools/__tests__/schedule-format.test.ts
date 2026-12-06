import { describe, expect, it } from 'vitest'
import type { ScheduledTask } from '../../../database/scheduled-tasks'
import {
  buildSchedule,
  formatTaskDetail,
  formatTaskLine,
  mergeTaskInput,
  parseAtText,
  type TaskViewLike
} from '../schedule-format'

/** 固定「现在」：2026-12-06 10:00 本地时间，避免用例随时钟漂移。 */
const NOW = new Date(2026, 11, 6, 10, 0, 0).getTime()

function task(patch: Partial<ScheduledTask> = {}): ScheduledTask {
  return {
    id: 't-1',
    title: '每日部署检查',
    prompt: '检查生产环境部署状态，输出一句话结论',
    workdir: '/work/app',
    schedule: { kind: 'daily', time: '09:00' },
    enabled: true,
    sessionId: null,
    autoApprove: true,
    nextRunAt: NOW + 23 * 3600_000,
    lastRunAt: null,
    lastStatus: null,
    lastError: null,
    lastSessionId: null,
    runCount: 0,
    createdAt: NOW,
    updatedAt: NOW,
    ...patch
  }
}

function view(patch: Partial<TaskViewLike> = {}): TaskViewLike {
  return { ...task(), ...patch }
}

describe('parseAtText', () => {
  it('解析「YYYY-MM-DD HH:mm」为本地时间', () => {
    expect(parseAtText('2026-12-07 09:30')).toBe(new Date(2026, 11, 7, 9, 30).getTime())
  })

  it('兼容斜杠与单个数字的小时', () => {
    expect(parseAtText('2026/12/7 9:05')).toBe(new Date(2026, 11, 7, 9, 5).getTime())
  })

  it('空值与自然语言都给出可照做的格式提示', () => {
    expect(() => parseAtText('')).toThrow(/2026-12-07 09:00/)
    expect(() => parseAtText('明天早上九点')).toThrow(/2026-12-07 09:00/)
  })
})

describe('buildSchedule', () => {
  it('把扁平参数组装成四种调度规则', () => {
    expect(buildSchedule({ kind: 'interval', everyMinutes: 30 }, NOW)).toEqual({
      kind: 'interval',
      everyMinutes: 30
    })
    expect(buildSchedule({ kind: 'daily', time: '21:15' }, NOW)).toEqual({
      kind: 'daily',
      time: '21:15'
    })
    expect(buildSchedule({ kind: 'weekly', time: '08:00', weekday: 3 }, NOW)).toEqual({
      kind: 'weekly',
      time: '08:00',
      weekday: 3
    })
  })

  it('一次性任务的执行时间必须晚于现在（避免建出永不触发的任务）', () => {
    expect(() => buildSchedule({ kind: 'once', at: '2026-12-06 09:00' }, NOW)).toThrow(
      /必须晚于当前时间/
    )
    expect(buildSchedule({ kind: 'once', at: '2026-12-06 10:01' }, NOW)).toEqual({
      kind: 'once',
      at: new Date(2026, 11, 6, 10, 1).getTime()
    })
  })

  it('缺字段时沿用界面同一套文案（不另造一份）', () => {
    expect(() => buildSchedule({ kind: 'daily' }, NOW)).toThrow(/00:00 - 23:59/)
    expect(() => buildSchedule({ kind: 'interval', everyMinutes: 0 }, NOW)).toThrow(/间隔不能小于/)
    expect(() => buildSchedule({ kind: 'weekly', time: '08:00', weekday: 9 }, NOW)).toThrow(
      /请选择星期几/
    )
  })
})

describe('mergeTaskInput', () => {
  it('只改传入的字段，其余沿用原任务', () => {
    const merged = mergeTaskInput(task(), { title: '改名后的任务' }, 'sess-9')
    expect(merged.title).toBe('改名后的任务')
    expect(merged.prompt).toBe('检查生产环境部署状态，输出一句话结论')
    expect(merged.workdir).toBe('/work/app')
    expect(merged.schedule).toEqual({ kind: 'daily', time: '09:00' })
    expect(merged.enabled).toBe(true)
    // 未提会话设置 → 保留原值（这里是「每次新建会话」）
    expect(merged.sessionId).toBeNull()
  })

  it('reuseCurrentSession 三态：不改 / 复用当前对话 / 恢复每次新建', () => {
    const existing = task({ sessionId: 'old-sess' })
    expect(mergeTaskInput(existing, {}, 'sess-9').sessionId).toBe('old-sess')
    expect(mergeTaskInput(existing, { reuseCurrentSession: true }, 'sess-9').sessionId).toBe(
      'sess-9'
    )
    expect(mergeTaskInput(existing, { reuseCurrentSession: false }, 'sess-9').sessionId).toBeNull()
  })

  it('传入新规则时走校验（过去的一次性时间直接拒绝）', () => {
    expect(() =>
      mergeTaskInput(task(), { schedule: { kind: 'once', at: '2020-01-01 00:00' } }, 'sess-9')
    ).toThrow(/必须晚于当前时间/)
  })
})

describe('formatTaskLine / formatTaskDetail', () => {
  it('列表行带 id、规则、状态与下次时间', () => {
    const line = formatTaskLine(view())
    expect(line).toContain('[t-1]')
    expect(line).toContain('每日部署检查')
    expect(line).toContain('每天 09:00')
    expect(line).toContain('启用')
    expect(line).toContain('上次 从未运行')
  })

  it('停用 + 运行中 + 上次失败都要能看出来', () => {
    const line = formatTaskLine(
      view({
        enabled: false,
        running: true,
        nextRunAt: null,
        lastRunAt: NOW - 3600_000,
        lastStatus: 'error',
        lastError: 'ENOENT: 找不到 /work/app'
      })
    )
    expect(line).toContain('停用/运行中')
    expect(line).toContain('下次 不再排期')
    expect(line).toContain('(error)')
    expect(line).toContain('ENOENT')
  })

  it('详情必须写明「无人值守会自动放行危险工具」', () => {
    const detail = formatTaskDetail(view())
    expect(detail).toContain('规则: 每天 09:00')
    expect(detail).toContain('工作区: /work/app')
    expect(detail).toContain('每次新建会话')
    expect(detail).toContain('自动放行危险工具')
  })

  it('没填工作区 / 复用会话 / 关闭自动放行时的措辞', () => {
    const detail = formatTaskDetail(view({ workdir: '', sessionId: 'sess-9', autoApprove: false }))
    expect(detail).toContain('默认工作区')
    expect(detail).toContain('追加到会话 sess-9')
    expect(detail).toContain('需人工确认')
  })

  it('长 prompt 在详情里截断，不把整段指令塞进卡片', () => {
    const detail = formatTaskDetail(view({ prompt: '甲'.repeat(400) }))
    expect(detail).toContain('…')
    expect(detail.length).toBeLessThan(400)
  })
})
