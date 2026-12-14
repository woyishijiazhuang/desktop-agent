<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { NTag, NButton, NIcon } from 'naive-ui'
import MarkdownRender from 'markstream-vue'
import {
  CheckmarkCircleOutline,
  CloseCircleOutline,
  HelpCircleOutline,
  SyncOutline,
  CodeSlashOutline,
  CopyOutline,
  ChevronDownOutline,
  ChevronUpOutline
} from '@vicons/ionicons5'
import type { ToolCall, ToolResultMessage } from '@earendil-works/pi-ai'
import { basenameOf } from '@shared/artifacts'
import type { ToolStatus } from '@renderer/store/useChatStore'
import { useChatStore } from '@renderer/store/useChatStore'
import { useFileHistoryStore } from '@renderer/store/useFileHistoryStore'
import { usePreviewStore } from '@renderer/store/usePreviewStore'
import { useThemeStore } from '@renderer/store/useThemeStore'
import { useBackgroundStore } from '@renderer/store/useBackgroundStore'
import { useCopy } from '@renderer/composables/useCopy'
import { useStickToBottomPause } from '@renderer/composables/useStickToBottomPause'
import { tryPrettyJSON, toCodeFence } from '@renderer/utils/codeBlock'
import { summarizeToolArgs, summarizeToolResult } from '@renderer/utils/toolResult'
import { formatDuration } from '@renderer/utils/duration'
import { useNowTicker } from '@renderer/composables/useNowTicker'
import { extractMessageText } from '@shared/message-text'
import { initialFold, isLiveError, nextFold, type FoldState } from './toolCardFold'

/**
 * 工具调用卡片：展示 toolCall 的意图（reason）/ 参数 / 执行状态 / 执行结果。
 * - 状态来自 useChatStore.toolStatus（tool_execution_start/end 事件驱动；权限确认中为 pending）。
 * - 结果来自匹配到的 toolResult 消息（MessageList 按 toolCallId 传入）。
 * 收起时头部即展示「工具名 + AI 一句话说明 + 结果摘要」，无需展开即可浏览；
 * 展开后分「参数」「结果」两个区块查看详情。
 * 权限确认的决策入口在输入框上方的统一交互条（InteractionBar），卡片仅展示「等待确认」状态。
 */
const props = defineProps<{
  toolCall: ToolCall
  status?: ToolStatus
  result?: ToolResultMessage
  /**
   * 简约模式下的轻量行：去掉卡片边框/底色，只留「图标 + 人话 + 耗时 + 状态」一行，
   * 参数与结果仍可在原地展开（二级披露）。详细模式（默认）保持整卡外观。
   */
  compact?: boolean
}>()

const { copy } = useCopy()
const pauseStick = useStickToBottomPause()

/** AI 在 reason 参数中写的一句话说明；缺失时从关键参数兜底推导（历史消息 / 未填写的模型）。 */
const reason = computed(() => {
  const r = props.toolCall.arguments?.reason
  if (typeof r === 'string' && r.trim()) return r.trim()
  return summarizeToolArgs(props.toolCall.name, props.toolCall.arguments)
})

/**
 * 展示用 reason：模型常把工具名写进 reason（如「app_settings · schema」），
 * 和左侧工具名重复。这里剥掉同名前缀与衔接符，只留真正的一句话。
 */
const reasonDisplay = computed(() => {
  const name = props.toolCall.name
  let r = reason.value ?? ''
  if (name && r.toLowerCase().startsWith(name.toLowerCase())) r = r.slice(name.length)
  return r.replace(/^[\s·:：\-—]+/, '').trim()
})

/** 参数区是否可展示（剔除 reason 后仍有其它参数）。 */
const hasArgs = computed(() => {
  const args = props.toolCall.arguments
  if (!args) return false
  return Object.keys(args).some((k) => k !== 'reason')
})

const argsText = computed(() => {
  const args = props.toolCall.arguments
  if (!args) return ''
  // 剔除 reason（仅展示给用户、非执行参数），避免参数区出现冗余
  const rest = { ...args }
  delete rest.reason
  return JSON.stringify(rest, null, 2)
})

/** 匹配到的工具结果（toolResult 消息）。 */
const hasResult = computed(
  () => !!props.result && extractMessageText(props.result.content).length > 0
)
const resultText = computed(() => (props.result ? extractMessageText(props.result.content) : ''))
const resultDisplay = computed(() => {
  const pretty = tryPrettyJSON(resultText.value)
  if (pretty !== null) return { text: pretty, language: 'json' as string | null }
  return { text: resultText.value, language: null as string | null }
})

/** 参数区代码块（恒为 JSON）：包成 ```json 围栏交给 markstream 以 Monaco 渲染。 */
const argsFence = computed(() => toCodeFence(argsText.value, 'json'))

