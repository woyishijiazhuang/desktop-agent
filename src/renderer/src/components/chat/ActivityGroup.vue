<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { NIcon } from 'naive-ui'
import {
  BulbOutline,
  CheckmarkCircleOutline,
  ChevronDownOutline,
  ChevronUpOutline,
  CloseCircleOutline,
  HelpCircleOutline,
  SyncOutline
} from '@vicons/ionicons5'
import type { ToolResultMessage } from '@earendil-works/pi-ai'
import type { ToolStatus } from '@renderer/store/useChatStore'
import { useChatStore } from '@renderer/store/useChatStore'
import { summarizeToolArgs } from '@renderer/utils/toolResult'
import { formatDuration } from '@renderer/utils/duration'
import { useNowTicker } from '@renderer/composables/useNowTicker'
import { useStickToBottomPause } from '@renderer/composables/useStickToBottomPause'
import ToolCallCard from './ToolCallCard.vue'
import MessageActions from './MessageActions.vue'
import { initialFold, isLiveError, nextFold, type FoldState } from './toolCardFold'
import { thinkingKey } from './thinkingKey'
import type { ProcessItem } from './processTypes'

/**
 * 工作摘要组（简约模式的核心）：把一轮里连续的「思考 + 工具调用」收成一条工作条。
 *
 * 设计依据（渐进式披露，对齐 Claude Code / Cursor / Trae 的做法）：
 * - 过程折叠、结果不折叠：正文回答永远直接展示，只有中间步骤进折叠区；
 * - 折叠态也必须有实时反馈：运行中图标转圈、完成步数递增、当前动作文案、秒级计时、
 *   底部 2px 流光条 —— 这是「简约但不显得 AI 没干活」的关键；
 * - 失败不折叠：任一步失败则默认展开并标红，避免把异常藏进摘要里；
 * - 完成后收成一行「N 步 · 用时 Xs」，展开仍能逐条看到参数与结果（二级披露）。
 */
const props = defineProps<{
  items: ProcessItem[]
  /** 工具调用 → 执行状态（key 为 toolCallId），来自 chatStore.toolStatus */
  statuses: Record<string, ToolStatus>
  /** 工具调用 → 匹配到的 toolResult（展开时展示结果用） */
  results?: Map<string, ToolResultMessage>
  /** 该组位于正在流式输出的末条消息：思考行显示「思考中…」 */
  live?: boolean
  /** 组内最后一条消息的时间（HH:mm）；仅 MessageList 的跨消息工作条传入 */
  time?: string
  /** 组内可复制文本（过渡说明）；为空时操作条只显示时间 */
  copyText?: string
  /** 是否渲染悬停操作条：单条消息内的聚合不需要，由外层 .row 统一提供 */
  showActions?: boolean
}>()

const pauseStick = useStickToBottomPause()
const chatStore = useChatStore()

const toolItems = computed(() =>
  props.items.filter((i): i is Extract<ProcessItem, { kind: 'tool' }> => i.kind === 'tool')
)
const totalSteps = computed(() => toolItems.value.length)

/** 各状态计数：pending 是等用户确认，running 是真正在跑，两者都算「未完成」。 */
const runningCount = computed(
  () => toolItems.value.filter((i) => props.statuses[i.call.id]?.status === 'running').length
)
const pendingCount = computed(
  () => toolItems.value.filter((i) => props.statuses[i.call.id]?.status === 'pending').length
)
const errorCount = computed(
  () => toolItems.value.filter((i) => props.statuses[i.call.id]?.status === 'error').length
)
/** 有明确终态的步数（完成 / 失败）：标题里的「3/6」。 */
const settledCount = computed(
  () =>
    toolItems.value.filter((i) => {
      const s = props.statuses[i.call.id]?.status
      return s === 'completed' || s === 'error'
    }).length
)

/** 是否仍在工作（含等待确认）：决定组头的活动指示与默认展开。 */
const active = computed(() => runningCount.value > 0 || pendingCount.value > 0)
const hasError = computed(() => errorCount.value > 0)

/** 组内最早开始 / 最晚结束（历史消息无时间戳则为 null，不显示耗时）。 */
const timeRange = computed<{ from: number; to: number | null } | null>(() => {
  let from = Number.POSITIVE_INFINITY
  let to: number | null = null
  for (const i of toolItems.value) {
    const s = props.statuses[i.call.id]
    if (!s?.startedAt) continue
    from = Math.min(from, s.startedAt)
    if (s.endedAt && s.endedAt > (to ?? 0)) to = s.endedAt
  }
  if (!Number.isFinite(from)) return null
  return { from, to }
})

