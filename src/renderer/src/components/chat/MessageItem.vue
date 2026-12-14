<script setup lang="ts">
import { computed, provide, ref, watch } from 'vue'
import { NTag, NButton, NIcon, useDialog, useMessage } from 'naive-ui'
import {
  ArrowUndoOutline,
  CheckmarkCircleOutline,
  CloseCircleOutline,
  CopyOutline,
  ChevronDownOutline,
  ChevronUpOutline,
  RefreshOutline,
  GitBranchOutline,
  HourglassOutline,
  SyncOutline,
  WarningOutline
} from '@vicons/ionicons5'
import MarkdownRender from 'markstream-vue'
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type {
  TextContent,
  ThinkingContent,
  ToolCall as ToolCallBlock,
  ToolResultMessage,
  ImageContent
} from '@earendil-works/pi-ai'
import ReasoningBlock from './ReasoningBlock.vue'
import ToolCallCard from './ToolCallCard.vue'
import ActivityGroup from './ActivityGroup.vue'
import MessageActions from './MessageActions.vue'
import { blockToProcessItem } from './processTypes'
import { isProcessNote } from './processGrouping'
import type { ProcessItem } from './processTypes'
import UserImageBlock from './UserImageBlock.vue'
import UserFileBlock from './UserFileBlock.vue'
import UserSkillBlock from './UserSkillBlock.vue'
import ArtifactStrip from './ArtifactStrip.vue'
import { useChatStore } from '@renderer/store/useChatStore'
import { usePreviewStore } from '@renderer/store/usePreviewStore'
import { useFileHistoryStore } from '@renderer/store/useFileHistoryStore'
import type { RevertTarget } from '@renderer/store/useFileHistoryStore'
import type { FileChangeItem } from '@main/infra/file-history'
import { useThemeStore } from '@renderer/store/useThemeStore'
import { useSettingsStore } from '@renderer/store/useSettingsStore'
import { useNowTicker } from '@renderer/composables/useNowTicker'
import { formatDuration } from '@renderer/utils/duration'
import { useCopy } from '@renderer/composables/useCopy'
import { useStickToBottomPause } from '@renderer/composables/useStickToBottomPause'
import { tryPrettyJSON, toCodeFence } from '@renderer/utils/codeBlock'
import { summarizeToolResult } from '@renderer/utils/toolResult'
import { mainClient } from '@renderer/utils/main-client'
import { chatMessageContextKey } from './chatMessageContext'
import { extractMessageText } from '@shared/message-text'
import {
  extractUserText,
  isFileBlock,
  isSkillBlock,
  type FileTextBlock,
  type SkillTextBlock
} from '@renderer/utils/messageText'

const props = withDefaults(
  defineProps<{
    message: AgentMessage
    isLastMessage?: boolean
    /** 工具调用 → 匹配到的 toolResult（MessageList 合并时传入），供 ToolCallCard 展示结果 */
    matchedToolResults?: Map<string, ToolResultMessage>
    /** 消息级「回退到此处」目标（仅 user 消息、该条之后存在可回退改动时传入） */
    revertTarget?: RevertTarget | null
    /** 本轮产物路径（工作区 output/ 下）；仅轮尾 assistant 行有值，见 turnArtifacts.ts。 */
    turnArtifacts?: string[]
  }>(),
  {
    isLastMessage: false,
    revertTarget: null
  }
)
const emit = defineEmits<{ regenerate: [] }>()
const chatStore = useChatStore()
const previewStore = usePreviewStore()
const fileHistoryStore = useFileHistoryStore()
const themeStore = useThemeStore()
const settingsStore = useSettingsStore()
const { copy } = useCopy()
const pauseStick = useStickToBottomPause()
const toast = useMessage()
const dialog = useDialog()

const isUser = computed(() => props.message.role === 'user')
const isToolResult = computed(() => props.message.role === 'toolResult')

/** steer 排队中的用户消息：气泡上展示「等待注入」，消息被 agent 消费后经权威替换消失。 */
const isPendingSteer = computed(
  () => isUser.value && !!(props.message as { pendingSteer?: boolean }).pendingSteer
)

/** assistant 消息的 content block 列表 */
const blocks = computed(() => {
  const content = (props.message as { content: unknown }).content
  if (typeof content === 'string') {
    return [{ kind: 'text' as const, text: content }]
  }
  if (!Array.isArray(content)) return []
  return (content as (TextContent | ThinkingContent | ToolCallBlock)[]).map((b) => {
    if (b.type === 'text') return { kind: 'text' as const, text: b.text }
    if (b.type === 'thinking') return { kind: 'thinking' as const, thinking: b.thinking }
    if (b.type === 'toolCall') return { kind: 'toolCall' as const, toolCall: b }
    return { kind: 'text' as const, text: '' }
  })
})