/** 结果区代码块：JSON → Monaco 高亮；纯文本 → pre 轻量渲染（等价原 NCode 无高亮）。 */
const resultFence = computed(() =>
  toCodeFence(resultDisplay.value.text, resultDisplay.value.language)
)
const resultRenderer = computed<'monaco' | 'pre'>(() =>
  resultDisplay.value.language ? 'monaco' : 'pre'
)

const themeStore = useThemeStore()
const bgStore = useBackgroundStore()
// 后台会话实际状态由 store 驱动（main 推送 + 面板挂载时拉取）；未加载过则补拉一次，
// 避免应用重启后凭历史消息的 background 标记误判「后台运行中」
if (!bgStore.loaded) void bgStore.refresh()

// ==================== 文件撤销（write_file / edit_file） ====================
const chatStore = useChatStore()
const fileHistoryStore = useFileHistoryStore()

/**
 * 本卡片的文件变更项（fileHistory store 按 toolCallId 维护，状态跨重启准确）：
 * 仅用于渲染头部终态标签（已撤销/已作废/不可撤销）；
 * 可撤销时的「撤销」入口在消息行悬停操作条（MessageItem 的 row__actions）。
 */
const undoItem = computed(() => {
  if (
    (props.toolCall.name !== 'write_file' && props.toolCall.name !== 'edit_file') ||
    !props.result
  ) {
    return null
  }
  return fileHistoryStore.getItem(chatStore.currentSessionId, props.toolCall.id) ?? null
})

const previewStore = usePreviewStore()

/** 可预览的产物路径：write_file / edit_file 的文件变更记录里带着真实路径。 */
const previewPath = computed<string | null>(() => undoItem.value?.path ?? null)
/** 文件名（title 用完整路径太长，悬停提示里带名字就够）。 */
const previewName = computed<string>(() => (previewPath.value ? basenameOf(previewPath.value) : ''))

/** 撤销后 / 不可撤销的状态标签文案（原因经原生 title 提示）。 */
const undoStateText = computed(() => {
  const item = undoItem.value
  if (!item) return ''
  if (item.status === 'undone') return '已撤销'
  if (item.status === 'superseded') return '已作废'
  return '不可撤销'
})

const undoStateTitle = computed(() => {
  const item = undoItem.value
  if (!item) return ''
  if (item.status === 'superseded') return '已被后续的回退操作连带作废（该文件已回退到更早的状态）'
  return item.undoError ?? ''
})

/**
 * edit_file 的标准 unified diff（来自 details.diff，历史消息同样有）：
 * 用 markstream 的 diff 渲染器（Monaco DiffEditor，+/- 着色、hunk 信息）。
 * 包成 ```diff 围栏交给 MarkdownRender；无 diff（失败结果）时回退普通代码块。
 */
const editDiffContent = computed(() => {
  if (props.toolCall.name !== 'edit_file' || !props.result) return null
  const diff = (props.result.details as Record<string, unknown> | undefined)?.diff
  return typeof diff === 'string' && diff.includes('@@') ? `\`\`\`diff\n${diff}\n\`\`\`` : null
})
/** 结果摘要：卡片收起时也可见的一行文案（含失败信息）。 */
const resultSummary = computed(() => (props.result ? summarizeToolResult(props.result) : null))

/** bash/download background=true：任务仍在后台运行（以真实会话状态为准，而非历史消息标记）。 */
const backgroundRunning = computed(() => {
  if (props.status?.status !== 'completed') return false
  if (props.toolCall.name !== 'bash' && props.toolCall.name !== 'download') return false
  const d = props.result?.details as { background?: boolean; sessionId?: string } | undefined
  if (!d?.background) return false
  const session = d.sessionId ? bgStore.sessions.find((s) => s.id === d.sessionId) : undefined
  // 会话已退出 / 已被应用重启或淘汰清空：视为已结束
  return session ? !session.exited : false
})

const statusLabel = computed(() => {
  if (!props.status) return '待执行'
  if (backgroundRunning.value) return '后台运行中'
  const map: Record<ToolStatus['status'], string> = {
    pending: '等待确认',
    running: '执行中…',
    completed: '已完成',
    error: '出错'
  }
  return map[props.status.status]
})

const statusType = computed<'default' | 'warning' | 'success' | 'error'>(() => {
  if (!props.status) return 'default'
  if (backgroundRunning.value) return 'warning'
  const map: Record<ToolStatus['status'], 'default' | 'warning' | 'success' | 'error'> = {
    pending: 'warning',
    running: 'warning',
    completed: 'success',
    error: 'error'
  }
  return map[props.status.status]
})

/** 头部状态图标：pending 问号、running 转圈、completed 完成、error 出错、待执行 用工具图标。 */
const statusIcon = computed(() => {
  if (backgroundRunning.value) return SyncOutline
  if (!props.status) return CodeSlashOutline
  if (props.status.status === 'pending') return HelpCircleOutline
  if (props.status.status === 'running') return SyncOutline
  if (props.status.status === 'completed') return CheckmarkCircleOutline
  return CloseCircleOutline
})

