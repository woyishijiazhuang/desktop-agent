import type { DatabaseSync } from 'node:sqlite'
import type { TaskSchedule } from '@shared/schedule'

/**
 * 定时任务（schedule）域 API。
 *
 * 设计取舍：
 * - 调度规则以 JSON 存 `schedule` 列（结构见 shared/schedule.ts），便于后续扩展字段；
 * - `next_run_at` 由主进程调度器在每次跑完/启动时计算并落库，渲染层只读不写，
 *   避免「界面算一次、主进程算一次」两套时间产生漂移；
 * - `last_status` 里的 `running` 只在本次进程生命周期内有意义（崩溃后残留态在启动时被重置）。
 */

export type ScheduledTaskRunStatus = 'success' | 'error' | 'aborted' | 'running'

export interface ScheduledTask {
  id: string
  title: string
  prompt: string
  /** 任务所属工作区（决定可写边界与工具沙箱范围）。 */
  workdir: string
  schedule: TaskSchedule
  enabled: boolean
  /** 复用会话 id：非空则每次运行追加到同一会话（适合「每日简报」这类同一话题）。 */
  sessionId: string | null
  /** 无人值守时是否自动放行危险工具（破坏性命令仍需人工确认）。 */
  autoApprove: boolean
  nextRunAt: number | null
  lastRunAt: number | null
  lastStatus: ScheduledTaskRunStatus | null
  lastError: string | null
  /** 上一次运行落到的会话 id（前端「查看结果」跳转用）。 */
  lastSessionId: string | null
  runCount: number
  createdAt: number
  updatedAt: number
}

export interface CreateScheduledTaskInput {
  title: string
  prompt: string
  workdir: string
  schedule: TaskSchedule
  enabled?: boolean
  sessionId?: string | null
  autoApprove?: boolean
  nextRunAt?: number | null
}

export interface UpdateScheduledTaskInput {
  title?: string
  prompt?: string
  workdir?: string
  schedule?: TaskSchedule
  enabled?: boolean
  sessionId?: string | null
  autoApprove?: boolean
  nextRunAt?: number | null
}

export interface FinishScheduledRunInput {
  status: Exclude<ScheduledTaskRunStatus, 'running'>
  error?: string | null
  sessionId?: string | null
  nextRunAt: number | null
}

interface ScheduledTaskRow {
  id: string
  title: string
  prompt: string
  workdir: string
  schedule: string
  enabled: number
  session_id: string | null
  auto_approve: number
  next_run_at: number | null
  last_run_at: number | null
  last_status: string | null
  last_error: string | null
  last_session_id: string | null
  run_count: number
  created_at: number
  updated_at: number
}

/** 调度器中「到点待跑」的任务（含非持久化的运行态判断所需的字段）。 */
export interface ScheduledTaskApi {
  listScheduledTasks(): ScheduledTask[]
  getScheduledTask(id: string): ScheduledTask | undefined
  createScheduledTask(input: CreateScheduledTaskInput): ScheduledTask
  updateScheduledTask(id: string, patch: UpdateScheduledTaskInput): ScheduledTask
  deleteScheduledTask(id: string): void
  /** 已到点且启用的任务（按 next_run_at 升序）。 */
  listDueScheduledTasks(now: number): ScheduledTask[]
  /** 标记开始运行：记录 last_run_at / last_status=running（崩溃后由启动逻辑重置）。 */
  markScheduledTaskRunning(id: string, startedAt: number): void
  /** 记录运行结束：状态、错误、结果会话与下一次执行时间。 */
  finishScheduledTaskRun(id: string, input: FinishScheduledRunInput): void
  /** 应用启动时把残留的 running 状态复位（进程崩溃/强退后不会永远显示“运行中”）。 */
  resetStaleRunningTasks(): number
}

function parseSchedule(raw: string): TaskSchedule {
  try {
    return JSON.parse(raw) as TaskSchedule
  } catch {
    return { kind: 'interval', everyMinutes: 60 }
  }
}

function toTask(row: ScheduledTaskRow): ScheduledTask {
  return {
    id: row.id,
    title: row.title,
    prompt: row.prompt,
    workdir: row.workdir,
    schedule: parseSchedule(row.schedule),
    enabled: row.enabled === 1,
    sessionId: row.session_id,
    autoApprove: row.auto_approve === 1,
    nextRunAt: row.next_run_at,
    lastRunAt: row.last_run_at,
    lastStatus: (row.last_status as ScheduledTaskRunStatus | null) ?? null,
    lastError: row.last_error,
    lastSessionId: row.last_session_id,
    runCount: row.run_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }
}

