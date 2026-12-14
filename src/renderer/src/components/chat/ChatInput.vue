<script setup lang="ts">
import { h, ref, computed, watch, onMounted, onUnmounted, type VNodeChild } from 'vue'
import {
  NInput,
  NButton,
  NSelect,
  NIcon,
  NTag,
  NDropdown,
  useMessage,
  type SelectOption,
  type DropdownOption
} from 'naive-ui'
import {
  SendOutline,
  StopCircleOutline,
  AttachOutline,
  DocumentTextOutline,
  CloseOutline,
  ExtensionPuzzleOutline,
  MicOutline,
  MicOffOutline,
  ListOutline,
  AlbumsOutline,
  BulbOutline,
  GitBranchOutline,
  LockClosedOutline,
  ShieldCheckmarkOutline,
  FlashOutline,
  SparklesOutline,
  ChevronDownOutline
} from '@vicons/ionicons5'
import {
  useChatStore,
  type ComposerAttachment,
  type ComposerSkill
} from '@renderer/store/useChatStore'
import { useModelConfigsStore } from '@renderer/store/useModelConfigsStore'
import { useSettingsStore, THINKING_LEVEL_OPTIONS } from '@renderer/store/useSettingsStore'
import { useAttachments } from '@renderer/composables/useAttachments'
import { useTextareaAutoSize } from '@renderer/composables/useTextareaAutoSize'
import { useVoiceChat, type VoicePhase } from '@renderer/composables/useVoiceChat'
import { useCopy } from '@renderer/composables/useCopy'
import { useWindowStore } from '@renderer/store/useWindowStore'
import { mainClient } from '@renderer/utils/main-client'
import type { ThinkingLevel, InstalledSkill } from '@main/agent/types'
import type { GitInfo } from '@main/services/git-service'
import { formatModelKey, isThinkingLevel, parseModelKey } from '@shared/app-config'
import {
  DEFAULT_SESSION_PERMISSION_MODE,
  SESSION_PERMISSION_OPTIONS,
  isSessionPermissionMode,
  sessionPermissionHint,
  sessionPermissionLabel,
  type SessionPermissionMode
} from '@shared/permission-mode'

const props = defineProps<{ isBusy: boolean }>()
const emit = defineEmits<{
  send: [
    text: string,
    attachments?: ComposerAttachment[],
    skills?: string[],
    permissionMode?: SessionPermissionMode
  ]
  abort: []
  steer: [text: string]
  interruptSend: [text: string]
}>()

const chatStore = useChatStore()
const modelConfigs = useModelConfigsStore()
const settings = useSettingsStore()
const windowStore = useWindowStore()
const message = useMessage()
const { copy } = useCopy()
const fileInputRef = ref<HTMLInputElement | null>(null)
/**
 * 输入框容器（`.composer`）：既是最外层，也是「量高度」的观察对象。
 * 高度由自己算，不用 naive 的 autosize——它的实现会在 ResizeObserver 回调里同步写宽度，
 * 宽度动画（侧栏收起/预览面板拖宽）期间会触发 RO 循环告警，详见 composable 里的说明。
 */
const composerEl = ref<HTMLElement | null>(null)

// ===== 权限档位（会话级：只影响「是否确认」，不改变沙箱可写边界） =====

const permissionMode = ref<SessionPermissionMode>(DEFAULT_SESSION_PERMISSION_MODE)

const permissionOptions = computed<DropdownOption[]>(() =>
  SESSION_PERMISSION_OPTIONS.map((o) => ({ key: o.value, label: o.label }))
)
const permissionLabel = computed(() => sessionPermissionLabel(permissionMode.value))
const permissionHint = computed(
  () => `${permissionLabel.value}：${sessionPermissionHint(permissionMode.value)}`
)
const permissionIcon = computed(() => {
  if (permissionMode.value === 'readonly') return LockClosedOutline
  if (permissionMode.value === 'review') return SparklesOutline
  if (permissionMode.value === 'auto') return FlashOutline
  return ShieldCheckmarkOutline
})

/** 下拉项：档位名 + 一句后果说明（只说「选它会发生什么」，不堆术语）。
 *  用行内样式而不是 scoped class：NDropdown 的内容被 teleport 到 body 外，
 *  scoped 属性不会跟过去，样式会整块失效。 */
function renderPermissionLabel(option: DropdownOption): VNodeChild {
  const value = option.key as SessionPermissionMode
  const checked = value === permissionMode.value
  return h(
    'div',
    {
      style:
        'display:flex;align-items:center;justify-content:space-between;gap:12px;min-width:250px;padding:2px 0'
    },
    [
      h('div', { style: 'display:flex;flex-direction:column;gap:2px' }, [
        h('span', { style: 'font-size:13px;line-height:1.4' }, sessionPermissionLabel(value)),
        h(
          'span',
          {
            style:
              'font-size:11px;line-height:1.45;color:var(--text-3);white-space:normal;max-width:268px'
          },
          sessionPermissionHint(value)
        )
      ]),
      checked
        ? h(
            'span',
            {
              style:
                'flex-shrink:0;font-size:12px;color:var(--primary);line-height:1;font-weight:500'
            },
            '✓'
          )
        : null
    ]
  )
}

async function syncPermissionMode(sessionId: string | null): Promise<void> {
  if (!sessionId) {
    permissionMode.value = DEFAULT_SESSION_PERMISSION_MODE
    return
  }
  try {
    permissionMode.value = await mainClient.agent.getPermissionMode(sessionId)
  } catch {
    permissionMode.value = DEFAULT_SESSION_PERMISSION_MODE
  }
}

function onPermissionSelect(key: string | number): void {
  const mode = key as SessionPermissionMode
  if (!isSessionPermissionMode(mode)) return
  permissionMode.value = mode
  const sessionId = chatStore.currentSessionId
  // 临时态：还没有 sessionId，档位随首次发送由 store 一并写入新会话
  if (!sessionId) return
  void mainClient.agent.setPermissionMode(sessionId, mode).catch((err) => {
    message.error(err instanceof Error ? err.message : String(err))
    void syncPermissionMode(sessionId)
  })
}