const statusIconColor = computed(() => {
  if (backgroundRunning.value) return 'var(--warning)'
  if (!props.status) return 'var(--text-3)'
  if (props.status.status === 'pending') return 'var(--warning)'
  if (props.status.status === 'running') return 'var(--warning)'
  if (props.status.status === 'completed') return 'var(--success)'
  return 'var(--error)'
})

const spinning = computed(() => !!props.status && props.status.status === 'running')

/**
 * 耗时：运行中每秒跳（「已运行 12s」），终态固定为总时长（「12.4s」）。
 * 历史消息没有 startedAt/endedAt（由 DB 结果推导），此时不显示，避免出现假的耗时。
 */
const now = useNowTicker(() => props.status?.status === 'running')
const elapsedText = computed(() => {
  const s = props.status
  if (!s?.startedAt) return ''
  if (s.status === 'running') return formatDuration(Math.max(0, now.value - s.startedAt))
  if (s.endedAt) return formatDuration(Math.max(0, s.endedAt - s.startedAt))
  return ''
})

/**
 * 确定时长进度（bash_output 的 wait_ms）：总时长在工具参数里已知，进度条用本地
 * CSS 动画 0→100% 匀速跑满总时长（不依赖后端逐秒推送，后端每秒推只用于倒计时文字）。
 */
const waitTotalMs = computed<number | null>(() => {
  if (!spinning.value) return null
  const w = props.toolCall.arguments?.wait_ms
  return typeof w === 'number' && Number.isFinite(w) && w > 0 ? w : null
})
/** 真实下载进度（download 工具推送 downloaded/total 字节）：填充比例 = 已下载/总量。 */
const byteProgressPct = computed<number | null>(() => {
  if (!spinning.value || !props.status?.progress) return null
  const { downloaded, total } = props.status.progress
  return Math.min(100, Math.max(0, (downloaded / total) * 100))
})
/** 头部进度条是否展示：字节进度（download）或 wait_ms 本地动画任一成立。 */
const barActive = computed(() => byteProgressPct.value !== null || waitTotalMs.value !== null)
/** 填充条样式：字节进度 → 内联宽度（后端推送）；wait_ms → 本地动画时长。 */
const fillStyle = computed((): Record<string, string> | undefined => {
  if (byteProgressPct.value !== null) return { width: `${byteProgressPct.value}%` }
  if (waitTotalMs.value !== null) return { animationDuration: `${waitTotalMs.value}ms` }
  return undefined
})

/**
 * 详情折叠状态：规则集中在 toolCardFold.ts（纯函数 + 单测），这里只把「信号」翻译成事件。
 * 一句话规律：一轮结束后全部收起；还在跑的这一轮里，只有正在吐输出或刚失败的那一步展开；
 * 用户点过就以用户为准。这样同一屏不会出现「有的展开有的收起」。
 */
const fold = ref<FoldState>(initialFold())
const expanded = computed(() => fold.value.expanded)
/** 代码是否已渲染过：首次展开前不渲染代码块（懒渲染），
  避免折叠时仍做 JSON 序列化 + 代码块挂载；渲染后保留在 DOM。 */
const codeRendered = ref(false)
watch(expanded, (open) => {
  if (open) codeRendered.value = true
})
/** 可滚动 body（流式输出时自动滚底）。 */
const bodyRef = ref<HTMLElement | null>(null)
/** 本轮是否仍在进行（结束后统一收起，见上）。 */
const turnBusy = computed(() => chatStore.isBusy)

/** 执行中的流式输出（tool_execution_update 快照）；仅 running 期间非空，结束后由终态结果接管。 */
const streamText = computed(() =>
  props.status?.status === 'running' ? (props.status.stream ?? '') : ''
)
const isStreaming = computed(() => !!streamText.value)

/** 流式输出到达：自动展开卡片并跟随滚动到底部，让用户实时看到命令输出。
 *  注意不要在此解除粘底（pauseStick）：用户贴底确认工具后若解除跟随，
 *  后续输出/新内容增长时视口会脱离底部、不再自动滚底（用户正在底部时本就应继续跟随；
 *  不在底部时 stick 已为 false，展开不会把视口拉回底部）。
 *  immediate：卡片可能「带着已有输出挂载」（切会话 / 切简约-详细 / 重新挂载），
 *  此时没有新的增量事件；不立即判定的话，正在吐输出的一步会以收起态出现，
 *  与规则「有实时输出 → 自动展开」相悖。 */
watch(
  streamText,
  () => {
    if (!streamText.value) return
    fold.value = nextFold(fold.value, { type: 'stream' })
    void nextTick(() => {
      if (bodyRef.value) bodyRef.value.scrollTop = bodyRef.value.scrollHeight
    })
  },
  { immediate: true }
)

const canExpand = computed(() => hasArgs.value || hasResult.value || isStreaming.value)

