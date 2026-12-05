<script setup lang="ts">
/**
 * 定时任务设置页：让 AI 按「一次 / 间隔 / 每天 / 每周」自动跑一段指令。
 *
 * 交互取舍：
 * - 调度规则用四种形态而非 cron 表达式（表单更直观，边界在 shared/schedule 单测里覆盖）；
 * - 只有「新建/编辑」时才允许改工作区——任务的可写边界由工作区决定，中途改会让历史结果串味；
 * - 运行中不可删除/编辑（正在跑的任务被改掉会让人分不清产出属于哪版配置）。
 *
 * 校验分层：
 * - 字段级 rules 只负责「在对应控件下面说人话」（错误位置精确、输入即反馈）；
 * - 提交前再用 shared 的 validateScheduleSubmission 复核一次，它是前后端唯一权威，
 *   rules 漏了什么也会在本地被挡住，绝不把用户的错误交给 IPC 抛回来。
 */
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import {
  NAlert,
  NButton,
  NCard,
  NDatePicker,
  NForm,
  NFormItem,
  NInput,
  NInputNumber,
  NModal,
  NPopconfirm,
  NRadio,
  NRadioGroup,
  NSelect,
  NSpace,
  NSwitch,
  NTag,
  NTimePicker,
  NTooltip,
  useMessage
} from 'naive-ui'
import type { FormInst, FormRules } from 'naive-ui'
import { mainClient } from '@renderer/utils/main-client'
import {
  describeSchedule,
  formatDateTime,
  MAX_INTERVAL_MINUTES,
  MIN_INTERVAL_MINUTES,
  parseClockTime,
  validateScheduleSubmission,
  type ScheduleKind
} from '@shared/schedule'
import type { ScheduledTaskView, ScheduledTaskInput } from '@main/services/schedule-service'
import type { Workspace } from '@main/database'

const message = useMessage()

const tasks = ref<ScheduledTaskView[]>([])
const workspaces = ref<Workspace[]>([])
const loading = ref(false)
/** 定时器：运行中的任务需要刷新状态（主进程只读，前端轮询即可）。 */
let pollTimer: ReturnType<typeof setInterval> | null = null

const KIND_OPTIONS: { label: string; value: ScheduleKind }[] = [
  { label: '仅一次', value: 'once' },
  { label: '按间隔', value: 'interval' },
  { label: '每天', value: 'daily' },
  { label: '每周', value: 'weekly' }
]

const WEEKDAY_OPTIONS = [
  { label: '周一', value: 1 },
  { label: '周二', value: 2 },
  { label: '周三', value: 3 },
  { label: '周四', value: 4 },
  { label: '周五', value: 5 },
  { label: '周六', value: 6 },
  { label: '周日', value: 7 }
]

const workspaceOptions = computed(() =>
  workspaces.value.map((w) => ({ label: `${w.name}（${w.workdir}）`, value: w.workdir }))
)

// ==================== 列表 ====================

async function loadTasks(): Promise<void> {
  tasks.value = await mainClient.schedule.list()
}

async function refresh(): Promise<void> {
  loading.value = true
  try {
    await Promise.all([
      loadTasks(),
      mainClient.workspace.list().then((list) => (workspaces.value = list))
    ])
  } catch (err) {
    message.error(err instanceof Error ? err.message : String(err))
  } finally {
    loading.value = false
  }
}

/** 状态标签（运行中/成功/失败/已停用）。 */
function statusOf(task: ScheduledTaskView): {
  text: string
  type: 'default' | 'success' | 'error' | 'warning' | 'info'
} {
  if (task.running || task.lastStatus === 'running') return { text: '运行中', type: 'info' }
  if (!task.enabled) return { text: '已停用', type: 'default' }
  if (task.lastStatus === 'error') return { text: '上次失败', type: 'error' }
  if (task.lastStatus === 'aborted') return { text: '上次中止', type: 'warning' }
  if (task.lastStatus === 'success') return { text: '上次成功', type: 'success' }
  return { text: '待运行', type: 'default' }
}

function workspaceName(workdir: string): string {
  return workspaces.value.find((w) => w.workdir === workdir)?.name ?? workdir ?? '默认工作区'
}