/**
 * 渲染单元：两种展示方式共用一套模板，只是切分粒度不同。
 * - 详细：思考块 / 工具卡 / 正文各自独立（逐块完整披露）；
 * - 简约：连续的「思考 + 工具调用」聚合成一个工作摘要组（ActivityGroup），正文仍独立。
 * 正文永远直接展示，不参与折叠（折叠过程、不折叠结果）。
 * 流式标记（live / streaming）按「末条消息 + isBusy + 该块是最后一块」就地判定，
 * 不再单独维护 thinkingLive / isStreaming 两个 computed。
 */
type RenderUnit =
  | { kind: 'text'; key: string; text: string; streaming: boolean }
  | { kind: 'thinking'; key: string; text: string; live: boolean }
  | { kind: 'toolCall'; key: string; call: ToolCallBlock }
  | { kind: 'process'; key: string; items: ProcessItem[]; live: boolean }

const displayMode = computed(() => settingsStore.chatDisplayMode)
const compactMode = computed(() => displayMode.value === 'compact')

const units = computed<RenderUnit[]>(() => {
  const bs = blocks.value
  const busy = props.isLastMessage && chatStore.isBusy && !isUser.value && !isToolResult.value
  const out: RenderUnit[] = []

  if (!compactMode.value) {
    for (let i = 0; i < bs.length; i++) {
      const b = bs[i]
      const atTail = i === bs.length - 1
      if (b.kind === 'text') {
        if (b.text)
          out.push({ kind: 'text', key: `t${i}`, text: b.text, streaming: busy && atTail })
      } else if (b.kind === 'thinking') {
        out.push({ kind: 'thinking', key: `k${i}`, text: b.thinking, live: busy && atTail })
      } else if (b.kind === 'toolCall') {
        out.push({ kind: 'toolCall', key: `c${b.toolCall.id || i}`, call: b.toolCall })
      }
    }
    return out
  }

  // 简约：把连续的过程块聚合成一组。
  // 判定与 MessageList 的跨消息聚合共用 processTypes/processGrouping：
  // 中间位置的文字是「过程说明」（「我先看下目录」这类），折进工作条；
  // **末块文字是结论**，永远独立展示、不折叠。
  let group: { items: ProcessItem[]; start: number; end: number } | null = null
  const flush = (): void => {
    if (!group) return
    out.push({
      kind: 'process',
      key: `p${group.start}`,
      items: group.items,
      live: busy && group.end === bs.length - 1
    })
    group = null
  }
  for (let i = 0; i < bs.length; i++) {
    const b = bs[i]
    const atTail = i === bs.length - 1
    if (b.kind === 'text') {
      // 末块文字是结论；带结构的长段落也是正文。两者都独立渲染（MarkdownRender）。
      // 只有短过渡语（「我先看下目录」这类）才折进工作条，避免灰字条里露出裸语法。
      if (b.text && (atTail || !isProcessNote(b.text))) {
        flush()
        out.push({ kind: 'text', key: `t${i}`, text: b.text, streaming: busy && atTail })
        continue
      }
      const note = blockToProcessItem({ type: 'text', text: b.text })
      if (!note) continue
      if (!group) group = { items: [], start: i, end: i }
      group.items.push(note)
      group.end = i
      continue
    }
    const item: ProcessItem =
      b.kind === 'thinking'
        ? { kind: 'thinking', text: b.thinking }
        : { kind: 'tool', call: b.toolCall }
    if (!group) group = { items: [], start: i, end: i }
    group.items.push(item)
    group.end = i
  }
  flush()
  return out
})

/** user 消息纯文本（排除文件内容块，只含用户输入）。 */
const userText = computed(() => extractUserText((props.message as { content: unknown }).content))

/**
 * 末条 assistant 尚无任何内容块（模型正在思考、尚未吐出第一个 block）。
 * 这段时间界面原本完全空白——简约模式下尤其像「卡住了」，所以给一行带计时的占位。
 */
const waitingFirstBlock = computed(() => {
  if (!props.isLastMessage || !chatStore.isBusy) return false
  if (isUser.value || isToolResult.value) return false
  return blocks.value.length === 0
})

/** 等待计时：优先用本条消息的创建时刻（本轮开始），让秒数在两种占位之间连续，
 *  而不是从 0 重算。时间戳明显失真（超过 10 分钟）时退回当前时刻。 */
const waitingSince = ref<number | null>(null)
watch(
  () => waitingFirstBlock.value,
  (on) => {
    if (!on) {
      waitingSince.value = null
      return
    }
    const ts = (props.message as { timestamp?: number }).timestamp
    const now = Date.now()
    waitingSince.value = typeof ts === 'number' && ts > 0 && now - ts < 600_000 ? ts : now
  },
  { immediate: true }
)
const waitingNow = useNowTicker(() => waitingSince.value !== null)
const waitingText = computed(() =>
  waitingSince.value ? formatDuration(Math.max(0, waitingNow.value - waitingSince.value)) : ''
)
/** user 消息中的文件内容块（file_name 标记，渲染为可展开的文件卡片）。 */
const userFiles = computed<FileTextBlock[]>(() => {
  const content = (props.message as { content: unknown }).content
  if (!Array.isArray(content)) return []
  return content.filter(isFileBlock)
})