const now = useNowTicker(() => active.value)

/** 总耗时：运行中实时增长（即便前一步已有 endedAt），结束后固定。 */
const durationText = computed(() => {
  const r = timeRange.value
  if (!r) return ''
  // 不能用 `r.to ?? now`：组里第一步结束后 to 就非空，后续步还在跑时耗时会停住
  const end = active.value ? now.value : r.to
  if (end === null) return ''
  return formatDuration(Math.max(0, end - r.from))
})

/** 当前动作（运行 / 等待确认的最后一步）：让折叠态也能看到「此刻在做什么」。
 *  前缀（等待确认 / 正在执行）由组头的状态与图标承担，这里只放动作本身。 */
const currentAction = computed(() => {
  if (!active.value) return ''
  const pending = toolItems.value.find((i) => props.statuses[i.call.id]?.status === 'pending')
  if (pending) return describeStep(pending.call)
  for (let i = toolItems.value.length - 1; i >= 0; i--) {
    const item = toolItems.value[i]
    if (props.statuses[item.call.id]?.status === 'running') return describeStep(item.call)
  }
  return ''
})

/** 一步的「人话」描述：模型给了 reason 就用它，否则退回参数摘要。 */
function describeStep(call: { name: string; arguments?: Record<string, unknown> }): string {
  const reason = call.arguments?.reason
  if (typeof reason === 'string' && reason.trim()) return reason.trim()
  return summarizeToolArgs(call.name, call.arguments ?? {})
}

/** 组头文案：运行中报进度，完成后报总量 + 耗时/失败（失败数只在一处出现，不再重复标注）。 */
const headText = computed(() => {
  if (pendingCount.value > 0 && runningCount.value === 0) {
    return `等待确认 · ${pendingCount.value} 步`
  }
  if (active.value) {
    return `正在工作 ${settledCount.value}/${totalSteps.value} 步`
  }
  if (hasError.value) {
    return errorCount.value === totalSteps.value
      ? `${totalSteps.value} 步失败`
      : `${totalSteps.value} 步操作 · ${errorCount.value} 步失败`
  }
  return `${totalSteps.value} 步操作`
})

/**
 * 是否显示组头：只有多步才需要这条工作条作为锚点。
 * 单步时组头与该行信息完全重复（「等待确认 · 1 步」+ 同一句动作），行内图标与耗时
 * 已经足够说明状态，因此不再额外加一行。
 */
const showHead = computed(() => totalSteps.value > 1)

const headIcon = computed(() => {
  if (pendingCount.value > 0 && runningCount.value === 0) return HelpCircleOutline
  if (active.value) return SyncOutline
  if (hasError.value) return CloseCircleOutline
  return CheckmarkCircleOutline
})

const headIconColor = computed(() => {
  if (pendingCount.value > 0 && runningCount.value === 0) return 'var(--warning)'
  if (active.value) return 'var(--primary)'
  if (hasError.value) return 'var(--error)'
  return 'var(--success)'
})

const spinning = computed(() => runningCount.value > 0)

/**
 * 展开状态与工具卡片共用同一套规则（见 toolCardFold.ts），不再各写一份：
 * 运行中自动展开、结束收回「自动展开的那次」、用户点过以用户为准。
 *
 * 失败也走同一条判据（isLiveError）：只有**本轮**失败才自动展开。此前这里是「任一失败
 * 就展开（含历史会话）」，结果是简约模式一进历史会话就把每一轮失败组摊开，而同一个失败
 * 在详细模式里是收起的——同一个异常两种模式两种可见性，且历史越久越吵。
 * 失败信号不因此丢失：组头仍标红「N 步操作 · M 步失败」，组内每行仍有红色「失败」。
 */
const fold = ref<FoldState>(initialFold())
const expanded = computed(() => fold.value.expanded)
/** 折叠区是否可展开：有过程项即可（单步也允许看参数与结果）。 */
const canExpand = computed(() => props.items.length > 0)

/** 组内是否有「本轮」失败的步骤（判据与工具卡片完全一致，见 isLiveError）。 */
const liveError = computed(() =>
  toolItems.value.some((i) =>
    isLiveError(props.statuses[i.call.id], chatStore.turnStartedAt, chatStore.isBusy)
  )
)

