import { IpcService } from 'electron-ipc-service'
import { db } from '../database'
import type { ScheduledTask } from '../database/scheduled-tasks'
import { computeNextRunAt, validateSchedule, type TaskSchedule } from '@shared/schedule'
import { isScheduledTaskRunning, runScheduledTaskNow } from '../infra/scheduler'
import { createLogger } from '../utils/log'

const log = createLogger('schedule')

/** 新建/编辑定时任务的入参（渲染层表单直传）。 */
export interface ScheduledTaskInput {
  title: string
  prompt: string
  /** 所属工作区；空串 = 默认工作区。 */
  workdir: string
  schedule: TaskSchedule
  enabled?: boolean
  /** 复用会话（null = 每次新建会话）。 */
  sessionId?: string | null
  /** 无人值守是否自动放行危险工具（默认 true；破坏性命令仍需人工）。 */
  autoApprove?: boolean
}

/** 列表项：在任务本体上追加「本进程内是否正在运行」。 */
export type ScheduledTaskView = ScheduledTask & { running: boolean }

/** 校验入参并归一化标题/正文（去首尾空白、拒绝空内容）。 */
function normalizeInput(input: ScheduledTaskInput): {
  title: string
  prompt: string
  workdir: string
  schedule: TaskSchedule
} {
  const title = input.title.trim()
  const prompt = input.prompt.trim()
  if (!title) throw new Error('请填写任务名称')
  if (title.length > 60) throw new Error('任务名称不能超过 60 个字符')
  if (!prompt) throw new Error('请填写要让 AI 执行的内容')
  const scheduleError = validateSchedule(input.schedule)
  if (scheduleError) throw new Error(scheduleError)
  if (input.schedule.kind === 'once') {
    const at = input.schedule.at ?? 0
    if (at <= Date.now()) throw new Error('执行时间必须晚于当前时间')
  }
  // 工作区必须存在：否则会话会落到默认目录，任务读写的文件与用户预期不符
  const workdir = input.workdir.trim()
  if (workdir && !db.listWorkspaces().some((w) => w.workdir === workdir)) {
    throw new Error('所选工作区不存在，请重新选择')
  }
  return { title, prompt, workdir, schedule: input.schedule }
}

/**
 * 定时任务服务（IPC namespace: schedule）。
 * 只做校验 + 落库 + 触发，真正的调度循环在 infra/scheduler（应用启动时挂载）。
 */
export class ScheduleService extends IpcService {
  static override readonly namespace = 'schedule'

  list(): ScheduledTaskView[] {
    return db.listScheduledTasks().map((t) => ({ ...t, running: isScheduledTaskRunning(t.id) }))
  }

  create(input: ScheduledTaskInput): ScheduledTaskView {
    const normalized = normalizeInput(input)
    const task = db.createScheduledTask({
      ...normalized,
      enabled: input.enabled !== false,
      sessionId: input.sessionId ?? null,
      autoApprove: input.autoApprove !== false,
      nextRunAt: input.enabled === false ? null : computeNextRunAt(normalized.schedule, Date.now())
    })
    log.info('创建定时任务', { id: task.id, title: task.title, schedule: task.schedule })
    return { ...task, running: false }
  }

  update(id: string, input: ScheduledTaskInput): ScheduledTaskView {
    const normalized = normalizeInput(input)
    const enabled = input.enabled !== false
    const task = db.updateScheduledTask(id, {
      ...normalized,
      enabled,
      sessionId: input.sessionId ?? null,
      autoApprove: input.autoApprove !== false,
      // 规则或启用状态变化后重算下一次执行时间；停用时清空，避免列表显示无意义的未来时间
      nextRunAt: enabled ? computeNextRunAt(normalized.schedule, Date.now()) : null
    })
    log.info('更新定时任务', { id, title: task.title, enabled })
    return { ...task, running: isScheduledTaskRunning(id) }
  }

  /** 启用/停用：启用时按规则重算下一次执行时间（停用则清空）。 */
  setEnabled(id: string, enabled: boolean): ScheduledTaskView {
    const task = db.getScheduledTask(id)
    if (!task) throw new Error('定时任务不存在')
    const nextRunAt = enabled ? computeNextRunAt(task.schedule, Date.now()) : null
    if (enabled && nextRunAt === null) {
      throw new Error('该任务的一次性执行时间已过期，请修改执行时间后再启用')
    }
    const updated = db.updateScheduledTask(id, { enabled, nextRunAt })
    log.info('切换定时任务启用状态', { id, enabled })
    return { ...updated, running: isScheduledTaskRunning(id) }
  }

  remove(id: string): void {
    db.deleteScheduledTask(id)
    log.info('删除定时任务', { id })
  }

  /** 立即运行一次（不影响既定调度节奏）。 */
  async runNow(id: string): Promise<ScheduledTaskView> {
    const task = await runScheduledTaskNow(id)
    if (!task) throw new Error('定时任务不存在')
    return { ...task, running: isScheduledTaskRunning(id) }
  }
}
