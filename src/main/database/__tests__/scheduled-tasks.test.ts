import { beforeEach, describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import {
  createScheduledTasksApi,
  type ScheduledTaskApi,
  type ScheduledTask
} from '../scheduled-tasks'

/**
 * 定时任务表 CRUD 与「到点查询」的单测。
 * 直接建一张内存表（不引入 electron 依赖），验证 SQL 与字段映射；
 * 调度时间计算在 shared/__tests__/schedule.test.ts 里覆盖。
 */

const DDL = `
  CREATE TABLE scheduled_tasks (
    id              TEXT PRIMARY KEY,
    title           TEXT NOT NULL,
    prompt          TEXT NOT NULL,
    workdir         TEXT NOT NULL DEFAULT '',
    schedule        TEXT NOT NULL,
    enabled         INTEGER NOT NULL DEFAULT 1,
    session_id      TEXT,
    auto_approve    INTEGER NOT NULL DEFAULT 1,
    next_run_at     INTEGER,
    last_run_at     INTEGER,
    last_status     TEXT,
    last_error      TEXT,
    last_session_id TEXT,
    run_count       INTEGER NOT NULL DEFAULT 0,
    created_at      INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
    updated_at      INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
  ) STRICT
`

let db: DatabaseSync
let api: ScheduledTaskApi

beforeEach(() => {
  db = new DatabaseSync(':memory:')
  db.exec(DDL)
  api = createScheduledTasksApi(db)
})

function createDaily(title = '每日简报', nextRunAt = 1000): ScheduledTask {
  return api.createScheduledTask({
    title,
    prompt: '汇总昨天的提交',
    workdir: '/tmp/work',
    schedule: { kind: 'daily', time: '09:00' },
    nextRunAt
  })
}

describe('scheduled tasks CRUD', () => {
  it('创建后按 camelCase 返回，默认启用 + 自动放行', () => {
    const task = createDaily()
    expect(task.title).toBe('每日简报')
    expect(task.schedule).toEqual({ kind: 'daily', time: '09:00' })
    expect(task.enabled).toBe(true)
    expect(task.autoApprove).toBe(true)
    expect(task.runCount).toBe(0)
    expect(task.sessionId).toBeNull()
    expect(api.getScheduledTask(task.id)?.id).toBe(task.id)
  })

  it('更新支持部分字段，重算 nextRunAt，schedule 以 JSON 读回', () => {
    const task = createDaily()
    const updated = api.updateScheduledTask(task.id, {
      title: '改名',
      schedule: { kind: 'weekly', weekday: 1, time: '08:30' },
      nextRunAt: 2000
    })
    expect(updated.title).toBe('改名')
    expect(updated.schedule).toEqual({ kind: 'weekly', weekday: 1, time: '08:30' })
    expect(updated.nextRunAt).toBe(2000)
    expect(updated.prompt).toBe('汇总昨天的提交')
  })

  it('更新不存在的任务直接报错', () => {
    expect(() => api.updateScheduledTask('nope', { title: 'x' })).toThrow(/不存在/)
  })

  it('删除后查不到', () => {
    const task = createDaily()
    api.deleteScheduledTask(task.id)
    expect(api.getScheduledTask(task.id)).toBeUndefined()
    expect(api.listScheduledTasks()).toHaveLength(0)
  })
})

describe('到期查询与运行状态', () => {
  it('只返回启用且 next_run_at <= now 的任务，并按时间升序', () => {
    const late = createDaily('晚', 3000)
    const early = createDaily('早', 1000)
    const disabled = createDaily('停用', 500)
    api.updateScheduledTask(disabled.id, { enabled: false })
    const noSchedule = api.createScheduledTask({
      title: '无时间',
      prompt: 'x',
      workdir: '/tmp/work',
      schedule: { kind: 'once', at: 9e12 },
      nextRunAt: null
    })

    const due = api.listDueScheduledTasks(2000)
    expect(due.map((t) => t.id)).toEqual([early.id])
    expect(api.listDueScheduledTasks(5000).map((t) => t.id)).toEqual([early.id, late.id])
    expect(api.listDueScheduledTasks(5000).some((t) => t.id === noSchedule.id)).toBe(false)
  })

  it('markRunning 累加次数并置 running；finish 记录结果与下一次时间', () => {
    const task = createDaily()
    api.markScheduledTaskRunning(task.id, 12345)
    let current = api.getScheduledTask(task.id)!
    expect(current.lastStatus).toBe('running')
    expect(current.lastRunAt).toBe(12345)
    expect(current.runCount).toBe(1)

    api.finishScheduledTaskRun(task.id, {
      status: 'error',
      error: '模型未配置',
      sessionId: 's-1',
      nextRunAt: 99999
    })
    current = api.getScheduledTask(task.id)!
    expect(current.lastStatus).toBe('error')
    expect(current.lastError).toBe('模型未配置')
    expect(current.lastSessionId).toBe('s-1')
    expect(current.nextRunAt).toBe(99999)
  })

  it('resetStaleRunningTasks 把残留 running 复位为 aborted', () => {
    const a = createDaily('a')
    const b = createDaily('b')
    api.markScheduledTaskRunning(a.id, 1)
    api.markScheduledTaskRunning(b.id, 2)
    expect(api.resetStaleRunningTasks()).toBe(2)
    expect(api.getScheduledTask(a.id)?.lastStatus).toBe('aborted')
    expect(api.getScheduledTask(b.id)?.lastStatus).toBe('aborted')
  })
})