// 切换会话时回读该会话的档位。临时态首次发送时，store 会在创建会话后先把档位写入
// 主进程、再切 currentSessionId，所以这里直接回读不会出现「读回默认值把刚选的档位盖掉」。
watch(
  () => chatStore.currentSessionId,
  (id) => {
    void syncPermissionMode(id)
  },
  { immediate: true }
)

// ===== Git 分支（当前工作区） =====

const gitInfo = ref<GitInfo | null>(null)

const gitName = computed(() => {
  const g = gitInfo.value
  if (!g?.repo) return ''
  return g.branch ?? (g.detached ? 'HEAD' : '')
})

const gitTitle = computed(() => {
  const g = gitInfo.value
  if (!g?.repo || !g.branch) return ''
  const branch = g.detached ? `HEAD（${g.branch}）` : g.branch
  return `当前分支 ${branch}${g.dirty ? ' · 有未提交改动' : ''} · 点击复制分支名`
})

async function refreshGit(): Promise<void> {
  const workdir = windowStore.state.workdir
  if (!workdir) {
    gitInfo.value = null
    return
  }
  try {
    gitInfo.value = await mainClient.git.info(workdir)
  } catch {
    gitInfo.value = null
  }
}

function onCopyBranch(): void {
  const name = gitInfo.value?.branch
  if (name) void copy(name, '分支名')
}

function onWindowFocus(): void {
  void refreshGit()
}

/** 输入文本：绑定当前会话草稿，切换会话各自独立（不跨会话串内容）。 */
const text = computed({
  get: () => chatStore.composerText,
  set: (v: string) => (chatStore.composerText = v)
})

/** 输入框高度：2 行起、最多 12 行，超出后框内滚动（自己算，不用 naive 的 autosize）。 */
const { sync: syncInputHeight } = useTextareaAutoSize(composerEl, { minRows: 2, maxRows: 12 })
// 程序改动（发送后清空、插入引用、语音写入）不触发 input 事件，补算一次高度
watch(text, () => syncInputHeight(), { flush: 'post' })

/** 待发送附件：绑定当前会话草稿。 */
const attachments = computed<ComposerAttachment[]>({
  get: () => chatStore.composerAttachments,
  set: (v: ComposerAttachment[]) => (chatStore.composerAttachments = v)
})

// 语音对话（点击一次持续对话：VAD 断句 + ASR 转写 + TTS 朗读，可打断）
const voice = useVoiceChat()

/** 语音状态展示文案（麦克风按钮旁的实时状态提示）。 */
const VOICE_PHASE_LABELS: Record<VoicePhase, string> = {
  off: '',
  listening: '聆听中…',
  recording: '正在听…',
  transcribing: '转写中…',
  waiting: '思考中…',
  speaking: '朗读中，可打断'
}

/** 忙碌且未开启语音会话时禁用麦克风按钮（会话进行中保持可点，用于关闭）。 */
const voiceDisabled = computed(() => props.isBusy && voice.phase.value === 'off')

/** 模型选择器当前值（ModelKey JSON 字符串）。 */
const modelValue = computed(() =>
  chatStore.currentModelKey ? formatModelKey(chatStore.currentModelKey) : null
)

/** 全部已配置模型作为选项（按服务商分组；value = ModelKey JSON 字符串，multimodal 供下拉标签渲染）。 */
const modelOptions = computed(() => {
  const groups = new Map<string, SelectOption[]>()
  // 先按服务商顺序建组，保证下拉顺序稳定（与设置页服务商顺序一致）
  for (const p of modelConfigs.providers) groups.set(p.id, [])
  const orphans: SelectOption[] = []
  for (const c of modelConfigs.configs) {
    const option = {
      label: c.displayName,
      value: formatModelKey({ provider: c.id, id: c.modelId }),
      multimodal: c.multimodal
    } satisfies SelectOption
    const bucket = c.providerId ? groups.get(c.providerId) : undefined
    if (bucket) bucket.push(option)
    else orphans.push(option)
  }
  const result: SelectOption[] = []
  for (const p of modelConfigs.providers) {
    const children = groups.get(p.id) ?? []
    if (children.length > 0) {
      result.push({ type: 'group', key: p.id, label: p.name, children })
    }
  }
  if (orphans.length > 0) {
    result.push({ type: 'group', key: '__other__', label: '其他模型', children: orphans })
  }
  return result
})

/** 下拉选项渲染：模型名 + 多模态标签（切换时可直观判断该模型是否支持图片）。 */
function renderModelLabel(option: SelectOption): VNodeChild {
  // 分组标题不做模型标签修饰
  if (option.type === 'group') return option.label as string
  return h('span', { class: 'model-option' }, [
    h('span', { class: 'model-option__name' }, option.label as string),
    option.multimodal
      ? h(NTag, { size: 'tiny', round: true, type: 'info' }, { default: () => '多模态' })
      : null
  ])
}

function onModelChange(val: string | null): void {
  if (!val) return
  const key = parseModelKey(val)
  if (key) void chatStore.selectModel(key)
}

// ---- 思考模式：强度列表（含「关闭」） ----

/** 当前会话思考级别（'off' = 关闭思考）。 */
const thinkingLevel = computed<ThinkingLevel>(() => chatStore.currentThinkingLevel)
/** 强度下拉选项（useSettingsStore 导出，含「关闭」）。 */
const thinkingLevelOptions = THINKING_LEVEL_OPTIONS

/** 下拉选项（NDropdown 以 key 标识，@select 回传 key）。 */
const thinkingOptions = computed<DropdownOption[]>(() =>
  thinkingLevelOptions.map((o) => ({ key: o.value, label: o.label }))
)

