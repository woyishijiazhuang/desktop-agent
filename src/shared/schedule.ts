/**
 * 定时任务的调度规则（渲染层表单、主进程调度器、单测共用同一套纯函数）。
 *
 * 刻意不引入 cron 表达式：对个人助手场景，四种形态（一次 / 间隔 / 每天 / 每周）
 * 已覆盖绝大多数需求，且不依赖第三方库、边界可在单测里穷举。
 * 所有时间为本地时区，返回值统一 unix 毫秒（与库里其它时间列一致）。
 */

/** 一次 / 每 N 分钟 / 每天某时刻 / 每周某天某时刻。 */
export type ScheduleKind = 'once' | 'interval' | 'daily' | 'weekly'

export interface TaskSchedule {
  kind: ScheduleKind
  /** once：绝对执行时间（unix 毫秒）。 */
  at?: number
  /** interval：间隔分钟数（≥1）。 */
  everyMinutes?: number
  /** daily / weekly：当天执行时刻，24 小时制 `HH:mm`。 */
  time?: string
  /** weekly：星期几，1 = 周一 … 7 = 周日。 */
  weekday?: number
}

/** 间隔调度的下限（分钟）：避免误填 0 导致忙等。 */
export const MIN_INTERVAL_MINUTES = 1
/** 间隔调度的上限（分钟）：7 天，超过请改用每周。 */
export const MAX_INTERVAL_MINUTES = 7 * 24 * 60

/** 解析 `HH:mm`，非法返回 null。 */
export function parseClockTime(value: string | undefined): { hour: number; minute: number } | null {
  if (!value) return null
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim())
  if (!m) return null
  const hour = Number(m[1])
  const minute = Number(m[2])
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null
  return { hour, minute }
}

/** 校验调度规则，返回错误文案；合法返回 null。 */
export function validateSchedule(schedule: TaskSchedule): string | null {
  switch (schedule.kind) {
    case 'once':
      if (typeof schedule.at !== 'number' || !Number.isFinite(schedule.at)) {
        return '请选择执行时间'
      }
      return null
    case 'interval': {
      const n = schedule.everyMinutes
      if (typeof n !== 'number' || !Number.isInteger(n)) return '请填写间隔分钟数'
      if (n < MIN_INTERVAL_MINUTES) return `间隔不能小于 ${MIN_INTERVAL_MINUTES} 分钟`
      if (n > MAX_INTERVAL_MINUTES) return `间隔不能超过 ${MAX_INTERVAL_MINUTES} 分钟（7 天）`
      return null
    }
    case 'daily':
      return parseClockTime(schedule.time) ? null : '请填写 00:00 - 23:59 之间的时刻'
    case 'weekly': {
      if (typeof schedule.weekday !== 'number' || schedule.weekday < 1 || schedule.weekday > 7) {
        return '请选择星期几'
      }
      return parseClockTime(schedule.time) ? null : '请填写 00:00 - 23:59 之间的时刻'
    }
    default:
      return '未知的调度类型'
  }
}

/**
 * 提交态校验：在 `validateSchedule` 之上补「一次任务不能选过去」。
 *
 * 与 `validateSchedule` 分开是有意的——后者是**结构性**校验（调度器每秒都会调），
 * 不该依赖「现在」；只有用户在表单里点保存这一刻才需要「必须晚于当前时间」。
 * 渲染层表单与主进程落库共用本函数，避免两边文案/边界漂移。
 */
export function validateScheduleSubmission(
  schedule: TaskSchedule,
  now: number = Date.now()
): string | null {
  const shapeError = validateSchedule(schedule)
  if (shapeError) return shapeError
  if (schedule.kind === 'once' && (schedule.at as number) <= now) {
    return '执行时间必须晚于当前时间'
  }
  return null
}

/** 本地时区某天的 hour:minute 对应的时间戳。 */
function atLocalDay(base: Date, hour: number, minute: number): number {
  return new Date(base.getFullYear(), base.getMonth(), base.getDate(), hour, minute, 0, 0).getTime()
}

/**
 * 计算严格晚于 `from` 的下一次执行时间；无后续执行（一次任务已过期）返回 null。
 * 调用方保证 schedule 已通过 validateSchedule。
 */
export function computeNextRunAt(schedule: TaskSchedule, from: number): number | null {
  if (validateSchedule(schedule) !== null) return null
  switch (schedule.kind) {
    case 'once': {
      const at = schedule.at as number
      return at > from ? at : null
    }
    case 'interval':
      return from + (schedule.everyMinutes as number) * 60_000
    case 'daily': {
      const clock = parseClockTime(schedule.time)
      if (!clock) return null
      const candidate = atLocalDay(new Date(from), clock.hour, clock.minute)
      return candidate > from ? candidate : candidate + 24 * 60 * 60_000
    }
    case 'weekly': {
      const clock = parseClockTime(schedule.time)
      if (!clock) return null
      // 1..7（周一..周日）→ JS getDay() 的 0..6（周日..周六）
      const target = (schedule.weekday as number) % 7
      const base = new Date(from)
      const candidate = new Date(atLocalDay(base, clock.hour, clock.minute))
      const delta = (target - candidate.getDay() + 7) % 7
      candidate.setDate(candidate.getDate() + delta)
      if (candidate.getTime() <= from) candidate.setDate(candidate.getDate() + 7)
      return candidate.getTime()
    }
    default:
      return null
  }
}

const WEEKDAY_LABELS = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日']

/** 把一个时间戳格式化为 `MM-DD HH:mm`（本地时区）。 */
export function formatDateTime(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 调度规则的人类可读描述（设置页列表与确认弹窗展示用）。 */
export function describeSchedule(schedule: TaskSchedule): string {
  switch (schedule.kind) {
    case 'once':
      return typeof schedule.at === 'number' ? `仅一次 · ${formatDateTime(schedule.at)}` : '仅一次'
    case 'interval': {
      const n = schedule.everyMinutes ?? 0
      if (n >= 60 && n % 60 === 0) return `每 ${n / 60} 小时`
      return `每 ${n} 分钟`
    }
    case 'daily':
      return schedule.time ? `每天 ${schedule.time}` : '每天'
    case 'weekly': {
      const label = WEEKDAY_LABELS[schedule.weekday ?? 0] ?? '每周'
      return schedule.time ? `每${label} ${schedule.time}` : `每${label}`
    }
    default:
      return '未知调度'
  }
}