/** user 消息中的技能内容块（skill_name 标记，渲染为技能卡片）。 */
const userSkills = computed<SkillTextBlock[]>(() => {
  const content = (props.message as { content: unknown }).content
  if (!Array.isArray(content)) return []
  return content.filter(isSkillBlock)
})

/** user 消息中的图片 block（多模态输入，base64 data）。 */
const userImages = computed(() => {
  const content = (props.message as { content: unknown }).content
  if (!Array.isArray(content)) return []
  return (content as ImageContent[]).filter((b) => b.type === 'image')
})

/** assistant 消息纯文本（用于复制：拼接所有 text block）。 */
const assistantText = computed(() =>
  extractMessageText((props.message as { content: unknown }).content)
)

/** 过程行：assistant 但没有正文（只有工具卡/思考），不属于最终回答。 */
const isProcessOnly = computed(
  () => !isUser.value && !isToolResult.value && !assistantText.value.trim()
)

/**
 * 失败标记行：assistant + 空内容 + finishReason='error'。
 * main 侧在「本轮真实失败且未落库任何 assistant 内容」时补一条占位行，
 * 使重启/重读库后 lastTurnFailed 仍能恢复「重试/编辑」入口；此处渲染为错误提示而非空气泡。
 */
const isFailedMarker = computed(() => {
  if (isUser.value || isToolResult.value) return false
  if (blocks.value.length > 0) return false
  const m = props.message as { stopReason?: string; finishReason?: string }
  return m.stopReason === 'error' || m.finishReason === 'error'
})

/** 失败标记行的错误文案（metadata.errorMessage > errorMessage > 兜底）。 */
const failedMessage = computed(() => {
  const m = props.message as {
    errorMessage?: string
    metadata?: { errorMessage?: string }
  }
  return m.metadata?.errorMessage || m.errorMessage || '生成失败'
})

/**
 * 截断提示（finishReason/stopReason='length'）：这类结束不是报错、run 正常收尾，
 * 若不提示用户只看到"回复莫名停了"。按内容形态区分原因并给出针对性指引：
 * 1. 正文几乎为零（< 8 字符）且无思考 → 输出预算被挤压：通常是该模型「上下文窗口」
 *    配置过小，请求层按「窗口 − 输入(对话+系统提示+工具) − 4K 安全余量」钳制 max_tokens，
 *    极端时钳到个位数 token，模型刚开口就被 length 截断（表现为回复只有一两个字或为空）。
 * 2. 仅思考、无正文 → 推理模型长思考吃光输出预算（max_tokens）。
 * 3. 有正文 → 正文达到 max_tokens 上限被中途截断。
 */
const truncationNotice = computed<string | null>(() => {
  if (isUser.value || isToolResult.value) return null
  const m = props.message as { stopReason?: string; finishReason?: string }
  if (m.stopReason !== 'length' && m.finishReason !== 'length') return null
  const textLen = blocks.value
    .filter((b) => b.kind === 'text')
    .reduce((n, b) => n + b.text.trim().length, 0)
  const hasThinking = blocks.value.some((b) => b.kind === 'thinking')
  if (textLen === 0 && hasThinking) {
    return '思考内容已达到该模型的最大输出长度（max_tokens）而被截断，未生成回答。可在「设置 → 模型」中提高该模型的「最大输出 Tokens」，或降低思考级别后重新生成。'
  }
  if (textLen < 8 && !hasThinking) {
    return '回复刚生成就被截断（仅输出了极少量内容）：该模型的「上下文窗口」配置可能过小，输出预算被输入内容挤占。请在「设置 → 模型」中调大该模型的「上下文窗口」后重试。'
  }
  return '回复已达到该模型的最大输出长度（max_tokens）而被截断。可在「设置 → 模型」中调大该模型的「最大输出 Tokens」后重新生成。'
})

/** toolResult 消息原始文本 */
const resultText = computed(() =>
  isToolResult.value ? extractMessageText((props.message as { content: unknown }).content) : ''
)

const toolResultName = computed(() => {
  if (!isToolResult.value) return ''
  return (props.message as { toolName?: string }).toolName ?? ''
})

const toolResultIsError = computed(() => {
  if (!isToolResult.value) return false
  return (props.message as { isError?: boolean }).isError ?? false
})

/** 孤儿 toolResult 的结果摘要（兜底卡收起时也可见一行「干了什么」）。 */
const toolResultSummary = computed(() => {
  if (!isToolResult.value) return null
  return summarizeToolResult(props.message as ToolResultMessage)
})

/**
 * 工具结果展示：尝试 JSON pretty-print + 语法高亮，否则纯文本。
 * - JSON：缩进 2 + ```json 围栏交给 markstream 以 Monaco 渲染
 * - 其它：等宽纯文本（不高亮，pre 轻量渲染）
 */