const thinkingLabel = computed(
  () => thinkingLevelOptions.find((o) => o.value === thinkingLevel.value)?.label ?? ''
)

/** 下拉项：档位名 + 已选对勾（行内样式：NDropdown 内容 teleport 到 body，scoped 不生效）。 */
function renderThinkingLabel(option: DropdownOption): VNodeChild {
  const checked = option.key === thinkingLevel.value
  return h(
    'div',
    {
      style:
        'display:flex;align-items:center;justify-content:space-between;gap:16px;min-width:124px'
    },
    [
      h('span', { style: 'font-size:13px;line-height:1.4' }, option.label as string),
      checked
        ? h(
            'span',
            { style: 'flex-shrink:0;font-size:12px;color:var(--primary);line-height:1' },
            '✓'
          )
        : null
    ]
  )
}

/** 选中模型不支持推理时禁用思考控制（未选模型不限制）。 */
const thinkingDisabled = computed(() => {
  const c = modelConfigs.findConfig(chatStore.currentModelKey)
  return c ? c.reasoning === false : false
})

/** 思考控件提示：关闭态说「点击开启」，非默认档位说清当前生效的是哪一档。 */
const thinkingTitle = computed(() => {
  if (thinkingDisabled.value) return '当前模型不支持推理，思考强度不可调'
  if (thinkingLevel.value === 'off') return '思考强度：关闭 · 点击开启'
  return `思考强度：${thinkingLabel.value} · 点击切换`
})

/** 当前选中的模型配置（判断能力用）。 */
const currentModel = computed(() => modelConfigs.findConfig(chatStore.currentModelKey))

/** 当前模型不支持多模态时禁用图片输入（未选模型不限制）。 */
const imageDisabled = computed(() => {
  const c = currentModel.value
  return c ? !c.multimodal : false
})

/** 附件管理（拖拽 / 粘贴 / 选择收集，图片受模型多模态能力约束）。 */
const { dragOver, onDrop, onPaste, onFileInputChange, removeAttachment } = useAttachments({
  attachments,
  imageDisabled: () => imageDisabled.value,
  message
})

/**
 * 拖拽离开：指针在输入框内部移动（从内边距移进 textarea）也会触发根节点的
 * dragleave，直接熄灭高亮会让拖拽框持续闪烁。只有真正离开根节点才熄灭。
 */
function onDragLeave(event: DragEvent): void {
  const root = event.currentTarget as HTMLElement | null
  const to = event.relatedTarget as Node | null
  if (!root || !to || !root.contains(to)) dragOver.value = false
}

// ---- 技能选择（单次生效：发送后清空） ----
/** 已安装技能列表（打开下拉时刷新）。 */
const installedSkills = ref<InstalledSkill[]>([])
/** 本次待发送选中的技能（id + 展示名），绑定当前会话草稿，切换会话各自独立。 */
const selectedSkills = computed<ComposerSkill[]>({
  get: () => chatStore.composerSkills,
  set: (v: ComposerSkill[]) => (chatStore.composerSkills = v)
})

/** 已启用技能列表（停用技能不在聊天框展示，与「停用 = 彻底不可用」语义一致）。 */
const enabledSkills = computed(() => installedSkills.value.filter((s) => s.enabled))

/** 下拉选项：技能名 + 版本（NDropdown 以 key 为标识，@select 返回 key）。 */
const skillOptions = computed<DropdownOption[]>(() =>
  enabledSkills.value.map((s) => ({
    label: s.name || s.id,
    key: s.id,
    value: s.id
  }))
)

/** 选中技能对应展示名（渲染 chips 用）。 */
function skillName(id: string): string {
  return enabledSkills.value.find((s) => s.id === id)?.name || id
}

/** 下拉选项渲染：技能名 + 已选对勾（点击已选项可取消）。 */
function renderSkillLabel(option: DropdownOption): VNodeChild {
  const checked = selectedSkills.value.some((s) => s.id === option.key)
  return h('div', { class: 'skill-option' }, [
    h('span', { class: 'skill-option__name' }, option.label as string),
    checked ? h('span', { class: 'skill-option__check' }, '✓') : null
  ])
}

/** 下拉选择/取消：重复选中则移除（toggle），否则加入。 */
function onSkillSelect(key: string | number): void {
  const id = String(key)
  const idx = selectedSkills.value.findIndex((s) => s.id === id)
  if (idx >= 0) selectedSkills.value.splice(idx, 1)
  else selectedSkills.value.push({ id, name: skillName(id) })
}

/** 移除已选技能 chip。 */
function removeSkill(id: string): void {
  selectedSkills.value = selectedSkills.value.filter((s) => s.id !== id)
}

/** 刷新已安装技能列表（Agent 可能在对话中安装/卸载技能，列表需跟上）。 */
async function reloadSkills(): Promise<void> {
  try {
    installedSkills.value = await mainClient.agent.listInstalledSkills()
  } catch {
    // 刷新失败保留旧列表，不打断用户操作
  }
}

/** 技能按钮点击：先刷新列表（新安装的技能立即可见），无可选技能时给出引导提示。 */
async function onSkillButtonClick(): Promise<void> {
  if (props.isBusy || !settings.skillsEnabled) return
  await reloadSkills()
  if (skillOptions.value.length === 0) {
    message.info('暂无可用技能。可到「设置 → 技能」页搜索安装，或直接让 Agent 用 find_skill 搜索')
  }
}

/** 下拉每次展开时也刷新一次，保证菜单内是最近列表。 */
function onSkillMenuShow(show: boolean): void {
  if (show) void reloadSkills()
}

/** 技能总开关关闭时清空已选技能（控制同时禁用，避免残留选择被发送）。 */
watch(
  () => settings.skillsEnabled,
  (v) => {
    if (!v) selectedSkills.value = []
  }
)

/** 某个技能被停用（或列表刷新后不再启用）时，将其从已选中剔除。 */
watch(enabledSkills, (skills) => {
  const ids = new Set(skills.map((s) => s.id))
  selectedSkills.value = selectedSkills.value.filter((s) => ids.has(s.id))
})