async function onToggle(task: ScheduledTaskView, enabled: boolean): Promise<void> {
  try {
    const updated = await mainClient.schedule.setEnabled(task.id, enabled)
    Object.assign(task, updated)
  } catch (err) {
    message.error(err instanceof Error ? err.message : String(err))
  }
}

async function onRunNow(task: ScheduledTaskView): Promise<void> {
  try {
    message.info('已开始运行，完成后会收到系统通知')
    await loadTasks()
    await mainClient.schedule.runNow(task.id)
    await loadTasks()
    message.success(`「${task.title}」运行结束，结果已生成到新会话`)
  } catch (err) {
    message.error(err instanceof Error ? err.message : String(err))
  }
}

async function onRemove(task: ScheduledTaskView): Promise<void> {
  try {
    await mainClient.schedule.remove(task.id)
    await loadTasks()
    message.success('已删除')
  } catch (err) {
    message.error(err instanceof Error ? err.message : String(err))
  }
}

// ==================== 新建 / 编辑 ====================

const formShow = ref(false)
const editingId = ref<string | null>(null)
const submitting = ref(false)
const formRef = ref<FormInst | null>(null)

const form = ref<ScheduledTaskInput>({
  title: '',
  prompt: '',
  workdir: '',
  schedule: { kind: 'daily', time: '09:00' },
  enabled: true,
  autoApprove: true
})

/** 时间戳 → `HH:mm`。 */
function toClock(ts: number): string {
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

/** `HH:mm` → 今天该时刻的时间戳（NTimePicker 只用来选时分）。 */
function fromClock(hour: number, minute: number): number {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), hour, minute).getTime()
}

// ---- 控件 ↔ 调度规则的桥接 ----
// form.schedule 是唯一数据源：不再有「控件值 → buildSchedule() 拼装」这一步，
// 也就没有「用户清空了输入，拼装时静默补个默认值」这类看不见的错。

/** NDatePicker 只认 number | null；undefined 表示「未选」。 */
const onceAtModel = computed<number | null>({
  get: () => form.value.schedule.at ?? null,
  set: (v) => {
    form.value.schedule.at = v ?? undefined
  }
})

/** NInputNumber 清空时给 null，规则里落成 undefined（不让 0 被当成合法间隔）。 */
const everyMinutesModel = computed<number | null>({
  get: () => form.value.schedule.everyMinutes ?? null,
  set: (v) => {
    form.value.schedule.everyMinutes = v ?? undefined
  }
})

/** NTimePicker 的值是「今天某时刻的时间戳」，规则里存 `HH:mm`；未设置就留空。 */
const clockAtModel = computed<number | null>({
  get: () => {
    const clock = parseClockTime(form.value.schedule.time)
    return clock ? fromClock(clock.hour, clock.minute) : null
  },
  set: (ts) => {
    form.value.schedule.time = ts === null ? undefined : toClock(ts)
  }
})

/**
 * 字段级规则：只为了让报错出现在**出错的控件下面**。
 * 空值一律先放行给 `required` 报，避免同一条错误出现两句不同措辞。
 */
const rules: FormRules = {
  title: [
    { required: true, message: '请填写任务名称', trigger: ['input', 'blur'] },
    { max: 60, message: '任务名称不能超过 60 个字符', trigger: ['input', 'blur'] }
  ],
  prompt: [{ required: true, message: '请描述到点要让 AI 做什么', trigger: ['input', 'blur'] }],
  workdir: [{ required: true, message: '请选择工作区', trigger: ['change', 'blur'] }],
  'schedule.at': [
    { required: true, message: '请选择执行时间', trigger: ['change'] },
    {
      validator: (_rule, value: number | undefined) =>
        typeof value !== 'number' || value > Date.now(),
      message: '执行时间必须晚于当前时间',
      trigger: ['change']
    }
  ],
  'schedule.everyMinutes': [
    { required: true, message: '请填写间隔分钟数', trigger: ['input', 'blur'] },
    {
      validator: (_rule, value: number | undefined) =>
        typeof value !== 'number' ||
        (Number.isInteger(value) && value >= MIN_INTERVAL_MINUTES && value <= MAX_INTERVAL_MINUTES),
      message: `间隔需在 ${MIN_INTERVAL_MINUTES} 分钟到 ${MAX_INTERVAL_MINUTES / 60 / 24} 天之间`,
      trigger: ['input', 'blur']
    }
  ],
  'schedule.time': [
    { required: true, message: '请选择时刻', trigger: ['change'] },
    {
      validator: (_rule, value: string | undefined) => !value || parseClockTime(value) !== null,
      message: '时刻需在 00:00 - 23:59 之间',
      trigger: ['change']
    }
  ],
  'schedule.weekday': [{ required: true, message: '请选择星期几', trigger: ['change'] }]
}