// 本轮失败：展开；本轮结束（liveError 转 false）：收回——与卡片一致，结束的一轮不留张开的组
watch(
  liveError,
  (on) => {
    fold.value = nextFold(fold.value, on ? { type: 'error-live' } : { type: 'turn-idle' })
  },
  { immediate: true }
)

watch(
  active,
  (on, prev) => {
    if (on) {
      // immediate 时 prev 为 undefined：挂载即运行中（流式进行中切回会话）也要展开
      fold.value = nextFold(fold.value, { type: 'stream' })
      return
    }
    // 结束：只收回自动展开；本轮有失败时留给 liveError 的 watcher（本轮真正结束时再收）
    if (prev && !liveError.value) fold.value = nextFold(fold.value, { type: 'turn-idle' })
  },
  { immediate: true }
)

function toggle(): void {
  // 切换前解除粘底：展开高度变化不应被当作流式增长而强制滚底
  pauseStick?.()
  fold.value = nextFold(fold.value, { type: 'toggle', canExpand: canExpand.value })
}

/**
 * 思考行的展开集合（同一条消息里可能有多段思考）。
 * 键由 thinkingKey.ts 统一生成：只认「下标 + 首字」，不认长度 —— 长度（或比当前文本
 * 还长的前缀）进键会让流式思考每来一个 token 就把刚点开的行关掉，用户看到的就是
 * 「点开闪一下又关闭」。
 *
 * 展开态是「钉住」语义：用户点开后，流式增长 / 思考结束 / 工具开始都不会自动收起它，
 * 只有再点一次才关。这与工具卡片的规则一致（用户点过以用户为准）。
 */
const openThinking = ref<Set<string>>(new Set())
function toggleThinking(index: number): void {
  pauseStick?.()
  const key = thinkingKey(props.items, index)
  const next = new Set(openThinking.value)
  if (next.has(key)) next.delete(key)
  else next.add(key)
  openThinking.value = next
}

/** 展开中的思考正文 DOM（按下标存）：只有「思考中」那段需要自动滚底。 */
const thinkBodyEls = new Map<number, HTMLElement>()
function setThinkBodyEl(index: number, el: unknown): void {
  if (el instanceof HTMLElement) thinkBodyEls.set(index, el)
  else thinkBodyEls.delete(index)
}

/** 流式期间只有最后一项是「思考中」（与模板里的 live 判定同一条件）。 */
const liveThinkingIndex = computed(() => {
  if (!props.live || props.items.length === 0) return -1
  const i = props.items.length - 1
  return props.items[i]?.kind === 'thinking' ? i : -1
})

/**
 * 打开着的「思考中」正文跟随流式增长滚到底。
 * 用户点开是为了看最新推理，停在开头等于白点；正文有 max-height: 240px，
 * 不跟随的话每来一句话都要手动往下拖。
 */
watch(
  () => {
    const i = liveThinkingIndex.value
    if (i < 0) return 0
    const item = props.items[i]
    return item?.kind === 'thinking' ? item.text.length : 0
  },
  () => {
    const i = liveThinkingIndex.value
    if (i < 0) return
    void nextTick(() => {
      const el = thinkBodyEls.get(i)
      if (el) el.scrollTop = el.scrollHeight
    })
  }
)
</script>