onMounted(() => {
  void mainClient.agent.listInstalledSkills().then((list) => {
    installedSkills.value = list
  })
  void refreshGit()
  // 切回窗口时刷新分支/脏标记：用户可能在编辑器里切了分支、提交了改动
  window.addEventListener('focus', onWindowFocus)
})

onUnmounted(() => {
  window.removeEventListener('focus', onWindowFocus)
})

// 工作区切换（多窗口一般不会变，但拖窗口到别的工作区语义上应重读）
watch(
  () => windowStore.state.workdir,
  () => void refreshGit()
)

// 一轮结束再刷一次：Agent 可能新建/修改了文件，脏标记要跟上（分支名变化同理）
watch(
  () => props.isBusy,
  (busy, was) => {
    if (was && !busy) void refreshGit()
  }
)

/** 思考强度选择（NDropdown 回传 key，需再窄化成 ThinkingLevel）。 */
function onThinkingSelect(key: string | number): void {
  const val = String(key)
  if (!isThinkingLevel(val)) return
  void chatStore.selectThinkingLevel(val)
}

/**
 * 对话展示方式快捷切换（简约 ⇄ 详细）。
 * 与设置页「对话展示」是同一项设置：工具条上就地切换，改完立刻生效，不用离开对话。
 */
const compactDisplay = computed(() => settings.chatDisplayMode === 'compact')
async function toggleDisplayMode(): Promise<void> {
  const next = compactDisplay.value ? 'detailed' : 'compact'
  await settings.saveChatDisplayMode(next)
  message.success(
    next === 'compact'
      ? '已切换为简约展示：过程折叠成一行工作摘要，展开仍可看每一步'
      : '已切换为详细展示：每一步工具调用都是一张可展开的卡片'
  )
}

// 未选模型时按钮仍可点，点击触发 store 提示（文本保留在输入框，不吞消息）
const canSend = computed(
  () =>
    !props.isBusy &&
    (text.value.trim().length > 0 ||
      attachments.value.length > 0 ||
      selectedSkills.value.length > 0)
)

/** 输入字符计数（仅非空时显示，避免视觉噪音）。 */
const charCount = computed(() => {
  const n = text.value.length
  return n > 0 ? n : null
})

// 回收（编辑）失败消息：store 把文本塞进 prefillText，此处消费回填输入框
watch(
  () => chatStore.prefillText,
  (val) => {
    if (val) {
      text.value = val
      chatStore.prefillText = ''
    }
  }
)

function submit(): void {
  if (props.isBusy) return
  const value = text.value.trim()
  if (value.length === 0 && attachments.value.length === 0 && selectedSkills.value.length === 0)
    return
  // 技能总开关关闭时技能选择控件已禁用；此处兜底忽略残留选中，避免把技能块发给 Agent
  const skillIds = settings.skillsEnabled ? selectedSkills.value.map((s) => s.id) : []
  // 未选择模型：不消费输入（文本与附件/技能保留），由 store 提示「请先选择模型」
  if (!chatStore.currentModelKey) {
    void chatStore.send(value, attachments.value, skillIds)
    return
  }
  // 当前模型不支持多模态：禁止发送图片（附件保留，提示切换模型或移除图片）
  if (imageDisabled.value && attachments.value.some((a) => a.kind === 'image')) {
    message.warning('当前模型不支持图片，请切换支持多模态的模型或移除图片')
    return
  }
  emit('send', value, attachments.value, skillIds, permissionMode.value)
  text.value = ''
  attachments.value = []
  // 技能单次生效：发送后清空选择
  selectedSkills.value = []
}

function onStop(): void {
  emit('abort')
}

/** 运行中 Enter：把消息插队排队（当前轮结束后由 agent 注入并继续）。 */
function submitSteer(): void {
  const value = text.value.trim()
  if (!value) return
  emit('steer', value)
  text.value = ''
}

/** 运行中 Cmd/Ctrl+Enter：立即中止当前生成并发送新消息。 */
function submitInterrupt(): void {
  const value = text.value.trim()
  if (!value) return
  emit('interruptSend', value)
  text.value = ''
}

function onKeydown(e: KeyboardEvent): void {
  // 输入法组词中（如中文选词回车/取消）的按键不参与快捷键处理，
  // 否则选词回车会误触发发送、取消组词 Esc 会误中止生成
  if (e.isComposing || e.keyCode === 229) return
  // Esc：运行中则中止
  if (e.key === 'Escape' && props.isBusy) {
    e.preventDefault()
    onStop()
    return
  }
  // Enter 发送，Shift+Enter 换行；Cmd/Ctrl+Enter 也可发送
  if (e.key === 'Enter' && (!e.shiftKey || e.metaKey || e.ctrlKey)) {
    e.preventDefault()
    if (props.isBusy) {
      // 运行中：Cmd/Ctrl+Enter 立即中止并发送，普通 Enter 插队引导
      if (e.metaKey || e.ctrlKey) submitInterrupt()
      else submitSteer()
      return
    }
    submit()
  }
}
</script>