/** 切分支时补上该形态的合理初值，并清掉上一分支残留的错误提示。 */
watch(
  () => form.value.schedule.kind,
  (kind) => {
    const schedule = form.value.schedule
    if (kind === 'interval' && schedule.everyMinutes === undefined) schedule.everyMinutes = 60
    if ((kind === 'daily' || kind === 'weekly') && !schedule.time) schedule.time = '09:00'
    if (kind === 'weekly' && schedule.weekday === undefined) schedule.weekday = 1
    void nextTick(() => formRef.value?.restoreValidation())
  }
)

function resetForm(): void {
  const defaultWorkdir = workspaces.value[0]?.workdir ?? ''
  form.value = {
    title: '',
    prompt: '',
    workdir: defaultWorkdir,
    schedule: { kind: 'daily', time: '09:00' },
    enabled: true,
    autoApprove: true
  }
  editingId.value = null
}

/** 打开弹窗后清掉上一次的校验残留（关闭时不清，重开才清，避免抖动）。 */
function restoreValidationSoon(): void {
  void nextTick(() => formRef.value?.restoreValidation())
}

function openCreate(): void {
  resetForm()
  formShow.value = true
  restoreValidationSoon()
}

function openEdit(task: ScheduledTaskView): void {
  editingId.value = task.id
  form.value = {
    title: task.title,
    prompt: task.prompt,
    workdir: task.workdir,
    schedule: { ...task.schedule },
    enabled: task.enabled,
    autoApprove: task.autoApprove
  }
  formShow.value = true
  restoreValidationSoon()
}

/**
 * 规则预览：合法才说「将于 … 运行」，不合法就直接显示问题所在。
 * （以前这里恒显示一个描述，用户看到「将于 每天 09:00 运行」却其实没选时刻。）
 */
const preview = computed(() => {
  const error = validateScheduleSubmission(form.value.schedule, Date.now())
  return error ? { error } : { text: describeSchedule(form.value.schedule) }
})

/** 校验失败时把第一个出错项滚进视野：弹窗放不下时用户才知道该改哪。 */
function revealFirstError(): void {
  const feedback = document.querySelector('.n-form-item-feedback--error')
  feedback?.closest('.n-form-item')?.scrollIntoView({ block: 'center', behavior: 'smooth' })
}

async function onSubmit(): Promise<void> {
  if (submitting.value) return
  try {
    await formRef.value?.validate()
  } catch {
    revealFirstError()
    return
  }
  // rules 只是 UI 层提示；shared 的纯函数是前后端唯一权威，这里再兜一次，
  // 保证任何时候都不会把「本该本地拦住」的输入送到 IPC 再被抛回来。
  const error = validateScheduleSubmission(form.value.schedule, Date.now())
  if (error) {
    message.error(error)
    return
  }
  const payload: ScheduledTaskInput = { ...form.value }
  submitting.value = true
  const wasEditing = editingId.value !== null
  try {
    if (editingId.value) await mainClient.schedule.update(editingId.value, payload)
    else await mainClient.schedule.create(payload)
    formShow.value = false
    await loadTasks()
    message.success(wasEditing ? '已保存' : '已创建')
  } catch (err) {
    message.error(err instanceof Error ? err.message : String(err))
  } finally {
    submitting.value = false
  }
}