<template>
  <div
    class="activity"
    :class="{
      'activity--active': active,
      'activity--error': hasError,
      'activity--with-actions': showActions,
      'activity--indented': showHead
    }"
  >
    <button
      v-if="showHead"
      type="button"
      class="activity__head"
      :class="{ 'activity__head--clickable': true }"
      :aria-expanded="expanded"
      @click="toggle"
    >
      <NIcon
        :size="14"
        :color="headIconColor"
        class="activity__icon"
        :class="{ 'activity__icon--spin': spinning }"
      >
        <component :is="headIcon" />
      </NIcon>
      <span class="activity__title">{{ headText }}</span>
      <span v-if="currentAction" class="activity__current">{{ currentAction }}</span>
      <span v-if="durationText" class="activity__duration">{{ durationText }}</span>
      <NIcon class="activity__chevron" :size="13">
        <ChevronUpOutline v-if="expanded" />
        <ChevronDownOutline v-else />
      </NIcon>
    </button>

    <!-- 运行中的不确定进度：2px 流光条，替代整卡闪动（极轻，不抢正文） -->
    <div v-if="active && showHead" class="activity__bar"><i class="activity__bar-sweep" /></div>

    <div
      v-show="expanded || !showHead"
      class="activity__body"
      :class="{ 'activity__body--flat': !showHead }"
    >
      <!-- key 用工具调用 id（不是数组下标）：思考块从空到有字时会被 contentToProcessItems 补进来，
         下标会整体后移，用下标做 key 会让「上一张工具卡的展开状态」落到另一张卡上 -->
      <template
        v-for="(item, i) in items"
        :key="item.kind === 'tool' && item.call.id ? item.call.id : `x${i}`"
      >
        <div v-if="item.kind === 'thinking'" class="activity__think">
          <button
            type="button"
            class="activity__row activity__row--think"
            :aria-expanded="openThinking.has(thinkingKey(items, i))"
            @click="toggleThinking(i)"
          >
            <NIcon
              :size="13"
              class="activity__think-icon"
              :class="{ 'activity__icon--spin': live && i === items.length - 1 }"
            >
              <SyncOutline v-if="live && i === items.length - 1" />
              <BulbOutline v-else />
            </NIcon>
            <span class="activity__think-label">
              {{ live && i === items.length - 1 ? '思考中…' : '思考过程' }}
            </span>
            <span class="activity__think-meta">{{ item.text.length }} 字</span>
            <NIcon class="activity__chevron" :size="12">
              <ChevronUpOutline v-if="openThinking.has(thinkingKey(items, i))" />
              <ChevronDownOutline v-else />
            </NIcon>
          </button>
          <div
            v-if="openThinking.has(thinkingKey(items, i))"
            :ref="(el) => setThinkBodyEl(i, el)"
            class="activity__think-body"
          >
            {{ item.text }}
          </div>
        </div>
        <ToolCallCard
          v-else-if="item.kind === 'tool'"
          :tool-call="item.call"
          :status="statuses[item.call.id]"
          :result="results?.get(item.call.id)"
          compact
        />
        <!-- 过程里的过渡说明（「我先看一下目录」这类）：属于过程，收在展开区里 -->
        <div v-else class="activity__note" :title="item.text">{{ item.text }}</div>
      </template>
    </div>

    <!-- 跨消息工作条也有与消息行一致的悬停操作条；组内没有可复制文本时只显示时间 -->
    <MessageActions
      v-if="showActions"
      :time="time"
      :copy-text="copyText"
      copy-label="过程"
      :copyable="!!copyText && copyText.trim().length > 0"
    />
  </div>
</template>

<style scoped>
.activity {
  /* 与消息内容等宽；组头一行、展开后逐条 */
  width: 100%;
  max-width: var(--msg-max-width);
  margin: 2px 0;
  /* MessageActions 以本组为定位基准（贴底部 4px） */
  position: relative;
  /* 展开区缩进：竖线位置 + 竖线自身宽度 + 竖线到内容的间距。三个值同时决定
     「展开区内容列」与「悬停操作条的左对齐」，避免两处各写一个数而错位。 */
  --activity-indent: 13px;
  --activity-rule: 1px;
  --activity-gutter: 6px;
}
/* 有组头 → 展开区带缩进 → 操作条跟随内容列（而不是贴工作条外缘） */
.activity--indented {
  --msg-actions-offset: calc(
    var(--activity-indent) + var(--activity-rule) + var(--activity-gutter)
  );
}
/* 需要悬停操作条时，为它预留出底部空间（与 .row 的 padding-bottom 同义） */
.activity--with-actions {
  /* 简约模式：过程条与最终回答更近（6 + margin 2 = 8px）；操作条交给最终回答 */
  padding-bottom: 6px;
}
.activity--with-actions :deep(.msg-actions) {
  display: none;
}
.activity:hover :deep(.msg-actions) {
  opacity: 1;
  pointer-events: auto;
}
/* 组头：一行紧凑的工作条。整行可点（展开/收起） */
.activity__head {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 3px 6px;
  border: none;
  border-radius: 6px;
  background: transparent;
  font: inherit;
  text-align: left;
  color: var(--text-2);
  cursor: pointer;
  transition: background 0.12s ease;
}
.activity__head:hover {
  background: var(--hover-bg);
}
.activity__icon {
  flex-shrink: 0;
}
.activity__icon--spin {
  animation: activity-spin 1s linear infinite;
}
@keyframes activity-spin {
  to {
    transform: rotate(360deg);
  }
}
.activity__title {
  flex-shrink: 0;
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-1);
  font-variant-numeric: tabular-nums;
}
/* 失败组收起后，组头这一行文字是唯一的失败信号（组内红色「失败」被折起来了）：
 * 与红色图标一起标红，避免「3 步失败」看起来像普通统计。运行中不标红——
 * 那时文案是「正在工作 2/4 步」，红色会误读成已经失败。 */