<template>
  <div
    ref="composerEl"
    class="composer"
    :class="{ 'composer--busy': isBusy, 'composer--dragover': dragOver }"
    @dragover.prevent="dragOver = true"
    @dragleave="onDragLeave"
    @drop="onDrop"
  >
    <!-- 待发送附件预览：图片缩略图 / 文本文件 chip，可单独移除 -->
    <div v-if="attachments.length > 0" class="composer__attachments">
      <div v-for="att in attachments" :key="att.id" class="composer__attachment">
        <img
          v-if="att.kind === 'image' && att.dataUrl"
          :src="att.dataUrl"
          class="composer__attachment-img"
          alt=""
        />
        <NIcon v-else class="composer__attachment-icon"><DocumentTextOutline /></NIcon>
        <span class="composer__attachment-name" :title="att.name">{{ att.name }}</span>
        <button
          class="composer__attachment-remove"
          type="button"
          title="移除附件"
          @click="removeAttachment(att.id)"
        >
          <NIcon :size="12"><CloseOutline /></NIcon>
        </button>
      </div>
    </div>

    <!-- 待发送技能预览：已选技能 chip，可单独移除 -->
    <div v-if="selectedSkills.length > 0" class="composer__skills">
      <NTag
        v-for="s in selectedSkills"
        :key="s.id"
        size="small"
        round
        :bordered="false"
        type="primary"
        class="composer__skill"
      >
        <template #icon>
          <NIcon :size="12"><ExtensionPuzzleOutline /></NIcon>
        </template>
        <span class="composer__skill-name">{{ s.name }}</span>
        <button
          class="composer__skill-remove"
          type="button"
          title="移除技能"
          @click="removeSkill(s.id)"
        >
          <NIcon :size="11"><CloseOutline /></NIcon>
        </button>
      </NTag>
    </div>

    <NInput
      v-model:value="text"
      class="composer__input"
      type="textarea"
      :rows="2"
      :bordered="false"
      :resizable="false"
      :placeholder="
        isBusy
          ? '生成中… Enter 插队，⌘/Ctrl+Enter 立即发送，Esc 中止'
          : '输入消息…（Enter 发送，可拖拽/粘贴图片或文件）'
      "
      @keydown="onKeydown"
      @paste="onPaste"
    />

    <!-- 底部工具条：三段——
         ① 怎么发（附件 / 技能 / 语音）② 谁来答（模型 · 思考，合成一颗引擎胶囊）③ 发出去（视图 / 发送） -->
    <div class="composer__bar">
      <div class="composer__tools">
        <input
          ref="fileInputRef"
          type="file"
          multiple
          hidden
          accept="image/*,.txt,.md,.json,.js,.ts,.py,.html,.css,.xml,.csv,.log,.yml,.yaml,.ini,.toml,.docx,.pdf,.xlsx,.pptx"
          @change="onFileInputChange"
        />
        <!-- 添加附件：图标用回形针而不是图片——它同时接受文档，图片图标会让人以为只能传图 -->
        <NButton
          quaternary
          circle
          size="small"
          class="composer__tool"
          :title="
            imageDisabled
              ? '当前模型不支持图片：文档 / 文本仍可添加，图片请切换到多模态模型'
              : '添加文件或图片（可多选，也可拖拽/粘贴）'
          "
          :disabled="isBusy"
          @click="fileInputRef?.click()"
        >
          <template #icon>
            <NIcon :size="17"><AttachOutline /></NIcon>
          </template>
        </NButton>

        <!-- Git 分支：只读展示当前工作区分支，点击复制分支名；非仓库/无分支时整块不渲染 -->
        <button
          v-if="gitInfo?.repo && gitName"
          type="button"
          class="composer__git"
          :title="gitTitle"
          @click="onCopyBranch"
        >
          <NIcon :size="15"><GitBranchOutline /></NIcon>
          <span class="composer__git-name">{{ gitName }}</span>
          <span v-if="gitInfo?.dirty" class="composer__git-dirty" aria-hidden="true" />
        </button>

        <!-- 权限档位：只读 / 每次确认 / AI 辅助审核 / 免确认。改的是「要不要确认」，
             不改沙箱可写边界（越界写仍要提权）；AI 审核也不写白名单，只放行当次 -->
        <NDropdown
          :options="permissionOptions"
          :render-label="renderPermissionLabel"
          :theme-overrides="{ optionHeightMedium: '56px' }"
          trigger="click"
          placement="top-start"
          @select="onPermissionSelect"
        >
          <button
            type="button"
            class="composer__permission"
            :class="{
              'composer__permission--readonly': permissionMode === 'readonly',
              'composer__permission--auto': permissionMode === 'auto'
            }"
            :title="permissionHint"
          >
            <NIcon :size="14"><component :is="permissionIcon" /></NIcon>
            <span class="composer__permission-label">{{ permissionLabel }}</span>
            <NIcon :size="12" class="composer__permission-caret"><ChevronDownOutline /></NIcon>
          </button>
        </NDropdown>
        <!-- 技能选择：点按钮展开已启用技能，多选 chips；点击已选项可取消。
             技能总开关关闭（settings.skillsEnabled）时禁用，与 Agent 工具注入保持一致。
             无可选技能时不展开空下拉，点击给出引导提示 -->
        <NDropdown
          :options="skillOptions"
          :render-label="renderSkillLabel"
          trigger="click"
          :disabled="isBusy || !settings.skillsEnabled || skillOptions.length === 0"
          placement="top-start"
          @select="onSkillSelect"
          @update:show="onSkillMenuShow"
        >
          <NButton
            quaternary
            circle
            size="small"
            class="composer__tool"
            :class="{ 'composer__tool--on': selectedSkills.length > 0 }"
            title="选择技能（点击已选项可取消）"
            :disabled="isBusy || !settings.skillsEnabled"
            @click="onSkillButtonClick"
          >
            <template #icon>
              <NIcon :size="17"><ExtensionPuzzleOutline /></NIcon>
            </template>
          </NButton>
        </NDropdown>
        <!-- 语音对话开关：点击一次开启持续对话（VAD 断句 + 自动朗读，可打断） -->
        <NButton
          quaternary
          circle
          size="small"
          class="composer__tool composer__voice"
          :class="{ 'composer__voice--active': voice.phase.value !== 'off' }"
          :title="
            voice.phase.value !== 'off'
              ? '关闭语音对话'
              : voiceDisabled
                ? '生成中不可开启语音'
                : '开启语音对话（说话即发，回复自动朗读）'
          "
          :disabled="voiceDisabled"
          @click="voice.toggle"
        >
          <template #icon>
            <NIcon :size="17">
              <MicOutline v-if="voice.phase.value === 'off'" />
              <MicOffOutline v-else />
            </NIcon>
          </template>
        </NButton>
        <span
          v-if="voice.phase.value !== 'off'"
          class="composer__voice-status"
          :class="`composer__voice-status--${voice.phase.value}`"
        >
          {{ VOICE_PHASE_LABELS[voice.phase.value] }}
        </span>
      </div>

      <!-- 引擎：谁来回答 + 用多深的思考。
           刻意做成「无边框、无底色」的 12px 灰字，视觉权重与 git 分支同档：
           输入框的主角是文字、附件和发送键，模型名只在需要看时才被看见。
           思考默认收起成一颗暗灯泡（关闭态），只有改了强度才把档位文字露出来。 -->
      <div class="composer__engine" :class="{ 'composer__control--locked': isBusy }">
        <NSelect
          :value="modelValue"
          :options="modelOptions"
          :render-label="renderModelLabel"
          size="small"
          :bordered="false"
          :consistent-menu-width="false"
          placeholder="选择模型"
          class="composer__model"
          @update:value="onModelChange"
        />
        <span class="composer__engine-sep" aria-hidden="true" />
        <NDropdown
          :options="thinkingOptions"
          :render-label="renderThinkingLabel"
          :disabled="thinkingDisabled"
          trigger="click"
          placement="top-end"
          @select="onThinkingSelect"
        >
          <button
            type="button"
            class="composer__thinking"
            :class="{ 'composer__thinking--active': thinkingLevel !== 'off' && !thinkingDisabled }"
            :title="thinkingTitle"
            :disabled="thinkingDisabled"
          >
            <NIcon :size="13"><BulbOutline /></NIcon>
            <span
              v-if="thinkingLevel !== 'off' && !thinkingDisabled"
              class="composer__thinking-label"
            >
              {{ thinkingLabel }}
            </span>
          </button>
        </NDropdown>
      </div>

      <div class="composer__actions">
        <span v-if="charCount !== null" class="composer__count">{{ charCount }}</span>
        <!-- 展示方式快捷切换：简约（过程折叠成一行工作摘要）/ 详细（每步一张卡）。
             属于「阅读视图」而非输入内容，放在发送侧、与输入控件分开 -->
        <NButton
          quaternary
          circle
          size="small"
          class="composer__display-mode"
          :title="
            compactDisplay
              ? '当前：简约展示（过程折叠成工作摘要）· 点击切换为详细'
              : '当前：详细展示（每步一张工具卡）· 点击切换为简约'
          "
          @click="toggleDisplayMode"
        >
          <template #icon>
            <NIcon :size="17">
              <ListOutline v-if="compactDisplay" />
              <AlbumsOutline v-else />
            </NIcon>
          </template>
        </NButton>
        <NButton
          v-if="!isBusy"
          class="composer__send"
          type="primary"
          circle
          :disabled="!canSend"
          title="发送（Enter）"
          @click="submit"
        >
          <template #icon>
            <NIcon><SendOutline /></NIcon>
          </template>
        </NButton>
        <!-- 运行中：插队发送（Enter）+ 中止（Esc）两个按钮并列 -->
        <template v-else>
          <NButton
            class="composer__send"
            type="primary"
            circle
            :disabled="!text.trim()"
            title="插队发送（Enter）：当前轮结束后注入并继续"
            @click="submitSteer"
          >
            <template #icon>
              <NIcon><SendOutline /></NIcon>
            </template>
          </NButton>
          <NButton
            class="composer__send"
            type="error"
            circle
            title="中止生成（Esc）"
            @click="onStop"
          >
            <template #icon>
              <NIcon><StopCircleOutline /></NIcon>
            </template>
          </NButton>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.composer {
  border: 1px solid var(--border);
  border-radius: var(--radius-xl);
  /* 和主流对话产品一致：白底/画布同色 + 中性描边，不铺灰底 */
  background: var(--bg);
  box-shadow: var(--shadow-sm);
  padding: 8px 10px 6px;
  transition:
    border-color var(--dur) var(--ease-standard),
    box-shadow var(--dur) var(--ease-standard);
}
/* 悬停/聚焦只加深中性边框，不出现主题色描边或彩色光环 */
.composer:hover:not(:focus-within) {
  border-color: color-mix(in srgb, var(--text-3) 34%, var(--border));
}
.composer:focus-within {
  border-color: color-mix(in srgb, var(--text-3) 52%, var(--border));
}
.composer--busy {
  border-color: var(--border);
}
.composer--dragover {
  border-color: var(--primary);
  box-shadow: 0 0 0 2px var(--primary-soft);
  background: var(--primary-soft);
}
/* 附件预览条（内容：紧贴输入框上方） */
.composer__attachments {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 4px 4px 2px;
}
/* 技能 chips 条（修饰：贴工具条，与技能按钮呼应） */
.composer__skills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 2px 4px 4px;
}
.composer__skill {
  --n-color: color-mix(in srgb, var(--primary) 12%, transparent) !important;
  padding-right: 2px;
}
.composer__skill-name {
  margin-right: 2px;
}
.composer__skill-remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 16px;
  height: 16px;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
  flex-shrink: 0;
  padding: 0;
}
.composer__skill-remove:hover {
  background: var(--error-soft);
  color: var(--error);
}
/* 技能下拉选项：名称 + 已选对勾 */
.skill-option {
  display: inline-flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  min-width: 160px;
}
.skill-option__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.skill-option__check {
  color: var(--primary);
  flex-shrink: 0;
}
.composer__attachment {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: 200px;
  padding: 4px 6px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-soft);
}
.composer__attachment-img {
  width: 30px;
  height: 30px;
  object-fit: cover;
  border-radius: 4px;
  flex-shrink: 0;
}
.composer__attachment-icon {
  color: var(--text-3);
  font-size: 20px;
  flex-shrink: 0;
}
.composer__attachment-name {
  font-size: 12px;
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}
.composer__attachment-remove {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
  flex-shrink: 0;
  padding: 0;
}
.composer__attachment-remove:hover {
  background: var(--error-soft);
  color: var(--error);
}
/* 工具按钮（附件 / 技能 / 语音）：同尺寸、同灰色，hover 才上主色 */
.composer__tool {
  --n-size: 28px;
  color: var(--text-3);
}
.composer__tool:hover:not(:disabled) {
  color: var(--primary);
}
/* 已选技能时按钮保留主色 + 淡底，提示「这条消息带了技能」 */
.composer__tool--on {
  color: var(--primary);
  background: color-mix(in srgb, var(--primary) 10%, transparent) !important;
}
/* Git 分支胶囊：这是「信息」不是「动作」，所以无边框、悬停才提亮；
   点击复制分支名，脏标记用一个小圆点而不是文字，避免工具条变成状态栏 */