onMounted(async () => {
  await refresh()
  // 运行中状态只在本进程有效，2s 轮询足以反映「立即运行」的进度且开销可忽略
  pollTimer = setInterval(() => {
    if (tasks.value.some((t) => t.running || t.lastStatus === 'running')) void loadTasks()
  }, 2000)
})

onUnmounted(() => {
  if (pollTimer) clearInterval(pollTimer)
})
</script>

<template>
  <div class="schedule-view">
    <NCard size="small" class="settings-card">
      <template #header>
        <div class="card-head">
          <span>定时任务</span>
          <NButton size="small" type="primary" @click="openCreate">新建任务</NButton>
        </div>
      </template>
      <p class="settings-card__desc">
        到点自动让 AI 执行一段指令，完成后发系统通知。任务在本机运行（应用需保持运行），
        每次运行会新建一个以「【定时】」开头的会话；无人值守时危险工具默认直接放行， 但
        <code>rm -rf</code> 这类破坏性命令仍会等你确认（无人时超时即拒绝）。
      </p>

      <div v-if="tasks.length === 0" class="list-empty">
        还没有定时任务。典型的用法：「每天早上 9 点汇总昨天的 Git 提交并写成日报」。
      </div>

      <div v-for="task in tasks" :key="task.id" class="task-row">
        <div class="task-row__main">
          <div class="task-row__title">
            <span class="task-row__name">{{ task.title }}</span>
            <NTag size="small" :type="statusOf(task).type" :bordered="false">
              {{ statusOf(task).text }}
            </NTag>
          </div>
          <div class="task-row__meta">
            <span>{{ describeSchedule(task.schedule) }}</span>
            <span class="dot">·</span>
            <span>{{ workspaceName(task.workdir) }}</span>
            <span class="dot">·</span>
            <span v-if="task.enabled && task.nextRunAt">
              下次 {{ formatDateTime(task.nextRunAt) }}
            </span>
            <span v-else-if="!task.enabled">已停用</span>
            <span v-else>无后续执行</span>
            <span class="dot">·</span>
            <span>已运行 {{ task.runCount }} 次</span>
          </div>
          <div v-if="task.lastError" class="task-row__error">
            <NTooltip trigger="hover">
              <template #trigger>
                <span class="task-row__error-text">{{ task.lastError }}</span>
              </template>
              {{ task.lastError }}
            </NTooltip>
          </div>
        </div>
        <NSpace :size="6" align="center">
          <NButton size="tiny" quaternary :disabled="task.running" @click="onRunNow(task)">
            立即运行
          </NButton>
          <NButton size="tiny" quaternary :disabled="task.running" @click="openEdit(task)">
            编辑
          </NButton>
          <NSwitch
            size="small"
            :value="task.enabled"
            :disabled="task.running"
            @update:value="(v: boolean) => onToggle(task, v)"
          />
          <NPopconfirm @positive-click="onRemove(task)">
            <template #trigger>
              <NButton size="tiny" quaternary type="error" :disabled="task.running">删除</NButton>
            </template>
            删除后不可恢复，确认删除「{{ task.title }}」？
          </NPopconfirm>
        </NSpace>
      </div>
    </NCard>

    <NModal
      v-model:show="formShow"
      preset="card"
      :title="editingId ? '编辑定时任务' : '新建定时任务'"
      style="width: 560px"
      :mask-closable="false"
    >
      <NForm ref="formRef" :model="form" :rules="rules" label-placement="top" size="small">
        <NAlert v-if="workspaces.length === 0" type="warning" :bordered="false" class="form-alert">
          还没有工作区。定时任务必须绑定一个工作区（它决定任务能读写哪些文件），请先到左侧「工作区」页新建。
        </NAlert>
        <NFormItem label="任务名称" path="title">
          <NInput
            v-model:value="form.title"
            placeholder="如：每日提交日报"
            maxlength="60"
            show-count
          />
        </NFormItem>
        <NFormItem label="执行内容（发给 AI 的指令）" path="prompt">
          <NInput
            v-model:value="form.prompt"
            type="textarea"
            placeholder="如：汇总工作区昨天的 git 提交，写成 markdown 日报保存到 reports/ 下"
            :autosize="{ minRows: 4, maxRows: 10 }"
          />
        </NFormItem>
        <NFormItem label="工作区（决定可读写的文件范围）" path="workdir">
          <NSelect
            v-model:value="form.workdir"
            :options="workspaceOptions"
            placeholder="选择工作区"
            :disabled="!!editingId"
          />
        </NFormItem>
        <NFormItem label="执行规则">
          <NRadioGroup v-model:value="form.schedule.kind">
            <NRadio v-for="opt in KIND_OPTIONS" :key="opt.value" :value="opt.value">
              {{ opt.label }}
            </NRadio>
          </NRadioGroup>
        </NFormItem>

        <NFormItem v-if="form.schedule.kind === 'once'" label="执行时间" path="schedule.at">
          <NDatePicker v-model:value="onceAtModel" type="datetime" style="width: 100%" />
        </NFormItem>
        <NFormItem
          v-else-if="form.schedule.kind === 'interval'"
          label="间隔（分钟）"
          path="schedule.everyMinutes"
        >
          <NInputNumber
            v-model:value="everyMinutesModel"
            :min="MIN_INTERVAL_MINUTES"
            :max="MAX_INTERVAL_MINUTES"
            style="width: 200px"
          />
        </NFormItem>
        <template v-else>
          <NFormItem v-if="form.schedule.kind === 'weekly'" label="星期" path="schedule.weekday">
            <NSelect
              v-model:value="form.schedule.weekday"
              :options="WEEKDAY_OPTIONS"
              style="width: 160px"
            />
          </NFormItem>
          <NFormItem
            :label="form.schedule.kind === 'weekly' ? '时刻' : '每天的时刻'"
            path="schedule.time"
          >
            <NTimePicker v-model:value="clockAtModel" format="HH:mm" style="width: 160px" />
          </NFormItem>
        </template>

        <NAlert :type="preview.error ? 'warning' : 'info'" :bordered="false" class="preview">
          <template v-if="preview.error">{{ preview.error }}</template>
          <template v-else
            >将于 <b>{{ preview.text }}</b> 运行</template
          >
        </NAlert>

        <NFormItem label="无人值守时自动放行危险工具">
          <NSpace align="center">
            <NSwitch v-model:value="form.autoApprove" />
            <span class="hint">
              关闭后，需要确认的工具（写工作区外文件 / bash）会停下来等你点确认
            </span>
          </NSpace>
        </NFormItem>
      </NForm>

      <template #footer>
        <NSpace justify="end">
          <NButton size="small" @click="formShow = false">取消</NButton>
          <NButton size="small" type="primary" :loading="submitting" @click="onSubmit">
            {{ editingId ? '保存' : '创建' }}
          </NButton>
        </NSpace>
      </template>
    </NModal>
  </div>
