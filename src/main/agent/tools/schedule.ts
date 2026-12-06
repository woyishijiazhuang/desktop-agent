import { Type } from '@earendil-works/pi-ai'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import { db } from '../../database'
import { computeNextRunAt } from '@shared/schedule'
import type { ScheduledTask } from '../../database/scheduled-tasks'
import { isScheduledTaskRunning, runScheduledTaskNow } from '../../infra/scheduler'
import { normalizeScheduleInput, type ScheduledTaskInput } from '../../services/schedule-input'
import {
  buildSchedule,
  formatTaskDetail,
  formatTaskLine,
  mergeTaskInput,
  type ScheduleArg
} from './schedule-format'
import { createLogger } from '../../utils/log'

const log = createLogger('tool:schedule')

/**
 * 定时任务的 Agent 工具：查询 / 新建 / 修改 / 删除 / 立即运行。
 *
 * 与设置页「定时任务」是**同一套**数据与校验（services/schedule-input.ts），
 * 只是把入口从表单换成对话：用户说「每天早上 9 点帮我看一眼部署状态」，Agent 直接建成任务，
 * 不必再教用户去哪个界面点几下。
 *
 * 两个刻意的设计：
 * - 时间参数用人能写的本地时间字符串（`2026-12-07 09:00`），**不给 unix 毫秒**：
 *   模型算时间戳错年份/时区是高频事故，症状还是「任务建好了但永远不跑」。
 * - 写操作（create/update/delete/run_now）是危险工具，默认弹确认卡；只有 schedule_list 免确认。
 *   用户批准计划/开启定时自动放行后可跳过确认（与 write_file 同级）。
 */

const scheduleArg = Type.Object({
  kind: Type.Union(
    [Type.Literal('once'), Type.Literal('interval'), Type.Literal('daily'), Type.Literal('weekly')],
    {
      description:
        '调度形态：once 仅一次 / interval 每 N 分钟 / daily 每天某时刻 / weekly 每周某天某时刻。'
    }
  ),
  at: Type.Optional(
    Type.String({
      description:
        'kind=once 必填：本地时区的执行时间，格式「2026-12-07 09:00」。不要传时间戳，不要用 UTC。'
    })
  ),
  everyMinutes: Type.Optional(
    Type.Number({ description: 'kind=interval 必填：间隔分钟数（1 ~ 10080，即最多 7 天）。' })
  ),
  time: Type.Optional(
    Type.String({ description: 'kind=daily / weekly 必填：当天的执行时刻，24 小时制「HH:mm」。' })
  ),
  weekday: Type.Optional(
    Type.Number({ description: 'kind=weekly 必填：星期几，1 = 周一 … 7 = 周日。' })
  )
})

/** 当前会话的工作目录作为默认工作区（用户没说「在哪个工作区」时用这个）。 */
function currentWorkdir(sessionId: string): string {
  if (!sessionId) return ''
  return db.getSession(sessionId)?.workdir ?? ''
}

/** 取任务，不存在时给出可执行的下一步（先 list 再操作）。 */
function requireTask(id: string): ScheduledTask {
  const task = db.getScheduledTask(id)
  if (!task) {
    throw new Error(`未找到定时任务「${id}」。请先调用 schedule_list 获取任务 id。`)
  }
  return task
}

const listParams = Type.Object({
  onlyEnabled: Type.Optional(
    Type.Boolean({ description: '只看启用中的任务（默认 false，返回全部）。' })
  )
})

const createParams = Type.Object({
  title: Type.String({
    description: '任务名称，简短可辨识（不超过 60 字），如「每日部署状态检查」。'
  }),
  prompt: Type.String({
    description:
      '到点后要让 AI 执行的指令。必须写成完整、自足的一句话——定时运行时会话是全新的，' +
      '它看不到当前对话，所以要写明做什么、在哪里做、输出什么。'
  }),
  schedule: scheduleArg,
  workdir: Type.Optional(
    Type.String({
      description:
        '所属工作区路径，必须是用户已添加的工作区；不传则用当前会话的工作目录。' +
        '任务的可写范围由它决定。'
    })
  ),
  reuseCurrentSession: Type.Optional(
    Type.Boolean({
      description:
        'true = 每次运行追加到当前这个对话（适合「接着聊」的同一话题）；' +
        '默认 false = 每次新建一个会话（推荐，避免污染当前对话）。'
    })
  ),
  autoApprove: Type.Optional(
    Type.Boolean({
      description:
        '无人值守时是否自动放行写文件/执行命令等危险工具，默认 true（破坏性命令仍需人工）。' +
        '仅当任务完全只读时设为 false。'
    })
  ),
  enabled: Type.Optional(Type.Boolean({ description: '是否立即启用，默认 true。' }))
})