.composer__git {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  max-width: 172px;
  padding: 0 5px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-3);
  font-size: 12px;
  cursor: pointer;
}
.composer__git:hover {
  color: var(--text-1);
  background: color-mix(in srgb, var(--text-3) 8%, transparent);
}
.composer__git-name {
  max-width: 132px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.composer__git-dirty {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--warning);
  flex-shrink: 0;
}
/* 权限档位：默认态「不是一个盒子」——只有一枚暗色的盾牌 + 12px 灰字，
   和 git 分支、模型名同一档；边框保留 1px 但透明，hover 时才现形（不产生位移）。
   偏离默认才有颜色：免确认转警示色（用户需要知道自己关掉了确认），
   只读用虚线边表示「能力被收窄」。安全状态的默认值就该安静，异常才喊话。 */
.composer__permission {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 24px;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 999px;
  background: transparent;
  color: var(--text-3);
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
  transition:
    border-color 0.15s ease,
    color 0.15s ease,
    background 0.15s ease;
}
.composer__permission:hover {
  border-color: color-mix(in srgb, var(--primary) 35%, transparent);
  color: var(--text-2);
}
.composer__permission--auto {
  color: var(--warning);
  border-color: color-mix(in srgb, var(--warning) 45%, transparent);
  background: color-mix(in srgb, var(--warning) 10%, transparent);
}
.composer__permission--auto:hover {
  color: var(--warning);
  border-color: color-mix(in srgb, var(--warning) 65%, transparent);
}
.composer__permission--readonly {
  color: var(--text-3);
  border-color: color-mix(in srgb, var(--text-3) 40%, transparent);
  border-style: dashed;
}
.composer__permission-caret {
  opacity: 0.55;
  margin-left: -1px;
}
/* 窄主区：收起权限/分支的文字只留图标，工具条不被挤成两行（title 里仍有完整说明）。
   按「聊天主区实际宽度」判断而不是窗口宽度——拖宽预览面板同样会让这里变窄，
   旧的 @media 只看窗口宽度，面板一拖宽就会出现「窗口够宽、输入框却被挤爆」的情况。 */