const displayInfo = computed(() => {
  const pretty = tryPrettyJSON(resultText.value)
  if (pretty !== null) return { text: pretty, language: 'json' as string | null }
  return { text: resultText.value, language: null as string | null }
})

/** 结果代码块内容：JSON → Monaco 高亮；纯文本 → pre 轻量渲染（等价原 NCode 无高亮）。 */
const resultFence = computed(() => toCodeFence(displayInfo.value.text, displayInfo.value.language))
const resultRenderer = computed<'monaco' | 'pre'>(() =>
  displayInfo.value.language ? 'monaco' : 'pre'
)

const isEmpty = computed(() => resultText.value.trim().length === 0)

/** 工具结果默认折叠（与工具调用卡片一致），点击头部展开/收起。 */
const expanded = ref(false)
/** 代码是否已渲染过：首次展开前不渲染代码块（懒渲染），
  大段结果（JSON 解析 + 代码块挂载）只在用户展开时付出成本；
  渲染后保留在 DOM，折叠动画与宽度稳定不受影响。 */
const codeRendered = ref(false)

function toggleExpand(): void {
  // 切换前解除粘底锁定，避免展开高度变化被当作流式增长强制滚底而闪烁
  pauseStick?.()
  expanded.value = !expanded.value
  if (expanded.value) codeRendered.value = true
}

/**
 * 内容区点击捕获（capture 阶段先于链接默认导航）：
 * 1. `a[href^="file://"]`（agent 回复的 `[文字](file:///...)` markdown 链接）：
 *    浏览器禁止 http/file 源页面直接导航到 file:// 资源（点击无反应）。
 *    默认打开右侧预览面板（看产物是最高频操作）；按住 ⌘/Ctrl 点击才交给系统程序打开。
 * 2. 可展开块点击（summary / 代码块折叠按钮）：解除粘底锁定，避免展开高度
 *    变化被当作流式增长强制滚底而闪烁。仅命中这两类才暂停，不影响链接、
 *    复制等不改变高度的点击。
 */
function onContentToggle(e: MouseEvent): void {
  const target = e.target
  if (!(target instanceof Element)) return
  const localLink = target.closest<HTMLAnchorElement>('a[href^="file://"]')
  if (localLink) {
    e.preventDefault()
    // ⌘/Ctrl 点击 = 用系统程序打开（编辑、打印等原始需求）；普通点击 = 应用内预览
    if (e.metaKey || e.ctrlKey) void openLocalPath(localLink.href)
    else previewStore.toggle(localLink.href)
    return
  }
  if (target.closest('summary, [aria-pressed]')) pauseStick?.()
}

/** 把 file:// 链接交主进程用系统默认程序打开；失败时提示原因。 */
async function openLocalPath(href: string): Promise<void> {
  try {
    await mainClient.app.openLocalPath(href)
  } catch (err) {
    toast.error(`无法打开本地文件：${err instanceof Error ? err.message : String(err)}`)
  }
}

function onCopy(): void {
  void copy(resultText.value, '结果')
}

function onRegenerate(): void {
  emit('regenerate')
}

/** 从当前 user 消息开启新分支：复制此前历史到新会话，文本回填输入框供改写重发。 */
function onFork(): void {
  if (messageId.value === undefined) return
  void chatStore.forkFromMessage(messageId.value)
}

/**
 * 回退到本条 user 消息之前（消息级「回退到此处」）：把该条及其后的全部文件改动一并退回，
 * 对话内容不动。先确认影响面；被手工/外部修改过、快照缺失的文件由主进程逐个跳过并回报。
 * 生成中禁用（避免与在途写入竞争），成功后卡片状态经 onFileChanges 推送翻转。
 */
function onRevert(): void {
  const target = props.revertTarget
  const sessionId = chatStore.currentSessionId
  if (!target || !sessionId || chatStore.isBusy) return
  dialog.warning({
    title: '回退到这里',
    content: `将把本条消息之后的 ${target.files} 个文件（${target.changes} 条改动）回退到本条消息发出前的状态。对话内容不受影响；已手动修改过的文件会自动跳过。`,
    positiveText: '回退',
    negativeText: '取消',
    onPositiveClick: async () => {
      try {
        const res = await fileHistoryStore.revertTo(sessionId, target.logId)
        if (!res.ok) {
          toast.error(res.error ?? '回退失败')
          return
        }
        if (res.count > 0) toast.success(`已回退 ${res.count} 个文件的改动`)
        else if (res.failures.length === 0) toast.info('没有可回退的文件改动')
        for (const f of res.failures) toast.warning(`已跳过 ${f.path}：${f.error}`)
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err))
      }
    }
  })
}