</template>

<style scoped>
.settings-card {
  margin-bottom: 16px;
}
.card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.settings-card__desc {
  margin: 0 0 12px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-3);
}
.settings-card__desc code {
  font-family: 'SF Mono', 'Fira Code', ui-monospace, monospace;
  font-size: 12px;
}
.list-empty {
  padding: 6px 0 10px;
  font-size: 13px;
  color: var(--text-3);
}
.task-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 0;
  border-top: 1px solid var(--border-1, rgba(0, 0, 0, 0.06));
}
.task-row:first-of-type {
  border-top: none;
}
.task-row__main {
  min-width: 0;
}
.task-row__title {
  display: flex;
  align-items: center;
  gap: 8px;
}
.task-row__name {
  font-size: 13px;
  font-weight: 500;
  color: var(--text-1);
}
.task-row__meta {
  margin-top: 4px;
  font-size: 12px;
  color: var(--text-3);
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.task-row__meta .dot {
  opacity: 0.6;
}
.task-row__error {
  margin-top: 4px;
  max-width: 460px;
}
.task-row__error-text {
  font-size: 12px;
  color: var(--color-error, #d03050);
  display: inline-block;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.preview {
  margin-bottom: 12px;
}
.form-alert {
  margin-bottom: 14px;
}
.hint {
  font-size: 12px;
  color: var(--text-3);
}
</style>