@container chat-main (max-width: 520px) {
  .composer__permission-label,
  .composer__git-name {
    display: none;
  }
  .composer__permission {
    padding: 0 6px;
  }
}
/* 语音对话开关：开启态主色填充 + 呼吸光环 */
.composer__voice:hover:not(.composer__voice--active) {
  color: var(--primary);
}
.composer__voice--active {
  color: var(--primary);
  background: color-mix(in srgb, var(--primary) 12%, transparent) !important;
  animation: composer-voice-pulse 1.6s ease-in-out infinite;
}
@keyframes composer-voice-pulse {
  0%,
  100% {
    box-shadow: 0 0 0 0 color-mix(in srgb, var(--primary) 25%, transparent);
  }
  50% {
    box-shadow: 0 0 0 4px color-mix(in srgb, var(--primary) 8%, transparent);
  }
}
/* 语音状态提示：聆听/录音呼吸点 + 阶段文案 */
.composer__voice-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding-left: 4px;
  font-size: 12px;
  color: var(--text-2);
  user-select: none;
  white-space: nowrap;
}
.composer__voice-status::before {
  content: '';
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--primary);
}
.composer__voice-status--listening::before,
.composer__voice-status--recording::before,
.composer__voice-status--speaking::before {
  animation: composer-voice-dot 1.2s ease-in-out infinite;
}
@keyframes composer-voice-dot {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.35;
  }
}
.composer__voice-status--recording {
  color: var(--primary);
}
.composer__voice-status--speaking {
  color: var(--primary);
}
.composer__input {
  /* 让 NInput 无边框后铺满，行高舒适 */
  font-size: 14px;
}
/* Naive 占位符是独立元素，需与文本区同步设置内边距/行高，
   否则输入光标会相对占位符错位（光标压到首个字符上）。
   水平内边距由 .n-input-wrapper 统一提供，这里只调垂直方向。
   行高 1.6 同时是高度自算的输入：useTextareaAutoSize 按 line-height + padding 换算行数。 */
.composer__input :deep(.n-input__textarea-el),
.composer__input :deep(.n-input__placeholder) {
  padding: 8px 0;
  line-height: 1.6;
}
/* 工具条三段：左「怎么发」/ 中「谁来答」/ 右「发出去」。
   三段之间用留白隔开，不再把六个控件等距排成一条 */