/** 本轮进行中失败 → 展开；本轮结束 → 收回自动展开的那些。
 *  判据见 `isLiveError`：必须同时满足「有 endedAt」「早于本轮起点不算」。后者不可省——
 *  toolStatus 按 toolCallId 累积、不随轮次清空，上一轮失败的步骤也带 endedAt；只看
 *  endedAt + isBusy 会让陈年失败卡在每轮开始时被重新撑开一次。 */
const liveError = computed(() => isLiveError(props.status, chatStore.turnStartedAt, turnBusy.value))
watch(
  liveError,
  (on) => {
    fold.value = nextFold(fold.value, on ? { type: 'error-live' } : { type: 'turn-idle' })
  },
  { immediate: true }
)

/** 某一步正常结束：收回自动展开的那次。 */
watch(
  () => props.status?.status,
  (s) => {
    if (s === 'completed') fold.value = nextFold(fold.value, { type: 'step-done' })
  }
)

/** 可展开内容消失（流式输出结束且没有结果）：同步收起，避免箭头与内容状态不一致。 */
watch(canExpand, (ok) => {
  fold.value = nextFold(fold.value, { type: 'can-expand', canExpand: ok })
})

/** 切换「简约 / 详细」：两种视角共享同一套默认态。
 *  注意这层 watcher 实际是兜底：两种模式下本卡片的宿主不同（简约在 ActivityGroup 里、
 *  详细直接在消息行里），切模式必然重挂载，`compact` 不会在存活实例上变化。
 *  真正兑现「切模式回默认态」的是重挂载 + 两个 immediate 的自动展开判定。 */
watch(
  () => props.compact,
  () => {
    fold.value = nextFold(fold.value, {
      type: 'mode-switch',
      streaming: isStreaming.value,
      liveError: liveError.value
    })
  }
)

function toggleExpand(): void {
  if (!canExpand.value) return
  // 切换前解除粘底锁定，避免 vue-stick-to-bottom 把展开高度变化当作流式增长强制滚底而闪烁
  pauseStick?.()
  fold.value = nextFold(fold.value, { type: 'toggle', canExpand: true })
}

function onCopyArgs(): void {
  void copy(argsText.value, '参数')
}

function onCopyResult(): void {
  void copy(resultText.value, '结果')
}
</script>

