import {
  describeSchedule,
  formatDateTime,
  validateScheduleSubmission,
  type TaskSchedule
} from '@shared/schedule'
import type { ScheduledTask } from '../../database/scheduled-tasks'
import type { ScheduledTaskInput } from '../../services/schedule-input'

/**
 * 定时任务工具的纯逻辑（参数解析 / 合并 / 文本渲染）。
 *
 * 单独拆出来是为了可单测：工具本体依赖 db 单例（打开真实 userData），
 * 直接 import 会拖起整个数据库，而这几个函数全都可以用普通对象验证。
 */

/** Agent 传来的调度规则：时间一律用本地时间字符串，不用 unix 毫秒。 */
export interface ScheduleArg {
  kind: 'once' | 'interval' | 'daily' | 'weekly'
  /** kind=once 的执行时间，本地时区 `YYYY-MM-DD HH:mm`（也接受 ISO 串）。 */
  at?: string
  /** kind=interval 的间隔分钟数。 */
  everyMinutes?: number
  /** kind=daily/weekly 的执行时刻 `HH:mm`。 */
  time?: string
  /** kind=weekly 的星期几，1 = 周一 … 7 = 周日。 */
  weekday?: number
}

/**
 * 解析本地时间字符串为 unix 毫秒。
 *
 * 刻意不让模型直接给毫秒时间戳：那是它最容易算错的一类值（年份/时区错一位就是
 * 「任务建好了但永远不跑」）。只接受人写得出的形态，其余一律报错并给出格式示例。
 */
export function parseAtText(text: string, now: number = Date.now()): number {
  const raw = text.trim()
  if (!raw) {
    throw new Error('kind=once 时必须提供 at，格式「2026-12-07 09:00」（本地时区）')
  }
  const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(raw)
  if (m) {
    const d = new Date(
      Number(m[1]),
      Number(m[2]) - 1,
      Number(m[3]),
      Number(m[4] ?? 0),
      Number(m[5] ?? 0),
      Number(m[6] ?? 0)
    )
    if (Number.isNaN(d.getTime())) {
      throw new Error(`无法识别的时间「${text}」，请用「2026-12-07 09:00」格式（本地时区）`)
    }
    return d.getTime()
  }
  // 带时区的 ISO 串（模型偶尔会写 2026-12-07T09:00:00+08:00）：交给 Date.parse
  const ts = Date.parse(raw)
  if (Number.isNaN(ts)) {
    throw new Error(`无法识别的时间「${text}」，请用「2026-12-07 09:00」格式（本地时区）`)
  }
  void now
  return ts
}

/** 把 Agent 的扁平参数组装成 TaskSchedule，并做提交态校验（含「一次性不能选过去」）。 */
export function buildSchedule(arg: ScheduleArg, now: number = Date.now()): TaskSchedule {
  let schedule: TaskSchedule
  switch (arg.kind) {
    case 'once':
      schedule = { kind: 'once', at: parseAtText(arg.at ?? '', now) }
      break
    case 'interval':
      schedule = { kind: 'interval', everyMinutes: arg.everyMinutes ?? 0 }
      break
    case 'daily':
      schedule = { kind: 'daily', time: (arg.time ?? '').trim() }
      break
    case 'weekly':
      schedule = { kind: 'weekly', time: (arg.time ?? '').trim(), weekday: arg.weekday ?? 0 }
      break
    default:
      throw new Error(`未知的调度类型「${String((arg as { kind?: unknown }).kind)}」`)
  }
  const error = validateScheduleSubmission(schedule, now)
  if (error) throw new Error(error)
  return schedule
}

/** 修改时允许给出的字段；未给出的沿用任务原值。 */
export interface TaskPatch {
  title?: string
  prompt?: string
  workdir?: string
  schedule?: ScheduleArg
  enabled?: boolean
  /** true = 追加到当前对话会话；false = 每次新建会话（不改则沿用原设置）。 */
  reuseCurrentSession?: boolean
  autoApprove?: boolean
}

/**
 * 合并「原任务 + 本次修改」成一份完整入参。
 *
 * 服务层的 update 要的是全量字段（它不区分「没给」与「给空」），所以工具侧必须先读再合并；
 * 这样模型改一个标题时不必重述 prompt / 工作区 / 规则。
 */
export function mergeTaskInput(
  existing: Pick<
    ScheduledTask,
    'title' | 'prompt' | 'workdir' | 'schedule' | 'enabled' | 'sessionId' | 'autoApprove'
  >,
  patch: TaskPatch,
  currentSessionId: string
): ScheduledTaskInput {
  let sessionId = existing.sessionId
  if (patch.reuseCurrentSession !== undefined) {
    sessionId = patch.reuseCurrentSession ? currentSessionId || null : null
  }
  return {
    title: patch.title ?? existing.title,
    prompt: patch.prompt ?? existing.prompt,
    workdir: patch.workdir ?? existing.workdir,
    schedule: patch.schedule ? buildSchedule(patch.schedule) : existing.schedule,
    enabled: patch.enabled ?? existing.enabled,
    sessionId,
    autoApprove: patch.autoApprove ?? existing.autoApprove
  }
}

/** 列表/结果里展示的任务字段（ScheduledTask 的子集，便于测试直接构造）。 */
export type TaskViewLike = Pick<
  ScheduledTask,
  | 'id'
  | 'title'
  | 'prompt'
  | 'workdir'
  | 'schedule'
  | 'enabled'
  | 'sessionId'
  | 'autoApprove'
  | 'nextRunAt'
  | 'lastRunAt'
  | 'lastStatus'
  | 'lastError'
  | 'runCount'
> & { running?: boolean }

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

/** 一行式摘要（列表用）：id 放在开头，模型后续调用可直接引用。 */
export function formatTaskLine(t: TaskViewLike): string {
  const flags = [t.enabled ? '启用' : '停用']
  if (t.running) flags.push('运行中')
  const next = t.nextRunAt ? formatDateTime(t.nextRunAt) : '不再排期'
  const last = t.lastRunAt ? formatDateTime(t.lastRunAt) : '从未运行'
  const status = t.lastRunAt && t.lastStatus ? `(${t.lastStatus})` : ''
  const err = t.lastStatus === 'error' && t.lastError ? ` 上次错误: ${clip(t.lastError, 60)}` : ''
  return `[${t.id}] ${t.title} — ${describeSchedule(t.schedule)} · ${flags.join('/')} · 下次 ${next} · 上次 ${last}${status}${err}`
}

/** 多行详情（创建/修改后的回执）：把「无人值守会怎样」写清楚，避免用户不知情。 */
export function formatTaskDetail(t: TaskViewLike): string {
  return [
    `id: ${t.id}`,
    `标题: ${t.title}`,
    `内容: ${clip(t.prompt, 200)}`,
    `规则: ${describeSchedule(t.schedule)}`,
    `状态: ${t.enabled ? '启用' : '停用'}${t.running ? '（正在运行）' : ''}`,
    `下次执行: ${t.nextRunAt ? formatDateTime(t.nextRunAt) : '不再排期（已停用或一次任务已完成）'}`,
    `工作区: ${t.workdir || '默认工作区'}`,
    `运行方式: ${t.sessionId ? `追加到会话 ${t.sessionId}` : '每次新建会话'}；${
      t.autoApprove ? '无人值守时自动放行危险工具（破坏性命令仍需人工）' : '危险工具需人工确认'
    }`
  ].join('\n')
}