const updateParams = Type.Object({
  id: Type.String({ description: '要修改的任务 id（来自 schedule_list）。' }),
  title: Type.Optional(Type.String({ description: '新的任务名称（不传则不变）。' })),
  prompt: Type.Optional(Type.String({ description: '新的执行指令（不传则不变）。' })),
  schedule: Type.Optional(scheduleArg),
  workdir: Type.Optional(Type.String({ description: '新的工作区路径（不传则不变）。' })),
  reuseCurrentSession: Type.Optional(
    Type.Boolean({
      description: 'true = 改为追加到当前对话；false = 改为每次新建会话；不传则不变。'
    })
  ),
  autoApprove: Type.Optional(Type.Boolean({ description: '是否自动放行危险工具（不传则不变）。' })),
  enabled: Type.Optional(Type.Boolean({ description: '启用 / 停用（不传则不变）。' }))
})

const idParams = Type.Object({
  id: Type.String({ description: '任务 id（来自 schedule_list）。' })
})

const listTool: AgentTool<typeof listParams, { count: number }> = {
  name: 'schedule_list',
  label: '查询定时任务',
  description:
    '列出本应用的全部定时任务（名称、规则、下次执行时间、启用状态、上次运行结果）。' +
    '用户问「有哪些定时任务 / 明天几点跑」时使用；调用 schedule_update / schedule_delete / schedule_run_now 前也先用它拿 id。',
  parameters: listParams,
  executionMode: 'parallel',
  async execute(_toolCallId, p) {
    const all = db
      .listScheduledTasks()
      .map((t) => ({ ...t, running: isScheduledTaskRunning(t.id) }))
    const list = p.onlyEnabled ? all.filter((t) => t.enabled) : all
    if (list.length === 0) {
      return {
        content: [
          {
            type: 'text',
            text:
              all.length === 0
                ? '当前没有定时任务。'
                : '当前没有启用中的定时任务（有停用的，可去掉 onlyEnabled 再查）。'
          }
        ],
        details: { count: 0 }
      }
    }
    const text = [
      `共 ${list.length} 个定时任务${p.onlyEnabled ? '（仅启用中）' : ''}，id 可用于后续操作：`,
      ...list.map(formatTaskLine)
    ].join('\n')
    log.debug('查询定时任务', { count: list.length })
    return { content: [{ type: 'text', text }], details: { count: list.length } }
  }
}