/**
 * 本轮产物（工作区 output/ 下的交付文件）：由 MessageList 按「轮」聚合后传下来，
 * 且只给本轮最后一条 assistant 消息（见 components/chat/turnArtifacts.ts）。
 *
 * 不在组件内按单条消息各算各的：一轮里「写文件的消息」与「末尾总结」都会命中同一份
 * 产物，各算一次就会在屏幕上出现两张同样的卡片（再叠上会话文件清单，就是三张）。
 */
const artifactPaths = computed<string[]>(() => props.turnArtifacts ?? [])

/**
 * 本行工具调用中「仍可撤销」的文件变更：write_file / edit_file 每次落盘一条，
 * 其撤销入口渲染在行悬停操作条（时间 + 复制那一排），而非工具卡片头部。
 * 一个 assistant 消息含多次写文件时会有多个入口（各自的 title 标明文件与工具）。
 */
const undoItems = computed<FileChangeItem[]>(() => {
  const sid = chatStore.currentSessionId
  if (!sid || isUser.value || isToolResult.value) return []
  const out: FileChangeItem[] = []
  for (const b of blocks.value) {
    if (b.kind !== 'toolCall') continue
    const item = fileHistoryStore.getItem(sid, b.toolCall.id)
    if (item?.undoable) out.push(item)
  }
  return out
})

/**
 * 撤销某次文件改动：先确认（不可恢复），成功后卡片状态经 onFileChanges 推送翻转。
 * 该文件之后仍有改动时不报错，而是说明「将一并回退到这次之前、只影响该文件」——后续改动
 * 叠在它上面，没有中间态可复原（后端按文件级连带回退处理）。
 * 生成中不给入口（避免与在途写入竞争），被手动改动过的文件由主进程拒绝并回报原因。
 */
function onUndoFileChange(item: FileChangeItem): void {
  if (chatStore.isBusy) return
  const later = fileHistoryStore.countLaterApplied(item.sessionId, item)
  const content =
    later > 0
      ? `「${item.path}」在此之后还有 ${later} 次改动，无法只撤其中一次（后续改动叠在它上面）。将把该文件整体回退到这次改动之前，这 ${later} 次改动一并作废；本文件之外的改动不受影响。此操作不可恢复。`
      : `将把「${item.path}」恢复到这次 ${item.toolName} 执行前的内容（该文件若是这次新建的，将被删除）。此操作不可恢复；该文件之后若被手动改动过，会被拒绝。`
  dialog.warning({
    title: later > 0 ? '回退该文件到这次改动之前' : '撤销这次文件改动',
    content,
    positiveText: later > 0 ? '一并回退' : '撤销',
    negativeText: '取消',
    onPositiveClick: async () => {
      try {
        const res = await fileHistoryStore.undo(item.logId, item.sessionId)
        if (!res.ok) {
          toast.error(res.error ?? '撤销失败')
          return
        }
        toast.success(
          res.cascaded
            ? `已回退该文件到这次改动之前（连带作废 ${res.cascaded} 次后续改动）`
            : '已撤销该文件改动'
        )
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err))
      }
    }
  })
}

/** 消息时间戳（HH:mm），悬停时显露。Message 各变体均含 timestamp。 */
const timeText = computed(() => {
  const ts = (props.message as { timestamp?: number }).timestamp
  if (!ts) return ''
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
})

/** DB 消息 id（搜索跳转滚动定位用；流式事件消息无 id 时为 undefined）。 */
const messageId = computed<number | undefined>(() => (props.message as { id?: number }).id)

/**
 * 向子树（markstream 自定义组件，如 EChartsBlock）提供本条消息的 DB id：
 * 图表「重新生成」需要把新配置就地替换回原消息，必须知道要改哪条消息。
 */
provide(chatMessageContextKey, messageId)
</script>