.composer__bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 2px 0 0;
}
.composer__tools {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
/* 引擎（模型 + 思考）：视觉上刻意「不存在」——
   无边框、无底色、12px 灰字，与 git 分支同档权重；只有指针进入这一组时
   才浮出一层极淡底色，把「这组能点」告诉手，而不是用盒子把视线从文字区拉走 */
.composer__engine {
  display: inline-flex;
  align-items: center;
  gap: 2px;
  flex: 0 1 auto;
  min-width: 0;
  /* 与发送按钮同处「发送区」：这颗胶囊决定这条消息怎么发出去 */
  margin-left: auto;
  padding: 0 2px;
  border-radius: 8px;
  background: transparent;
  transition: background 0.15s ease;
}
.composer__engine:hover {
  background: color-mix(in srgb, var(--text-3) 6%, transparent);
}
.composer__engine-sep {
  width: 1px;
  height: 11px;
  flex-shrink: 0;
  margin: 0 2px;
  background: color-mix(in srgb, var(--text-3) 20%, transparent);
}
/* 思考强度：默认态只有一颗暗灯泡（表示「可开」），开了才显示档位并转主色 */
.composer__thinking {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  height: 24px;
  padding: 0 4px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-3);
  font-size: 12px;
  line-height: 1;
  cursor: pointer;
  opacity: 0.7;
  transition:
    color 0.15s ease,
    background 0.15s ease,
    opacity 0.15s ease;
}
.composer__thinking:hover:not(:disabled) {
  color: var(--text-2);
  opacity: 1;
}
.composer__thinking:disabled {
  cursor: not-allowed;
  opacity: 0.35;
}
.composer__thinking--active {
  color: var(--primary);
  opacity: 1;
  background: color-mix(in srgb, var(--primary) 10%, transparent);
}
.composer__thinking--active:hover:not(:disabled) {
  color: var(--primary);
}
.composer__thinking-label {
  padding-right: 1px;
}
.composer__model {
  /* 宽度跟着模型名走：名字太长就省略，绝不留一段空白把下拉箭头推到远处
     （固定的 150px 会在短名字时变成「字 + 一大段空 + 箭头」，反而是最强的视觉噪音） */
  flex: 0 1 auto;
  width: auto;
  /* 再挤也留出一截，宁可省略也不能整块消失——不然输入框里会剩一根孤零零的竖线 */
  min-width: 64px;
  max-width: 150px;
}
/* 选中值里的「多模态」标签只在展开的下拉菜单里出现：
   输入框里的模型名是「背景信息」，不需要一颗彩色标签反复喊话；
   能不能传图，由附件按钮的禁用态在真要传图时提示。 */
.composer__model :deep(.model-option .n-tag) {
  display: none;
}
/* 预览面板拖宽后聊天区变窄（容器查询按聊天主区宽度，不看窗口）：
   收紧间距、下拉收窄，避免底部工具条溢出到面板下 */
@container chat-main (max-width: 520px) {
  .composer__bar {
    gap: 4px;
  }
  .composer__tools {
    gap: 0;
  }
  .composer__engine {
    padding: 0 1px;
  }
  .composer__model {
    /* 优先保证模型名可读：其余控件已压到最小，这里只收窄省略点 */
    max-width: 118px;
  }
}
/* 极窄主区（<420px，多出现在窗口很窄 + 侧栏未折叠时）：再让一档，
   否则引擎组里各控件的最小宽度之和会把工具条顶出输入框。
   只隐藏可从输入框本身看出的字数，不隐藏任何可操作控件。 */
@container chat-main (max-width: 420px) {
  .composer__count {
    display: none;
  }
  .composer__actions {
    gap: 2px;
    margin-left: 0;
  }
  .composer__model {
    max-width: 96px;
  }
  .composer__voice-status {
    max-width: 88px;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
}
/* 忙碌时仅阻断点击，不改外观（不加禁用态样式） */
.composer__control--locked {
  pointer-events: none;
}
/* 统一内层控件聚焦表现（与容器一致：无外发光光环）：
   - 文字输入框：聚焦不做背景变色（亮/暗保持一致），无光晕
   - 模型下拉：聚焦/展开为紫色淡染背景，无光晕
   注意：输入框变量内联在 .n-input 根元素（即 .composer__input 自身），须直接作用于该元素；
   select 变量内联在子元素 .n-base-selection 上，用 :deep 后代选择器。均需 !important 压过内联。 */
.composer__input {
  /* 聚焦背景 = 输入框自身背景（任何主题都不变色），无外发光 */
  --n-color-focus: var(--n-color) !important;
  --n-box-shadow-focus: none !important;
}
.composer__model :deep(.n-base-selection-label) {
  /* naive 的 label 自带不透明底色，在无底色的引擎组里会显出一块白斑 */
  background-color: transparent !important;
}
.composer__model :deep(.n-base-selection) {
  /* 引擎组本身没有底色：hover 不再叠一块矩形，只在展开（focus）时淡淡染色 */
  --n-color-focus: color-mix(in srgb, var(--primary) 9%, var(--bg-soft)) !important;
  --n-color-active: transparent !important;
  --n-box-shadow-focus: none !important;
  /* select 选中值文字：默认更淡（--text-3，接近占位符），hover/聚焦时加深为 --text-2 提供反馈 */
  --n-text-color: var(--text-3) !important;
}
.composer__model :deep(.n-base-selection:hover),
.composer__model :deep(.n-base-selection--focus) {
  --n-text-color: var(--text-2) !important;
}
.composer__actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  /* 视图切换属于「读」、发送属于「写」，与引擎组之间多留一点气口 */
  margin-left: 4px;
}
/* 视图切换（简约/详细）：阅读偏好，与输入控件分隔，尺寸同工具按钮 */
.composer__display-mode {
  --n-size: 28px;
  color: var(--text-3);
}
.composer__display-mode:hover {
  color: var(--primary);
}
.composer__count {
  font-size: 11px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
  min-width: 16px;
  text-align: right;
}
.composer__send {
  flex-shrink: 0;
}
</style>

<style>
/* 模型下拉选项：名称 + 多模态标签（避免超长名称撑破布局）。
   注意：本块为非 scoped。.model-option 由 render-label 在 naive-ui 内部
   （选中值 / 下拉菜单）渲染，元素不带本组件 scopeId，scoped 样式无法命中。 */
.model-option {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  max-width: 100%;
}
.model-option__name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.model-option__name + .n-tag {
  flex-shrink: 0;
}
</style>