<template>
  <div class="tool-card" :class="{ 'tool-card--running': spinning, 'tool-card--compact': compact }">
    <div
      class="tool-card__head"
      :class="{
        'tool-card__head--clickable': canExpand,
        'tool-card__head--progress': barActive
      }"
      @click="toggleExpand"
    >
      <div class="tool-card__head-main">
        <span class="tool-card__title">
          <NIcon :color="statusIconColor" :size="15" :class="{ 'tool-card__icon--spin': spinning }">
            <component :is="statusIcon" />
          </NIcon>
          <!-- 简约行以「AI 说了什么」为主文案，工具名退为极淡后缀；详细卡片仍以工具名为先 -->
          <template v-if="compact">
            <span v-if="reasonDisplay" class="tool-card__reason tool-card__reason--lead">{{
              reasonDisplay
            }}</span>
            <span class="tool-card__name tool-card__name--dim">{{ toolCall.name }}</span>
          </template>
          <template v-else>
            <span class="tool-card__name">{{ toolCall.name }}</span>
            <span v-if="reasonDisplay" class="tool-card__reason">{{ reasonDisplay }}</span>
          </template>
        </span>
      </div>
      <span class="tool-card__extra">
        <!-- 折叠态也能复制：结果优先，无结果时复制参数。
             展开后由「参数 / 结果」分区内的按钮接管，v-if 避免出现两个入口 -->
        <NButton
          v-if="!expanded && (hasResult || hasArgs)"
          quaternary
          size="tiny"
          :focusable="false"
          class="tool-card__copy"
          :title="hasResult ? '复制结果' : '复制参数'"
          @click.stop="hasResult ? onCopyResult() : onCopyArgs()"
        >
          <template #icon
            ><NIcon><CopyOutline /></NIcon
          ></template>
        </NButton>
        <template v-if="compact">
          <!-- 产物文件：简约行里也要能一眼打开（以前只有详细模式的头部有「预览」，
               简约模式下写文件的卡片没有任何预览入口，产物不在 output/ 时连产物卡都没有） -->
          <NButton
            v-if="previewPath"
            size="tiny"
            quaternary
            class="tool-card__preview tool-card__preview--compact"
            :title="`预览 ${previewName}`"
            @click.stop="previewStore.show(previewPath)"
          >
            预览
          </NButton>
          <span v-if="elapsedText" class="tool-card__elapsed">{{ elapsedText }}</span>
          <span v-if="status?.status === 'error'" class="tool-card__fail">失败</span>
          <NIcon v-if="canExpand" class="tool-card__chevron" :size="13" title="展开/收起详情">
            <ChevronUpOutline v-if="expanded" />
            <ChevronDownOutline v-else />
          </NIcon>
        </template>
        <template v-else>
          <span
            v-if="resultSummary"
            class="tool-card__summary"
            :class="`tool-card__summary--${resultSummary.tone}`"
          >
            {{ resultSummary.text }}
          </span>
          <!-- 文件撤销（write_file / edit_file）终态：已撤销/已作废/不可撤销 → 灰字标签（原因见 title）；
               可撤销时的入口不在这里，而在消息行的悬停操作条（见 MessageItem 的 row__actions） -->
          <span
            v-if="undoItem && !undoItem.undoable"
            class="tool-card__undo-state"
            :title="undoStateTitle"
          >
            {{ undoStateText }}
          </span>
          <!-- 产物文件：直接开右侧预览（写文件后最常见的动作就是看一眼） -->
          <NButton
            v-if="previewPath"
            size="tiny"
            quaternary
            type="primary"
            class="tool-card__preview"
            @click.stop="previewStore.show(previewPath)"
          >
            预览
          </NButton>
          <span v-if="elapsedText" class="tool-card__elapsed">{{ elapsedText }}</span>
          <!-- AI 辅助审核放行：没弹卡也要让用户看见这次是 AI 判的（理由在 title，
               鼠标悬停即可核对；不放就整整齐齐地省掉这一格，避免默认态抢注意力） -->
          <span
            v-if="props.status?.reviewed"
            class="tool-card__review"
            :title="`AI 审核放行：${props.status.reviewed}`"
          >
            AI 审核
          </span>
          <NTag :type="statusType" size="tiny" round>{{ statusLabel }}</NTag>
          <NIcon v-if="canExpand" class="tool-card__chevron" :size="14" title="展开/收起详情">
            <ChevronUpOutline v-if="expanded" />
            <ChevronDownOutline v-else />
          </NIcon>
        </template>
      </span>
      <!-- 确定时长进度：bash_output wait_ms → 本地动画 0→100%；download → 字节进度宽度。
           填充层内扫光位移范围恰为填充宽度（起点 → 进度前缘），ease-out 减速在到达点"停住" -->
      <div
        v-if="barActive"
        class="tool-card__progress-fill"
        :class="{ 'tool-card__progress-fill--byte': byteProgressPct !== null }"
        :style="fillStyle"
      >
        <i class="tool-card__progress-sweep" />
      </div>
    </div>

    <div
      v-if="canExpand"
      ref="bodyRef"
      class="tool-card__body"
      :class="{ 'tool-card__body--collapsed': !expanded }"
    >
      <div v-if="hasArgs" class="tool-card__section">
        <div class="tool-card__section-head">
          <span class="tool-card__section-label">参数</span>
          <NButton
            quaternary
            size="tiny"
            :focusable="false"
            title="复制参数"
            @click.stop="onCopyArgs"
          >
            <template #icon>
              <NIcon><CopyOutline /></NIcon>
            </template>
          </NButton>
        </div>
        <MarkdownRender
          v-if="codeRendered"
          mode="chat"
          custom-id="tool-card"
          :content="argsFence"
          final
          code-renderer="monaco"
          :is-dark="themeStore.isDark"
          :code-block-props="{
            showCopyButton: false,
            showHeader: false,
            theme: { light: 'vitesse-light', dark: 'vitesse-dark' },
            monacoOptions: { wordWrap: 'on' }
          }"
          class="tool-card__markdown"
        />
      </div>

      <!-- 执行中的流式输出：仅 running 期间展示，完成后由「结果」终态接管 -->
      <div v-if="isStreaming" class="tool-card__section">
        <div class="tool-card__section-head">
          <span class="tool-card__section-label">实时输出</span>
        </div>
        <pre class="tool-card__stream">{{ streamText }}</pre>
      </div>

      <div v-if="hasResult" class="tool-card__section">
        <div class="tool-card__section-head">
          <span class="tool-card__section-label">结果</span>
          <NButton
            quaternary
            size="tiny"
            :focusable="false"
            title="复制结果"
            @click.stop="onCopyResult"
          >
            <template #icon>
              <NIcon><CopyOutline /></NIcon>
            </template>
          </NButton>
        </div>
        <!-- edit_file：标准 unified diff 走 Monaco DiffEditor 渲染（+/- 着色、hunk 信息） -->
        <MarkdownRender
          v-if="codeRendered && editDiffContent"
          mode="chat"
          custom-id="tool-diff"
          :content="editDiffContent"
          final
          code-renderer="monaco"
          :is-dark="themeStore.isDark"
          :code-block-props="{
            showCopyButton: false,
            showHeader: false,
            monacoOptions: { MAX_HEIGHT: 300, diffWordWrap: 'on' },
            theme: { light: 'vitesse-light', dark: 'vitesse-dark' }
          }"
          class="tool-card__diff"
        />
        <MarkdownRender
          v-else-if="codeRendered"
          mode="chat"
          custom-id="tool-card"
          :content="resultFence"
          final
          :code-renderer="resultRenderer"
          :is-dark="themeStore.isDark"
          :code-block-props="{
            showCopyButton: false,
            showHeader: false,
            theme: { light: 'vitesse-light', dark: 'vitesse-dark' },
            monacoOptions: { wordWrap: 'on' }
          }"
          class="tool-card__markdown"
        />
      </div>

      <div v-else-if="props.result" class="tool-card__section">
        <div class="tool-card__section-head">
          <span class="tool-card__section-label">结果</span>
        </div>
        <div class="tool-card__empty">（无输出）</div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tool-card {
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-soft);
  overflow: hidden;
  max-width: var(--msg-max-width);
  /* width: fit-content; */
  /* min-width: 200px; */
}
/* 执行中：头部背景一条光带从左往右循环流动（ambient 活动指示，参考 GitHub Actions /
 * Telegram 加载条），扫一眼即知「活动中」——等待型工具（如 bash_output 的 wait_ms）
 * 期间卡片不再像卡死。仅 running 期间显示，终态自动消失。 */