<template>
  <!-- toolResult 消息：结果卡片（高亮 / 折叠 / 复制），结构与工具调用卡片一致 -->
  <div v-if="isToolResult" class="row row--toolresult" :data-mid="messageId">
    <div class="row__body">
      <div class="tool-result" :class="{ 'tool-result--error': toolResultIsError }">
        <div
          class="tool-result__head"
          :class="{ 'tool-result__head--clickable': !isEmpty }"
          @click="toggleExpand"
        >
          <div class="tool-result__head-main">
            <span class="tool-result__title">
              <NIcon :color="toolResultIsError ? 'var(--error)' : 'var(--success)'" :size="15">
                <CloseCircleOutline v-if="toolResultIsError" />
                <CheckmarkCircleOutline v-else />
              </NIcon>
              <span class="tool-result__name">{{ toolResultName }}</span>
              <NTag :type="toolResultIsError ? 'error' : 'success'" size="tiny" round>
                {{ toolResultIsError ? '失败' : '成功' }}
              </NTag>
            </span>
            <span
              v-if="toolResultSummary"
              class="tool-result__summary"
              :class="`tool-result__summary--${toolResultSummary.tone}`"
            >
              {{ toolResultSummary.text }}
            </span>
          </div>
          <span class="tool-result__extra">
            <NButton
              v-if="!isEmpty"
              quaternary
              size="tiny"
              :focusable="false"
              title="复制结果"
              @click.stop="onCopy"
            >
              <template #icon>
                <NIcon><CopyOutline /></NIcon>
              </template>
            </NButton>
            <NIcon v-if="!isEmpty" class="tool-result__chevron" :size="14" title="展开/收起">
              <ChevronUpOutline v-if="expanded" />
              <ChevronDownOutline v-else />
            </NIcon>
          </span>
        </div>

        <div
          v-if="!isEmpty"
          class="tool-result__body"
          :class="{ 'tool-result__body--collapsed': !expanded }"
        >
          <MarkdownRender
            v-if="codeRendered"
            mode="chat"
            custom-id="tool-result"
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
            class="tool-result__markdown"
          />
        </div>
        <div v-else class="tool-result__empty">（无输出）</div>
      </div>
    </div>
  </div>

  <!-- user / assistant 消息：左右分离（用户右侧气泡 / 助手左侧全宽） -->
  <div
    v-else
    class="row"
    :class="[
      isUser ? 'row--user' : 'row--assistant',
      { 'row--latest': isLastMessage, 'row--process': isProcessOnly }
    ]"
    :data-mid="messageId"
  >
    <div class="row__body">
      <div
        class="row__content"
        :class="{ 'row__content--user': isUser }"
        @click.capture="onContentToggle"
      >
        <template v-if="isUser">
          <UserImageBlock v-for="(img, i) in userImages" :key="i" :block="img" />
          <template v-if="userText">{{ userText }}</template>
          <UserSkillBlock
            v-for="(s, i) in userSkills"
            :key="i"
            :name="s.skill_name"
            :text="s.text"
          />
          <UserFileBlock
            v-for="(f, i) in userFiles"
            :key="i"
            :name="f.file_name"
            :text="f.text"
            :path="f.file_path"
          />
          <!-- steer 排队中：展示「等待注入」，消费后权威替换消失 -->
          <div v-if="isPendingSteer" class="row__steer-pending">
            <NIcon :size="12"><HourglassOutline /></NIcon>
            <span>等待注入…</span>
          </div>
        </template>
        <template v-else>
          <div v-if="isFailedMarker" class="row__failed-marker">
            <NIcon :size="16" :color="'var(--error)'"><CloseCircleOutline /></NIcon>
            <span class="row__failed-marker__text">{{ failedMessage }}</span>
          </div>
          <div v-if="truncationNotice" class="row__truncated-tip">
            <NIcon :size="16" :color="'var(--warning)'"><WarningOutline /></NIcon>
            <span class="row__truncated-tip__text">{{ truncationNotice }}</span>
          </div>
          <!-- 首个 block 还没有到达（模型正在思考/排队）：给一个带计时的占位，
               否则消息区一片空白，最容易被误读成「没在干活」 -->
          <div v-if="waitingFirstBlock" class="row__waiting">
            <NIcon :size="14" class="row__waiting-icon"><SyncOutline /></NIcon>
            <span>正在思考…</span>
            <span v-if="waitingText" class="row__waiting-time">{{ waitingText }}</span>
          </div>
          <template v-for="unit in units" :key="unit.key">
            <ReasoningBlock
              v-if="unit.kind === 'thinking'"
              :thinking="unit.text"
              :live="unit.live"
            />
            <ToolCallCard
              v-else-if="unit.kind === 'toolCall'"
              :tool-call="unit.call"
              :status="chatStore.toolStatus[unit.call.id]"
              :result="matchedToolResults?.get(unit.call.id)"
            />
            <!-- 简约模式：一组「思考 + 工具调用」折叠成一条工作条（运行中自动展开、完成自动收起） -->
            <ActivityGroup
              v-else-if="unit.kind === 'process'"
              :items="unit.items"
              :statuses="chatStore.toolStatus"
              :results="matchedToolResults"
              :live="unit.live"
            />
            <!-- 代码块视口提前渲染：viewport-priority 的延迟观察器在窗口可见时正常工作，
                 viewport-priority-options 的提前量（rootMargin/heavyBlockMargin）让重节点
                 在「快进入视口」时提前挂载 Monaco 编辑器，避免滚入视口瞬间
                 「灰白占位 → 彩色编辑器」的闪烁。
                 node-virtual=false：markstream 对 chat 模式 final 消息（>50 节点）自动启用
                 节点虚拟化——视口外节点卸载并换成「估算高度」占位，滚动时窗口移动造成的
                 估算误差会让内容整体位移（滚动跳变的根源）。聊天消息量级全量渲染无压力，
                 显式关闭以保证滚动稳定；Monaco 等重节点仍由 viewport-priority 延迟挂载。 -->
            <MarkdownRender
              v-else-if="unit.kind === 'text' && unit.text"
              mode="chat"
              custom-id="chat"
              :content="unit.text"
              :final="!unit.streaming"
              code-renderer="monaco"
              :is-dark="themeStore.isDark"
              :node-virtual="false"
              viewport-priority
              :viewport-priority-options="{
                rootMargin: '900px',
                heavyBlockMargin: '900px'
              }"
              :code-block-props="{
                showCopyButton: true,
                showHeader: true,
                theme: { light: 'vitesse-light', dark: 'vitesse-dark' }
              }"
              class="row__markdown"
            />
          </template>
        </template>
        <!-- 产物卡片：交付文件点开即预览（技能脚本生成的 Office / 图片 / 网页产物） -->
        <ArtifactStrip v-if="artifactPaths.length > 0" :paths="artifactPaths" />
      </div>
    </div>

    <!-- 悬停操作条：时间戳 + 复制 + 撤销文件改动（含 write_file/edit_file 的行）
         + 回退到此（user 且其后有可回退改动）+ 分支（user）+ 重新生成（仅末条 assistant 且空闲）。
         统一由 MessageActions 渲染，与跨消息工作条共用同一实现与样式。 -->
    <MessageActions
      :time="timeText"
      :copy-text="isUser ? userText : assistantText"
      copy-label="消息"
      :align="isUser ? 'right' : 'left'"
    >
      <template v-for="item in undoItems" :key="item.logId">
        <NButton
          v-if="!chatStore.isBusy"
          quaternary
          size="tiny"
          :focusable="false"
          :title="`撤销这次文件改动：${item.toolName} 对「${item.path}」的改动（恢复到改动前内容）`"
          @click="onUndoFileChange(item)"
        >
          <template #icon
            ><NIcon><ArrowUndoOutline /></NIcon
          ></template>
        </NButton>
      </template>
      <NButton
        v-if="isUser && revertTarget && !chatStore.isBusy"
        quaternary
        size="tiny"
        :focusable="false"
        title="回退到这里（撤销本条及其后的全部文件改动，对话保留）"
        @click="onRevert"
      >
        <template #icon
          ><NIcon><ArrowUndoOutline /></NIcon
        ></template>
      </NButton>
      <NButton
        v-if="isUser && messageId !== undefined"
        quaternary
        size="tiny"
        :focusable="false"
        title="从此消息开启新分支（复制此前历史，可改写后重新提问）"
        @click="onFork"
      >
        <template #icon
          ><NIcon><GitBranchOutline /></NIcon
        ></template>
      </NButton>
      <NButton
        v-if="!isUser && isLastMessage && !chatStore.isBusy"
        quaternary
        size="tiny"
        :focusable="false"
        title="重新生成"
        @click="onRegenerate"
      >
        <template #icon
          ><NIcon><RefreshOutline /></NIcon
        ></template>
      </NButton>
    </MessageActions>
  </div>