export function createScheduledTasksApi(db: DatabaseSync): ScheduledTaskApi {
  const selectById = (id: string): ScheduledTaskRow | undefined =>
    db.prepare('SELECT * FROM scheduled_tasks WHERE id = ?').get(id) as unknown as
      | ScheduledTaskRow
      | undefined

  const requireTask = (id: string): ScheduledTaskRow => {
    const row = selectById(id)
    if (!row) throw new Error(`定时任务不存在: ${id}`)
    return row
  }

  return {
    listScheduledTasks(): ScheduledTask[] {
      const rows = db
        .prepare('SELECT * FROM scheduled_tasks ORDER BY enabled DESC, next_run_at ASC')
        .all() as unknown as ScheduledTaskRow[]
      return rows.map(toTask)
    },

    getScheduledTask(id: string): ScheduledTask | undefined {
      const row = selectById(id)
      return row ? toTask(row) : undefined
    },

    createScheduledTask(input: CreateScheduledTaskInput): ScheduledTask {
      const id = crypto.randomUUID()
      const now = Date.now()
      db.prepare(
        `INSERT INTO scheduled_tasks (
           id, title, prompt, workdir, schedule, enabled, session_id, auto_approve,
           next_run_at, run_count, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
      ).run(
        id,
        input.title,
        input.prompt,
        input.workdir,
        JSON.stringify(input.schedule),
        input.enabled === false ? 0 : 1,
        input.sessionId ?? null,
        input.autoApprove === false ? 0 : 1,
        input.nextRunAt ?? null,
        now,
        now
      )
      return toTask(requireTask(id))
    },

    updateScheduledTask(id: string, patch: UpdateScheduledTaskInput): ScheduledTask {
      requireTask(id)
      const sets: string[] = []
      const args: (string | number | null)[] = []
      const push = (column: string, value: string | number | null): void => {
        sets.push(`${column} = ?`)
        args.push(value)
      }
      if (patch.title !== undefined) push('title', patch.title)
      if (patch.prompt !== undefined) push('prompt', patch.prompt)
      if (patch.workdir !== undefined) push('workdir', patch.workdir)
      if (patch.schedule !== undefined) push('schedule', JSON.stringify(patch.schedule))
      if (patch.enabled !== undefined) push('enabled', patch.enabled ? 1 : 0)
      if (patch.sessionId !== undefined) push('session_id', patch.sessionId)
      if (patch.autoApprove !== undefined) push('auto_approve', patch.autoApprove ? 1 : 0)
      if (patch.nextRunAt !== undefined) push('next_run_at', patch.nextRunAt)
      push('updated_at', Date.now())
      db.prepare(`UPDATE scheduled_tasks SET ${sets.join(', ')} WHERE id = ?`).run(...args, id)
      return toTask(requireTask(id))
    },

    deleteScheduledTask(id: string): void {
      db.prepare('DELETE FROM scheduled_tasks WHERE id = ?').run(id)
    },

    listDueScheduledTasks(now: number): ScheduledTask[] {
      const rows = db
        .prepare(
          `SELECT * FROM scheduled_tasks
           WHERE enabled = 1 AND next_run_at IS NOT NULL AND next_run_at <= ?
           ORDER BY next_run_at ASC`
        )
        .all(now) as unknown as ScheduledTaskRow[]
      return rows.map(toTask)
    },

    markScheduledTaskRunning(id: string, startedAt: number): void {
      db.prepare(
        `UPDATE scheduled_tasks
         SET last_run_at = ?, last_status = 'running', last_error = NULL,
             run_count = run_count + 1, updated_at = ?
         WHERE id = ?`
      ).run(startedAt, startedAt, id)
    },

    finishScheduledTaskRun(id: string, input: FinishScheduledRunInput): void {
      db.prepare(
        `UPDATE scheduled_tasks
         SET last_status = ?, last_error = ?, last_session_id = ?, next_run_at = ?, updated_at = ?
         WHERE id = ?`
      ).run(
        input.status,
        input.error ?? null,
        input.sessionId ?? null,
        input.nextRunAt,
        Date.now(),
        id
      )
    },

    resetStaleRunningTasks(): number {
      const res = db
        .prepare("UPDATE scheduled_tasks SET last_status = 'aborted' WHERE last_status = 'running'")
        .run()
      return Number(res.changes ?? 0)
    }
  }
}