.tool-card--running .tool-card__head {
  position: relative;
  overflow: hidden;
}
.tool-card--running .tool-card__head::before {
  content: '';
  position: absolute;
  inset: 0;
  /* 半透明主题色光带（头尾渐隐），滑过头部背景；峰值色由 primary 混透明得到 */
  background: linear-gradient(
    100deg,
    transparent 20%,
    color-mix(in srgb, var(--primary) 14%, transparent) 45%,
    color-mix(in srgb, var(--primary) 26%, transparent) 50%,
    color-mix(in srgb, var(--primary) 14%, transparent) 55%,
    transparent 80%
  );
  transform: translateX(-100%);
  animation: tool-card-shimmer 2.2s ease-in-out infinite;
  pointer-events: none;
  /* 光带铺在背景层，不遮挡头部内容 */
  z-index: 0;
}
.tool-card--running .tool-card__head > *:not(.tool-card__progress-fill) {
  /* 头部内容抬到光带/填充层之上（填充层自身保持在背景层，不遮挡内容） */
  position: relative;
  z-index: 1;
}
/* 有确定时长进度时：隐藏不确定时长的循环光带（::before 仅保留给无进度数据的 running） */
.tool-card--running .tool-card__head--progress::before {
  display: none;
}
/* 确定时长进度（如 bash_output 的 wait_ms）：填充层本地 CSS 动画 0→100% 匀速跑满
 * 总等待时长（动画时长经内联 animationDuration 设置），不依赖后端逐秒推送；
 * 右缘圆角与头部一致；内部扫光位移范围恰为填充宽度（起点 → 进度前缘），
 * ease-out 减速在到达点"停住"。替代不确定时长的循环光带。 */
.tool-card__progress-fill {
  position: absolute;
  inset: 0 auto 0 0;
  border-radius: 0 var(--radius) var(--radius) 0;
  background: linear-gradient(
    90deg,
    color-mix(in srgb, var(--primary) 12%, transparent) 0%,
    color-mix(in srgb, var(--primary) 30%, transparent) 100%
  );
  /* 本地动画：0%→100% 匀速（linear），跑完停在 100%（forwards）。
   * 进程提前退出时由 tool_execution_end 直接结束卡片，条在中途消失即可。 */
  animation-name: tool-card-progress-fill;
  animation-timing-function: linear;
  animation-fill-mode: forwards;
  overflow: hidden;
  pointer-events: none;
  z-index: 0;
}
@keyframes tool-card-progress-fill {
  from {
    width: 0%;
  }
  to {
    width: 100%;
  }
}
/* 字节进度（download 工具）：宽度由后端推送驱动，0.2s linear 过渡与 200ms 推送节拍
 * 匹配 → 连续匀速（同 wait_ms 的 1s linear 思路，避免逐级台阶/猛冲）。 */
