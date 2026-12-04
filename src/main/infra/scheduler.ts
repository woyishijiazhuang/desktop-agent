import { db } from '../database'
import type { ScheduledTask } from '../database/scheduled-tasks'
import type { AgentService } from '../services/agent-service'
import { computeNextRunAt, describeSchedule } from '@shared/schedule'
import { extractMessageText } from '@shared/message-text'
import { notifyAgentFinished } from './notifier'
import {
  markScheduledAutoAllow,
  clearScheduledAutoAllow
} from '../agent/runtime/schedule-auto-allow'
import { createLogger } from '../utils/log'

const log = createLogger('scheduler')

/** 调度轮询间隔：任务最小粒度为 1 分钟，30s 轮询足够且几乎无开销。 */
const TICK_INTERVAL_MS = 30_000
/** 启动后首次检查延迟：错开启动高峰（窗口创建/数据库打开），避免抢占首屏。 */
const FIRST_TICK_DELAY_MS = 5_000
/** 单次运行上限：超时强制中止，防止任务挂死占住会话。 */
const RUN_TIMEOUT_MS = 30 * 60_000
/** 错过太久（应用期间休眠/退出）的任务不再补跑，直接顺延到下一次，避免启动即风暴。 */
const MISSED_GRACE_MS = 10 * 60_000

/** 正在运行的任务 id（同任务不并发；进程内唯一，重启后自然清空）。 */
const running = new Set<string>()
let timer: ReturnType<typeof setInterval> | null = null
let agentService: AgentService | null = null

/** 通知正文：取本次新增的最后一条 assistant 消息作为摘要。 */
function summarizeRun(sessionId: string): string {
  try {
    const messages = db.listMessagesBySession(sessionId)
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]
      if (m.role !== 'assistant') continue
      const text = extractMessageText(m.content, ' ').replace(/\s+/g, ' ').trim()
      if (text) return text.slice(0, 140)
    }
  } catch (err) {
    log.warn('读取定时任务结果失败', { sessionId, error: String(err) })
  }
  return '任务已完成'
}

/** 为任务解析本次运行使用的会话：复用已存在的，否则新建（标题带「定时」前缀便于识别）。 */
function resolveRunSession(task: ScheduledTask): string {
  if (task.sessionId) {
    const existing = db.getSession(task.sessionId)
    if (existing && !existing.deletedAt) return existing.id
  }
  const session = db.createSession({
    workdir: task.workdir || undefined,
    title: `【定时】${task.title}`
  })
  // 复用了不存在的会话时把新会话 id 写回任务，后续运行继续追加到同一会话
  if (task.sessionId) db.updateScheduledTask(task.id, { sessionId: session.id })
  return session.id
}

/** 计算并落库下一次执行时间；一次任务跑完即自动停用。 */
function scheduleNextRun(task: ScheduledTask, from: number, disableOnce = true): number | null {
  if (task.schedule.kind === 'once') {
    if (disableOnce) db.updateScheduledTask(task.id, { enabled: false, nextRunAt: null })
    return null
  }
  const next = computeNextRunAt(task.schedule, from)
  db.updateScheduledTask(task.id, { nextRunAt: next })
  return next
}