export function createScheduleTools(sessionId: string): {
  list: AgentTool<typeof listParams, { count: number }>
  create: AgentTool<typeof createParams, { id?: string }>
  update: AgentTool<typeof updateParams, { id?: string }>
  remove: AgentTool<typeof idParams, { id?: string }>
  runNow: AgentTool<typeof idParams, { id?: string }>
} {
  const workdir = currentWorkdir(sessionId)

  const create: AgentTool<typeof createParams, { id?: string }> = {
    name: 'schedule_create',
    label: '新建定时任务',
    description:
      '创建一个定时任务：到点后由应用在后台自动执行一段指令。' +
      '当用户说「每天早上 / 每周X / 每隔N分钟 / 在某个时间 帮我做某事」时使用，而不是让用户自己去设置页建。' +
      '注意：任务只在应用运行时才会触发，应用退出的时段不会补跑（错过超过 10 分钟会顺延到下一次），创建后应把这点转述给用户。' +
      'prompt 要写成自足的指令（定时运行是全新会话，看不到当前对话）。' +
      '这是写操作，会向用户弹确认卡。',
    parameters: createParams,
    executionMode: 'sequential',
    async execute(_toolCallId, p) {
      const input: ScheduledTaskInput = {
        title: p.title,
        prompt: p.prompt,
        workdir: (p.workdir ?? workdir).trim(),
        schedule: buildSchedule(p.schedule as ScheduleArg),
        enabled: p.enabled !== false,
        // 追加到当前对话时必须有会话 id；没有就退化为「每次新建会话」，不至于建出一个坏任务
        sessionId: p.reuseCurrentSession && sessionId ? sessionId : null,
        autoApprove: p.autoApprove !== false
      }
      const normalized = normalizeScheduleInput(input)
      const enabled = input.enabled !== false
      const task = db.createScheduledTask({
        ...normalized,
        enabled,
        sessionId: input.sessionId ?? null,
        autoApprove: input.autoApprove !== false,
        nextRunAt: enabled ? computeNextRunAt(normalized.schedule, Date.now()) : null
      })
      log.info('Agent 创建定时任务', { id: task.id, title: task.title, schedule: task.schedule })
      return {
        content: [
          {
            type: 'text',
            text:
              `已创建定时任务：\n${formatTaskDetail({ ...task, running: false })}\n` +
              '提示：任务只在应用运行时触发（退出期间错过超过 10 分钟的不会补跑，会顺延到下一次）。' +
              '用户可在「设置 → 定时任务」里查看或停用。'
          }
        ],
        details: { id: task.id }
      }
    }
  }

  const update: AgentTool<typeof updateParams, { id?: string }> = {
    name: 'schedule_update',
    label: '修改定时任务',
    description:
      '修改一个已存在的定时任务（只传要改的字段，其余保持不变）。' +
      '可以改名称、执行指令、调度规则、工作区、是否复用当前会话、是否自动放行危险工具、启用状态。' +
      '若任务是一次性任务且执行时间已过，必须同时给出新的 schedule，否则会报错（过期的一次性任务没有可排期的下一次）。' +
      '这是写操作，会向用户弹确认卡。',
    parameters: updateParams,
    executionMode: 'sequential',
    async execute(_toolCallId, p) {
      const existing = requireTask(p.id)
      const input = mergeTaskInput(
        existing,
        {
          title: p.title,
          prompt: p.prompt,
          workdir: p.workdir,
          schedule: p.schedule as ScheduleArg | undefined,
          enabled: p.enabled,
          reuseCurrentSession: p.reuseCurrentSession,
          autoApprove: p.autoApprove
        },
        sessionId
      )
      const normalized = normalizeScheduleInput(input)
      const enabled = input.enabled !== false
      const nextRunAt = enabled ? computeNextRunAt(normalized.schedule, Date.now()) : null
      if (enabled && nextRunAt === null) {
        throw new Error(
          '该任务是一次性任务且执行时间已过期，请同时用 schedule 参数给出新的执行时间（kind=once + at）。'
        )
      }
      const task = db.updateScheduledTask(p.id, {
        ...normalized,
        enabled,
        sessionId: input.sessionId ?? null,
        autoApprove: input.autoApprove !== false,
        nextRunAt
      })
      log.info('Agent 修改定时任务', { id: task.id, title: task.title, enabled })
      return {
        content: [
          {
            type: 'text',
            text: `已更新定时任务：\n${formatTaskDetail({ ...task, running: isScheduledTaskRunning(task.id) })}`
          }
        ],
        details: { id: task.id }
      }
    }
  }

  const remove: AgentTool<typeof idParams, { id?: string }> = {
    name: 'schedule_delete',
    label: '删除定时任务',
    description:
      '删除一个定时任务（不可撤销；任务产生过的会话仍保留在侧边栏，历史记录不会丢）。' +
      '仅当用户明确要求删除时调用；只是想暂停请用 schedule_update 的 enabled=false。' +
      '这是写操作，会向用户弹确认卡。',
    parameters: idParams,
    executionMode: 'sequential',
    async execute(_toolCallId, p) {
      const existing = requireTask(p.id)
      db.deleteScheduledTask(p.id)
      log.info('Agent 删除定时任务', { id: p.id, title: existing.title })
      return {
        content: [
          {
            type: 'text',
            text: `已删除定时任务「${existing.title}」（${p.id}）。它产生过的会话仍在侧边栏，可按需自行清理。`
          }
        ],
        details: { id: p.id }
      }
    }
  }

  const runNow: AgentTool<typeof idParams, { id?: string }> = {
    name: 'schedule_run_now',
    label: '立即运行定时任务',
    description:
      '立刻执行一次定时任务（不影响既定排期，下一次仍按原规则触发）。' +
      '用于用户想当场看效果、或补做今天漏掉的那一次。执行是异步的：工具立刻返回，结果在跑完后由桌面通知告知。' +
      '这是写操作（会立刻消耗模型额度），会向用户弹确认卡。',
    parameters: idParams,
    executionMode: 'sequential',
    async execute(_toolCallId, p) {
      const existing = requireTask(p.id)
      if (isScheduledTaskRunning(p.id)) {
        return {
          content: [
            { type: 'text', text: `任务「${existing.title}」正在运行中，本次不再重复触发。` }
          ],
          details: { id: p.id }
        }
      }
      void runScheduledTaskNow(p.id).catch((err) =>
        log.error('Agent 触发定时任务失败', { id: p.id, error: String(err) })
      )
      log.info('Agent 立即运行定时任务', { id: p.id, title: existing.title })
      return {
        content: [
          {
            type: 'text',
            text:
              `已触发「${existing.title}」立即运行（不影响既定排期）。\n` +
              '执行是后台异步的：完成后会发桌面通知；稍后可用 schedule_list 查看上次运行结果。'
          }
        ],
        details: { id: p.id }
      }
    }
  }

  return { list: listTool, create, update, remove, runNow }
}