.tool-card__progress-fill--byte {
  animation: none;
  transition: width 0.2s linear;
}
.tool-card__progress-sweep {
  position: absolute;
  inset: 0;
  background: linear-gradient(
    100deg,
    transparent 0%,
    rgba(255, 255, 255, 0.55) 45%,
    rgba(255, 255, 255, 0) 55%
  );
  animation: tool-card-progress-sweep 1.8s cubic-bezier(0.22, 1, 0.36, 1) infinite;
  pointer-events: none;
}
@keyframes tool-card-progress-sweep {
  0% {
    transform: translateX(-100%);
    opacity: 0;
  }
  10% {
    opacity: 0.9;
  }
  100% {
    transform: translateX(100%);
    opacity: 0;
  }
}
@keyframes tool-card-shimmer {
  0% {
    transform: translateX(-100%);
  }
  100% {
    transform: translateX(100%);
  }
}
/* 尊重系统减少动态偏好：关闭流光/扫光（转圈图标保留） */
@media (prefers-reduced-motion: reduce) {
  .tool-card--running .tool-card__head::before {
    animation: none;
    background: color-mix(in srgb, var(--primary) 8%, transparent);
    transform: none;
  }
  .tool-card__progress-fill {
    /* 关闭本地填充动画/宽度过渡（wait_ms 动画宽度随之归零隐藏，进度改由文字传达） */
    animation: none;
    transition: none;
  }
  .tool-card__progress-sweep {
    /* 扫光关闭并隐藏，避免静态光带残留 */
    animation: none;
    opacity: 0;
  }
}
.tool-card__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
}
.tool-card__head--clickable {
  cursor: pointer;
}
.tool-card__head--clickable:hover {
  background: var(--hover-bg);
}
.tool-card__head-main {
  display: flex;
  /* 占据头部剩余宽度（右侧 extra 限宽），为 reason 提供弹性空间 */
  flex: 1;
  min-width: 0;
}
.tool-card__title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: 1;
  min-width: 0;
}
.tool-card__name {
  font-weight: 600;
  font-size: 13px;
  color: var(--text-1);
  font-family: 'SF Mono', 'Fira Code', ui-monospace, monospace;
  white-space: nowrap;
  /* 工具名不参与压缩：完整展示，由 reason 吸收宽度变化 */
  flex-shrink: 0;
}
/* AI 一句话说明（reason）：与工具名区分使用普通字体、弱化颜色；
   弹性占据工具名之后的剩余宽度，超出省略（min-width:0 允许收缩出省略号） */
.tool-card__reason {
  font-size: 12px;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1;
  min-width: 0;
}
/* 结果摘要：收起时也可见的「工具干了什么」一行文案；
   上限 extra 限宽，超出省略 */
.tool-card__summary {
  font-size: 12px;
  line-height: 1.4;
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.tool-card__summary--success {
  color: var(--success);
}
.tool-card__summary--error {
  color: var(--error);
}
.tool-card__icon--spin {
  animation: tool-card-spin 1s linear infinite;
}
@keyframes tool-card-spin {
  to {
    transform: rotate(360deg);
  }
}
/* 头部右侧（摘要 + 状态 + 展开箭头）：整体限宽（不超过头部 45%），
   溢出空间由内部摘要吸收省略；状态标签与箭头保持固有宽度不被压缩 */
.tool-card__extra {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
  max-width: 45%;
  min-width: 0;
}
.tool-card__extra :deep(.n-tag) {
  flex-shrink: 0;
}
/* 折叠态的复制入口：与 extra 其它元素同轴，低调灰、悬停提亮。
 * naive 把 color 写在元素 inline style 上，只能直接压 .n-button 才盖得住。 */
.tool-card__extra .tool-card__copy.n-button {
  height: 22px;
  width: 22px;
  padding: 0;
  color: var(--text-3);
}
.tool-card__extra .tool-card__copy.n-button:hover {
  color: var(--text-1);
}
/* 简约行的「预览」：这一行本来就安静，按钮别用主色抢注意力——
 * 常态走 naive 的默认灰（不指定 type），悬停才亮成主色。
 * naive 把 --n-text-color 写在元素 inline style 上，改 CSS 变量无效，只能直接压 color；
 * 连带 .n-button 一起写是为了压过 .n-button:hover（同级权重、加载更晚）那一条。 */
.tool-card__extra .tool-card__preview--compact.n-button {
  height: 22px;
  padding: 0 6px;
  font-size: 11px;
  font-weight: 400;
  color: var(--text-3);
}
.tool-card__extra .tool-card__preview--compact.n-button:hover {
  color: var(--primary);
}
/* 撤销终态标签：已撤销 / 已作废 / 不可撤销（可撤销时的入口在消息行悬停操作条，不占卡片头部） */
.tool-card__undo-state {
  flex-shrink: 0;
  font-size: 12px;
  line-height: 1.4;
  color: var(--text-3);
}
/* AI 审核放行标记：与「已撤销」同档的弱提示，仅描边不填色 —— 它说明的是「为什么没问你」，
   不是一个需要用户处理的状态。 */
.tool-card__review {
  flex-shrink: 0;
  font-size: 12px;
  line-height: 1.4;
  color: var(--text-3);
  border: 1px dashed var(--border-soft);
  border-radius: 4px;
  padding: 0 4px;
  cursor: help;
}
.tool-card__chevron {
  color: var(--text-3);
  flex-shrink: 0;
}
.tool-card__body {
  border-top: 1px solid var(--border-soft);
  background: var(--code-bg);
  max-height: 420px;
  overflow: auto;
  /* 始终为滚动条预留 gutter，避免滚动条出现/消失时文字宽度变化导致重排。 */
  scrollbar-gutter: stable;
  /* padding 统一收拢到此处，作为唯一边距来源；
     代码块内容由 markstream 自带间距，此处不额外叠加。 */
  padding: 10px 12px;
  transition:
    max-height 0.2s ease,
    padding 0.2s ease,
    border-color 0.2s ease;
}
/* 折叠态：高度归零、去除 padding 与分隔线，body 仍留在 DOM 中
   （仅视觉裁剪），其内容宽度继续参与卡片 fit-content 计算，
   从而避免展开/收起时的宽度跳变。 */
.tool-card__body--collapsed {
  max-height: 0;
  padding-top: 0;
  padding-bottom: 0;
  border-top-color: transparent;
  overflow: hidden;
}
.tool-card__section + .tool-card__section {
  margin-top: 8px;
}
.tool-card__section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 2px;
}
.tool-card__section-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-3);
}
/* 参数/结果代码块（markstream 渲染）：字号与卡片一致，宽度不超出卡片。
   纯文本（pre 渲染）结果保持自动换行，等价原 NCode 的 word-wrap。 */
