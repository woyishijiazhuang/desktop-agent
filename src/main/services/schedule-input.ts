import { db } from '../database'
import { validateScheduleSubmission, type TaskSchedule } from '@shared/schedule'

/**
 * 新建/编辑定时任务的入参（渲染层表单与 Agent 工具共用）。
 *
 * 校验放在这里而不是各调用点，是因为「标题长度 / 工作区必须存在 / 一次性任务不能选过去」
 * 这几条一旦在界面和工具两侧写两份，迟早会漂移成「界面能存、工具存不进」或反之。
 */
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

/** 校验通过后的归一化结果（去空白、规则已校验）。 */
export interface NormalizedScheduleInput {
  title: string
  prompt: string
  workdir: string
  schedule: TaskSchedule
}

/** 校验入参并归一化标题/正文（去首尾空白、拒绝空内容）。 */
export function normalizeScheduleInput(input: ScheduledTaskInput): NormalizedScheduleInput {
  const title = input.title.trim()
  const prompt = input.prompt.trim()
  if (!title) throw new Error('请填写任务名称')
  if (title.length > 60) throw new Error('任务名称不能超过 60 个字符')
  if (!prompt) throw new Error('请填写要让 AI 执行的内容')
  const scheduleError = validateScheduleSubmission(input.schedule)
  if (scheduleError) throw new Error(scheduleError)
  // 工作区必须存在：否则会话会落到默认目录，任务读写的文件与用户预期不符
  const workdir = input.workdir.trim()
  if (workdir && !db.listWorkspaces().some((w) => w.workdir === workdir)) {
    throw new Error('所选工作区不存在，请重新选择')
  }
  return { title, prompt, workdir, schedule: input.schedule }
}