</template>

<style scoped>
/* ===== 消息行（左右分离：用户右侧气泡 / 助手左侧全宽） ===== */
/* 消息正文允许自由选择复制（全局 body 禁选，仅在消息区放开，对齐 ChatGPT/Claude 等主流产品） */
.row__content,
.tool-result__body {
  user-select: text;
}
.row {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  position: relative;
  /* 为悬停操作条预留空间，同时统一消息间距；操作条绝对定位于此区域内，
     仍在 .row 的 hover 盒子内，避免鼠标移到操作条时丢失 hover。 */
  padding-bottom: 28px;
  max-width: 100%;
}
/* 用户行：内容翻到右侧 */
.row--user {
  flex-direction: row-reverse;
  align-items: center;
}
.row__body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  position: relative;
}
/* 用户内容右对齐 */
.row--user .row__body {
  align-items: flex-end;
}
.row__content {
  font-size: var(--text-xl);
  line-height: 1.65;
  color: var(--text-1);
  word-break: break-word;
  min-width: 0;
  max-width: var(--msg-max-width);
}
/* 消息内多个内容块（思考块 / 工具调用卡 / 文本）相邻时保持间距，避免卡片互相贴合 */
.row__content > * + * {
  margin-top: 10px;
}
/* user 消息：淡底圆角气泡，宽度贴合文本 */
.row__content--user {
  background: var(--user-msg-bg);
  padding: 10px 16px;
  border-radius: var(--radius-lg);
  white-space: pre-wrap;
  /* 用户气泡不铺满整列：桌面端上限 560px（约 70% 阅读列） */
  max-width: min(560px, 100%);
}
/* steer 排队提示：气泡内底部小字（图标 + 等待注入），消息被消费后消失 */
.row__steer-pending {
  display: flex;
  align-items: center;
  gap: 4px;
  margin-top: 6px;
  font-size: 11px;
  line-height: 1.4;
  color: var(--text-3);
  white-space: normal;
}
/* assistant 消息走 Markdown 渲染：由 markstream 控制空白与块级布局，不强制 pre-wrap */
.row__markdown {
  min-width: 0;
}
/*
 * Markdown 首/尾块自带 24px 段距，会叠到行底 28px 留白上：
 * 工具/工作条 → 回答变成 ~54px，而用户 → 工具只有 ~30px。
 * 只消掉消息边界处的外边距，段与段之间仍保留 24px。
 * 结构：.row__content > .markstream-vue > .node-slot > .node-content > p
 */