.tool-card__markdown {
  font-size: 12px;
  max-width: 100%;
}
.tool-card__markdown :deep(pre) {
  white-space: pre-wrap;
  word-break: break-word;
}
/* edit_file 的 diff 块：宽度不超出卡片，与普通代码块视觉对齐 */
.tool-card__diff {
  font-size: 12px;
  max-width: 100%;
}
/* 流式输出（执行中）：等宽字体 + 自动换行，正文跟随 body 滚动 */
.tool-card__stream {
  font-family: 'SF Mono', 'Fira Code', ui-monospace, monospace;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-2);
  white-space: pre-wrap;
  word-break: break-word;
  margin: 0;
  max-width: 100%;
}
.tool-card__empty {
  font-size: 12px;
  color: var(--text-3);
  font-style: italic;
}

/* ===== 简约模式：轻量行 =====
 * 由 ActivityGroup 统一包住，这里只负责「一行」的样子：
 * 去掉卡片边框/底色、收紧内边距；hover 才浮出浅底，展开的详情改用左侧细线 + 轻底，
 * 这样一屏里连续十几步也不会被一叠方框刷屏（对齐 Claude Code / Cursor 的工具行）。 */
.tool-card--compact {
  border: none;
  border-radius: 6px;
  background: transparent;
  width: 100%;
  max-width: 100%;
  overflow: visible;
}
.tool-card--compact .tool-card__head {
  padding: 2px 6px;
  border-radius: 6px;
  min-height: 26px;
}
.tool-card--compact .tool-card__head--clickable:hover {
  background: var(--hover-bg);
}
/* 分组头已有活动指示（转圈 + 计时），行内不再叠一层流光 */
.tool-card--compact.tool-card--running .tool-card__head::before {
  display: none;
}
/* 主文案：AI 的一句话说明；没写 reason 时（老消息）退回工具名，靠 name--dim 兜底显示 */
.tool-card__reason--lead {
  flex: 0 1 auto;
  color: var(--text-2);
  font-size: 12.5px;
}
.tool-card__name--dim {
  font-weight: 400;
  font-size: 11px;
  color: var(--text-3);
  flex-shrink: 1;
}
/* 耗时：等宽数字，运行中每秒变化不抖动 */
.tool-card__elapsed {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}
.tool-card__fail {
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 600;
  color: var(--error);
}
/* 展开的详情：左侧一条 1px 竖线把「详情」挂在工具行下面。
 * 三条边的关系（相对卡片左端）：行首图标从 6px 起、宽 15px，中心 13.5px；
 * 竖线 = margin 13px + 1px 边框，中心正好也是 13.5px，与图标同轴；
 * 正文列 = 13 + 1 + 13 = 27px，正是头部文字列（6 + 15 + 6），展开后「参数/结果」
 * 与上方那句说明落在同一条竖线上。展开/收起两态的 margin 必须完全一致，
 * 否则收起瞬间竖线会横跳，动画看起来就像卡片在抖。 */
.tool-card--compact .tool-card__body {
  border-top: none;
  background: var(--bg-soft);
  border-left: 1px solid var(--border);
  border-radius: 0 6px 6px 0;
  margin: 2px 0 2px 13px;
  padding: 6px 8px 6px 13px;
  /* 与基础态一致地过渡 margin；收起不再去掉滚动条槽（overflow 保持 auto），
     避免代码块宽度在收起瞬间变宽导致内容横跳 */
  transition:
    max-height 0.2s ease,
    padding 0.2s ease,
    margin 0.2s ease,
    border-color 0.2s ease;
  overflow: auto;
}
/* 折叠态：高度与上下留白归零，但左边距/竖线位置保留（见上），
   竖线颜色渐隐，动画过程不产生横向位移 */
.tool-card--compact .tool-card__body--collapsed {
  margin: 0 0 0 13px;
  padding-top: 0;
  padding-bottom: 0;
  border-left-color: transparent;
}
</style>
