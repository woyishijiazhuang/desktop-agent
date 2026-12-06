import { IpcService } from 'electron-ipc-service'
import { db } from '../database'
import type { ScheduledTask } from '../database/scheduled-tasks'
import { computeNextRunAt } from '@shared/schedule'
import { isScheduledTaskRunning, runScheduledTaskNow } from '../infra/scheduler'
import { normalizeScheduleInput, type ScheduledTaskInput } from './schedule-input'
import { createLogger } from '../utils/log'

const log = createLogger('schedule')

// 入参类型与校验逻辑抽到 schedule-input.ts：Agent 工具（agent/tools/schedule.ts）与
// 渲染层表单必须走同一套规则，两处各写一份迟早会漂移（界面能存、工具存不进）。
export type { ScheduledTaskInput }

/** 列表项：在任务本体上追加「本进程内是否正在运行」。 */
export type ScheduledTaskView = ScheduledTask & { running: boolean }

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
    const normalized = normalizeScheduleInput(input)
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
    const normalized = normalizeScheduleInput(input)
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