.activity--error:not(.activity--active) .activity__title {
  color: var(--error);
}
/* 当前动作：运行中不断变化的那一段文字，是「它真的在干活」的直接证据 */
.activity__current {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  color: var(--text-3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.activity__duration {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}
.activity__chevron {
  flex-shrink: 0;
  color: var(--text-3);
}
/* 运行中的 2px 流光：只在组头下方，不占布局高度 */
.activity__bar {
  position: relative;
  height: 2px;
  margin: 0 6px;
  border-radius: 999px;
  overflow: hidden;
  background: color-mix(in srgb, var(--primary) 10%, transparent);
}
.activity__bar-sweep {
  position: absolute;
  inset: 0;
  background: linear-gradient(
    100deg,
    transparent 0%,
    color-mix(in srgb, var(--primary) 55%, transparent) 45%,
    transparent 90%
  );
  animation: activity-sweep 1.6s cubic-bezier(0.22, 1, 0.36, 1) infinite;
}
@keyframes activity-sweep {
  0% {
    transform: translateX(-100%);
    opacity: 0;
  }
  15% {
    opacity: 1;
  }
  100% {
    transform: translateX(100%);
    opacity: 0;
  }
}
@media (prefers-reduced-motion: reduce) {
  .activity__icon--spin,
  .activity__bar-sweep {
    animation: none;
  }
  .activity__bar-sweep {
    opacity: 0;
  }
}
/* 展开区：左侧一条细线把「过程」与正文区分开（Claude 的做法），不再套大卡片 */
.activity__body {
  margin: 2px 0 2px var(--activity-indent);
  padding-left: var(--activity-gutter);
  border-left: var(--activity-rule) solid var(--border-soft);
  display: flex;
  flex-direction: column;
  gap: 1px;
}
/* 单步且成功：没有组头可对齐，取消缩进与竖线，直接作为一行工具行呈现 */
.activity__body--flat {
  margin: 0;
  padding-left: 0;
  border-left: none;
}
/* 思考行：与工具行同构，但用弱色、可展开全文 */
.activity__row {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 2px 6px;
  border: none;
  border-radius: 6px;
  background: transparent;
  font: inherit;
  text-align: left;
  cursor: pointer;
  transition: background 0.12s ease;
}
.activity__row:hover {
  background: var(--hover-bg);
}
.activity__think-icon {
  color: var(--primary);
  flex-shrink: 0;
}
.activity__think-label {
  flex-shrink: 0;
  font-size: 12.5px;
  color: var(--text-2);
}
.activity__think-meta {
  flex: 1;
  min-width: 0;
  font-size: 11px;
  color: var(--text-3);
}
.activity__think-body {
  /* 与工具行展开区同一套对齐：margin 12px + 2px 竖线 → 竖线中心 13px，
     落在思考行图标的中心（6 padding + 13/2 = 12.5px）上；正文列 24px 与「思考过程」文字列齐平 */
  margin: 2px 0 4px 12px;
  padding: 8px 10px;
  border-left: 2px solid var(--primary-soft);
  border-radius: 0 6px 6px 0;
  background: var(--bg-soft);
  max-height: 240px;
  overflow: auto;
  font-family: 'SF Mono', 'Fira Code', ui-monospace, monospace;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-2);
  white-space: pre-wrap;
  word-break: break-word;
  user-select: text;
}
/* 过程里的过渡说明：一行弱色文字，过长省略（悬停看全文），不再占用正文位置 */
.activity__note {
  padding: 2px 6px;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--text-2);
  /* 展开后要能读到全文：原来 nowrap 单行省略，正文被挤成一行、只能靠 title 悬停看。
     限 3 行是防止某一步甩出一大段说明把工作条撑成正文；更长内容仍在 title 里有全文。 */
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  user-select: text;
}
</style>