.row--assistant
  :deep(.row__content > .markstream-vue > .node-slot:first-child .node-content > :first-child) {
  margin-top: 0;
}
.row--assistant
  :deep(.row__content > .markstream-vue > .node-slot:last-child .node-content > :last-child) {
  margin-bottom: 0;
}

/* 失败标记行（重启后恢复重试入口的占位）：错误色弱底 + 图标 + 文案 */
.row__failed-marker {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border: 1px solid var(--error-soft);
  border-radius: var(--radius);
  background: var(--error-soft);
  color: var(--error);
  font-size: 13px;
  max-width: var(--msg-max-width);
}
.row__failed-marker__text {
  word-break: break-word;
}

/* 思考被截断提示条（思考吃光 max_tokens 上限、无正文）：警告色弱底 + 图标 + 文案 */
.row__truncated-tip {
  display: inline-flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 12px;
  border: 1px solid var(--warning-soft);
  border-radius: var(--radius);
  background: var(--warning-soft);
  color: var(--text-2);
  font-size: 13px;
  line-height: 1.5;
  max-width: var(--msg-max-width);
}
.row__truncated-tip__text {
  word-break: break-word;
}

/* 首个 block 到达前的占位（正在思考… + 计时）：让「等模型」这段空白有明确的活动感 */
.row__waiting {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 3px 6px;
  font-size: 13px;
  color: var(--text-2);
}
.row__waiting-icon {
  color: var(--primary);
  animation: row-waiting-spin 1s linear infinite;
}
@keyframes row-waiting-spin {
  to {
    transform: rotate(360deg);
  }
}
.row__waiting-time {
  font-size: 11px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}
@media (prefers-reduced-motion: reduce) {
  .row__waiting-icon {
    animation: none;
  }
}

/*
 * 悬停操作条由 MessageActions 渲染：绝对定位贴 .row 底部 4px，落在
 * .row 的 padding-bottom 预留区内（不参与流内高度，不影响气泡居中）；hover 整行显现。
 */
.row:hover :deep(.msg-actions) {
  opacity: 1;
  pointer-events: auto;
}
/* 最新一条助手回复：操作条常驻（略降透明度），不必先 hover 才能发现复制/重新生成 */
.row--latest.row--assistant :deep(.msg-actions) {
  opacity: 0.85;
  pointer-events: auto;
}
.row--latest.row--assistant:hover :deep(.msg-actions) {
  opacity: 1;
}
/* 过程行（仅工具/思考）：不需要悬停操作条，底部留白压到 12px，
 * 让 agent 内部步骤紧贴最终回答。复制入口在工具卡自身头部。 */
.row--process {
  padding-bottom: 12px;
}
.row--process :deep(.msg-actions) {
  display: none;
}

/* ===== toolResult 卡片（结构与工具调用卡片一致） ===== */
.tool-result {
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-soft);
  overflow: hidden;
  max-width: var(--msg-max-width);
  width: fit-content;
  min-width: 200px;
}
.tool-result--error {
  border-color: var(--error-soft);
}
.tool-result__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 10px;
}
.tool-result__head-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.tool-result__head--clickable {
  cursor: pointer;
}
.tool-result__head--clickable:hover {
  background: var(--hover-bg);
}
.tool-result__title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
/* 结果摘要：收起时也可见的一行「工具干了什么」文案 */
.tool-result__summary {
  font-size: 12px;
  line-height: 1.4;
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.tool-result__summary--success {
  color: var(--success);
}
.tool-result__summary--error {
  color: var(--error);
}
.tool-result__name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-1);
  font-family: 'SF Mono', 'Fira Code', ui-monospace, monospace;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tool-result__extra {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
.tool-result__chevron {
  color: var(--text-3);
}
.tool-result__body {
  border-top: 1px solid var(--border-soft);
  background: var(--code-bg);
  max-height: 400px;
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
.tool-result__body--collapsed {
  max-height: 0;
  padding-top: 0;
  padding-bottom: 0;
  border-top-color: transparent;
  overflow: hidden;
}
/* 结果代码块（markstream 渲染）：字号与卡片一致，宽度不超出卡片。
   纯文本（pre 渲染）结果保持自动换行，等价原 NCode 的 word-wrap。 */
.tool-result__markdown {
  font-size: 12px;
  max-width: 100%;
}
.tool-result__markdown :deep(pre) {
  white-space: pre-wrap;
  word-break: break-word;
}
.tool-result__empty {
  padding: 10px 12px;
  font-size: 12px;
  color: var(--text-3);
  font-style: italic;
}
</style>