/** 执行单个任务：写库状态 → 跑 agent → 记录结果 → 通知。 */
async function runTask(
  task: ScheduledTask,
  options: { advanceSchedule?: boolean } = {}
): Promise<void> {
  if (!agentService) return
  const advanceSchedule = options.advanceSchedule !== false
  running.add(task.id)
  const startedAt = Date.now()
  db.markScheduledTaskRunning(task.id, startedAt)
  // 先算出下一次执行时间（间隔任务以「开始时间」为基准，避免运行耗时把节奏拖成漂移）
  if (advanceSchedule) scheduleNextRun(task, startedAt, task.schedule.kind === 'once')
  log.info('定时任务开始', {
    id: task.id,
    title: task.title,
    schedule: describeSchedule(task.schedule)
  })

  let sessionId: string | null = null
  let status: 'success' | 'error' | 'aborted' = 'success'
  let errorText: string | null = null

  try {
    sessionId = resolveRunSession(task)
    if (task.autoApprove) markScheduledAutoAllow(sessionId)
    const finished = new Promise<string | undefined>((resolve) => {
      void agentService!
        .prompt(sessionId!, task.prompt, undefined, undefined, undefined, {
          onFinished: (error) => resolve(error)
        })
        .catch((err) => resolve(err instanceof Error ? err.message : String(err)))
    })
    const timeout = new Promise<'timeout'>((resolve) => {
      setTimeout(() => resolve('timeout'), RUN_TIMEOUT_MS).unref?.()
    })
    const result = await Promise.race([finished, timeout])
    if (result === 'timeout') {
      status = 'aborted'
      errorText = '运行超过 30 分钟，已中止'
      await agentService.abort(sessionId)
    } else if (result) {
      status = 'error'
      errorText = result
    }
  } catch (err) {
    status = 'error'
    errorText = err instanceof Error ? err.message : String(err)
  } finally {
    if (sessionId) clearScheduledAutoAllow(sessionId)
    running.delete(task.id)
  }

  const now = Date.now()
  db.finishScheduledTaskRun(task.id, {
    status,
    error: errorText,
    sessionId,
    nextRunAt: db.getScheduledTask(task.id)?.nextRunAt ?? null
  })

  const title = status === 'success' ? `定时任务完成：${task.title}` : `定时任务失败：${task.title}`
  const body =
    status === 'success'
      ? summarizeRun(sessionId ?? '')
      : (errorText ?? '未知错误') + (sessionId ? '\n可打开对应会话查看详情' : '')
  void notifyAgentFinished({ title, body })
  log.info('定时任务结束', {
    id: task.id,
    status,
    durationMs: now - startedAt,
    error: errorText ?? undefined
  })
}

/** 检查一轮到期任务：串行执行，避免多个任务同时抢模型与工具。 */
async function tick(): Promise<void> {
  const now = Date.now()
  const due = db.listDueScheduledTasks(now)
  for (const task of due) {
    if (running.has(task.id)) continue
    // 错过太久（休眠/退出期间）不补跑，顺延到下一次
    if (task.nextRunAt !== null && now - task.nextRunAt > MISSED_GRACE_MS) {
      const next = scheduleNextRun(task, now)
      log.info('跳过超时任务并顺延', { id: task.id, nextRunAt: next })
      continue
    }
    await runTask(task)
  }
}

/** 启动调度器：复位残留运行态 + 补齐缺失的 next_run_at + 起轮询。 */
export function startScheduler(agent: AgentService): void {
  if (timer) return
  agentService = agent
  const reset = db.resetStaleRunningTasks()
  if (reset > 0) log.info('复位上次异常退出的运行状态', { count: reset })

  // 补齐 next_run_at：老任务/时间被系统休眠打乱/一次任务已过期
  for (const task of db.listScheduledTasks()) {
    if (!task.enabled) continue
    if (task.nextRunAt !== null && task.nextRunAt > Date.now()) continue
    if (task.schedule.kind === 'once') {
      const at = task.schedule.at ?? 0
      if (at <= Date.now()) {
        db.updateScheduledTask(task.id, { enabled: false, nextRunAt: null })
        log.info('一次任务已过期，自动停用', { id: task.id, title: task.title })
        continue
      }
    }
    const next = computeNextRunAt(task.schedule, Date.now())
    db.updateScheduledTask(task.id, { nextRunAt: next })
  }

  timer = setInterval(() => {
    void tick().catch((err) => log.error('调度轮询失败', { error: String(err) }))
  }, TICK_INTERVAL_MS)
  timer.unref?.()
  setTimeout(() => {
    void tick().catch((err) => log.error('首次调度检查失败', { error: String(err) }))
  }, FIRST_TICK_DELAY_MS).unref?.()
  log.info('调度器已启动', { tickMs: TICK_INTERVAL_MS, tasks: db.listScheduledTasks().length })
}

/** 停止调度器（应用退出/测试用）。 */
export function stopScheduler(): void {
  if (timer) clearInterval(timer)
  timer = null
  agentService = null
  running.clear()
}

/** 立即运行一次（用户点「立即运行」）：不改调度节奏，失败信息照常落库。 */
export async function runScheduledTaskNow(id: string): Promise<ScheduledTask | undefined> {
  const task = db.getScheduledTask(id)
  if (!task) throw new Error('定时任务不存在')
  if (running.has(id)) throw new Error('该任务正在运行中')
  await runTask(task, { advanceSchedule: false })
  return db.getScheduledTask(id)
}

/** 当前是否有任务正在运行（设置页展示用）。 */
export function isScheduledTaskRunning(id: string): boolean {
  return running.has(id)
}
