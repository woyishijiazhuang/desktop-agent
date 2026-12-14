<script setup lang="ts">
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
  type ComponentPublicInstance
} from 'vue'
import { NIcon, NScrollbar } from 'naive-ui'
import { ChevronDownOutline } from '@vicons/ionicons5'
import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type { ToolResultMessage } from '@earendil-works/pi-ai'
import MessageItem from './MessageItem.vue'
import ActivityGroup from './ActivityGroup.vue'
import WaitingRow from './WaitingRow.vue'
import SessionOutline from './SessionOutline.vue'
import CompressDivider from './CompressDivider.vue'
import SessionFilesCard from './SessionFilesCard.vue'
import WelcomeView from './WelcomeView.vue'
import { contentToProcessItems, type OutlineItem, type ProcessItem } from './processTypes'
import { isFoldableContent } from './processGrouping'
import { extractUserText } from '@renderer/utils/messageText'
import { extractMessageText } from '@shared/message-text'
import { useStableMessageKeys } from '@renderer/composables/useStableMessageKeys'
import { provideStickToBottomPause } from '@renderer/composables/useStickToBottomPause'
import { useChatStore } from '@renderer/store/useChatStore'
import { useFileHistoryStore } from '@renderer/store/useFileHistoryStore'
import { useSettingsStore } from '@renderer/store/useSettingsStore'
import { useWindowStore } from '@renderer/store/useWindowStore'
import { indexTurnArtifacts } from './turnArtifacts'
import { decideStick } from './stickDecision'
import type { RevertTarget } from '@renderer/store/useFileHistoryStore'

const props = defineProps<{
  messages: AgentMessage[]
  isBusy: boolean
  /** 当前会话 id（欢迎页 AI 建议生成 / 用量记录用；临时会话可能为 null）。 */
  sessionId?: string | null
  /** 压缩分界：最后一个被压缩的消息 DB id（非空时在其后渲染分界卡片）。 */
  compressLastIndex?: number | null
  /** 压缩摘要全文（分界卡片展开时展示）。 */
  compressSummary?: string | null
}>()
const emit = defineEmits<{ send: [text: string]; regenerate: [] }>()
const chatStore = useChatStore()
const settingsStore = useSettingsStore()

/**
 * 「消息行」选择器：普通消息行的根是 `.row`，简约模式的工作条是 `.message-list__turn`，
 * 两者都带 `data-mid`。滚动锚点、提问导航跳转、搜索定位全靠它找行——
 * 只写 `.row[data-mid]` 会让简约模式下命中被折叠的中间步时静默失效。
 */
const MID_ROWS = '.row[data-mid], .message-list__turn[data-mid]'
function midRowSelector(mid: number | string): string {
  return `.row[data-mid="${mid}"], .message-list__turn[data-mid="${mid}"]`
}

// 文件撤销状态：进入会话时拉取该会话的文件变更全量（工具卡片撤销按钮的状态源）；
// 之后的增量经 agentEvent.onFileChanges 推送合并，跨重启状态仍准确。
const fileHistoryStore = useFileHistoryStore()
watch(
  () => props.sessionId,
  (id) => {
    if (id) void fileHistoryStore.ensureSessionLoaded(id)
  },
  { immediate: true }
)

const keyed = useStableMessageKeys(() => props.messages)

interface LayoutItem {
  kind: 'message'
  id: string
  message: AgentMessage
  /** 工具调用 → 匹配到的 toolResult（仅 assistant 消息携带），供 ToolCallCard 合并展示 */
  matchedToolResults?: Map<string, ToolResultMessage>
  /**
   * 压缩分界（compressLastIndex）是否落在本条：
   * 本条自身 id 即分界，或本条消费了 id 为分界的合并 toolResult。
   * 供模板在该条之后渲染 CompressDivider——分界消息若是 toolResult 且已并入工具卡，
   * 不再独立成行，必须挂到宿主管道之后，否则分界卡永远不出现。
   */
  isCompressBoundary?: boolean
}

/**
 * 简约模式下的「一轮工作」：把同一次提问里连续的中间步骤（思考 / 工具调用 / 过程说明）
 * 聚合成一条工作条，而不是每步各占一张卡 / 一行散落。结论（末条 assistant 的正文）
 * 与产物仍按消息渲染，不参与折叠。
 */
interface LayoutTurn {
  kind: 'turn'
  id: string
  items: ProcessItem[]
  matchedToolResults: Map<string, ToolResultMessage>
  isCompressBoundary: boolean
  /** 组内最后一条消息的 DB id（data-mid，搜索定位落在本组时用） */
  anchorId: number | null
  /** 组内最后一条消息的时间（HH:mm），供工作条的悬停操作条展示 */
  time: string
  /** 组内所有过渡说明拼接（工作条复制内容）；为空时操作条只显示时间 */
  copyText: string
}

/** 时间戳 → HH:mm（工作条操作条用，与消息行的时间格式一致）。 */
function hhmm(ts?: number): string {
  if (!ts) return ''
  const d = new Date(ts)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

type LayoutRow = LayoutItem | LayoutTurn

/**
 * 把 toolResult 消息合并进对应的工具调用卡片（ChatGPT 风格：一次工具调用 = 一张卡）。
 * 按 toolCallId 匹配；被合并进卡片的 toolResult 不再单独成行。
 * 分页边界可能把 toolCall（前一页）与 toolResult（本页）拆开，此时 toolResult 找不到
 * 调用卡片，仍保留为独立的「孤儿结果卡」兜底展示。
 *
 * 简约模式（compact）下再做一次折叠：把「不是本轮结尾、且不产生文件改动/产物」的
 * assistant 消息收进工作条。这样既不会弄丢产物卡与撤销入口，又让一轮十几步读文件/
 * 跑命令不再刷屏。
 */
/**
 * 消息行对象缓存：键是消息对象本身。
 * 流式期间 store 只替换末条消息对象，其余消息引用不变——命中缓存直接复用行对象，
 * 下游 MessageItem 的 `message` prop 引用稳定，就不会每 token 跟着重渲染一遍。
 * 缓存命中仍校验签名（role / toolCall id 序列 / 合并结果 / 分界标记），
 * 任何结构变化都会重建行，不会把旧结构贴在新内容上。
 */
const rowCache = new WeakMap<object, { sig: string; row: LayoutItem }>()

/** 行结构签名：只含「决定行结构」的字段，不含正文文本（正文由 message 引用自行更新）。 */
function rowSig(
  message: AgentMessage,
  matched: Map<string, ToolResultMessage> | undefined,
  isBoundary: boolean
): string {
  const m = message as { role?: string; id?: number; content?: unknown }
  let sig = `${m.role ?? ''}|${m.id ?? ''}|${isBoundary ? 1 : 0}`
  if (Array.isArray(m.content)) {
    for (const b of m.content as { type?: string; id?: string }[]) {
      if (b.type === 'toolCall') sig += `|c${b.id ?? ''}`
    }
  }
  if (matched) for (const k of matched.keys()) sig += `|r${k}`
  return sig
}

function cachedRow(
  message: AgentMessage,
  itemId: string,
  matched: Map<string, ToolResultMessage> | undefined,
  isBoundary: boolean
): LayoutItem {
  const key = message as object
  const sig = rowSig(message, matched, isBoundary)
  const hit = rowCache.get(key)
  if (hit && hit.sig === sig) return hit.row
  const row: LayoutItem = {
    kind: 'message',
    id: itemId,
    message,
    matchedToolResults: matched,
    isCompressBoundary: isBoundary
  }
  rowCache.set(key, { sig, row })
  return row
}

/**
 * 「每条消息一行」的原始布局（未做简约模式折叠）。
 * 产物按轮聚合（turnArtifacts）必须基于这一层：简约模式会把中间步骤收进工作条，
 * 那些行在 layout 里已不存在，但它们的写文件记录仍属于本轮产物。
 */
const messageRows = computed<LayoutItem[]>(() => {
  const resultByCall = new Map<string, ToolResultMessage>()
  for (const item of keyed.value) {
    const m = item.message as { role?: string }
    if (m.role === 'toolResult') {
      const t = m as ToolResultMessage
      if (t.toolCallId) resultByCall.set(t.toolCallId, t)
    }
  }
  const consumed = new Set<string>()
  const boundary = props.compressLastIndex
  const out: LayoutItem[] = []
  for (const item of keyed.value) {
    const m = item.message as { role?: string; content?: unknown; id?: number }
    if (m.role === 'assistant') {
      const content = m.content
      const calls = Array.isArray(content)
        ? (content as { type?: string; id?: string }[]).filter((b) => b.type === 'toolCall')
        : []
      const matched = new Map<string, ToolResultMessage>()
      for (const c of calls) {
        const callId = c.id
        const res = callId ? resultByCall.get(callId) : undefined
        if (callId && res) {
          matched.set(callId, res)
          consumed.add(callId)
        }
      }
      // 分界消息若被并入本条（boundary 是 toolResult），同样由本条承接分界标记
      let mergedBoundary = false
      if (boundary != null) {
        for (const res of matched.values()) {
          if ((res as { id?: number }).id === boundary) {
            mergedBoundary = true
            break
          }
        }
      }
      // 无匹配结果时传 undefined（保持 prop 引用稳定），再由 cachedRow 复用行对象：
      // 流式期间只有末条消息会重建，其余行引用不变，下游不会每帧重渲染。
      out.push(
        cachedRow(
          item.message,
          item.id,
          matched.size > 0 ? matched : undefined,
          m.id === boundary || mergedBoundary
        )
      )
    } else if (m.role === 'toolResult' && consumed.has((m as ToolResultMessage).toolCallId)) {
      // 结果已并入对应工具卡，跳过独立渲染
      continue
    } else {
      out.push(cachedRow(item.message, item.id, undefined, m.id === boundary))
    }
  }
  return out
})

const windowStore = useWindowStore()

/**
 * 本轮产物：只在轮尾 assistant 行展示一次（见 turnArtifacts.ts 的说明）。
 * 数据源是文件变更记录（write_file/edit_file 一定有路径）+ 回复里的 file:// 链接，
 * 与 MessageBox 原先的单条统计同一口径，但聚合范围扩到「整轮」并去掉同轮重复。
 */
const turnArtifacts = computed(() =>
  indexTurnArtifacts(
    messageRows.value.map((r) => ({
      id: r.id,
      message: r.message as { role?: string; content?: unknown }
    })),
    {
      workdir: windowStore.state.workdir,
      changePath: (callId) => fileHistoryStore.getItem(props.sessionId, callId)?.path
    }
  )
)

const layout = computed<LayoutRow[]>(() => {
  const out = messageRows.value
  if (settingsStore.chatDisplayMode !== 'compact') return out

  const rows: LayoutRow[] = []
  let turn: LayoutTurn | null = null
  const flush = (): void => {
    if (!turn) return
    rows.push(turn)
    turn = null
  }
  for (let i = 0; i < out.length; i++) {
    const item = out[i]
    if (isFoldableStep(out, i)) {
      const m = item.message as { content?: unknown; id?: number }
      const items = contentToProcessItems(m.content)
      if (!turn) {
        turn = {
          kind: 'turn',
          id: `turn-${item.id}`,
          items: [],
          matchedToolResults: new Map(),
          isCompressBoundary: false,
          anchorId: null,
          time: '',
          copyText: ''
        }
      }
      turn.items.push(...items)
      if (item.matchedToolResults) {
        for (const [k, v] of item.matchedToolResults) turn.matchedToolResults.set(k, v)
      }
      turn.isCompressBoundary = turn.isCompressBoundary || !!item.isCompressBoundary
      if (m.id !== undefined) turn.anchorId = m.id
      // 时间取组内最后一条（有则覆盖，历史消息无时间戳时保留前值）
      turn.time = hhmm((item.message as { timestamp?: number }).timestamp) || turn.time
      // 可复制文本：组内被折叠消息的过渡说明（长正文不会被折进来）
      const txt = extractMessageText(m.content)
      if (txt) turn.copyText += (turn.copyText ? '\n' : '') + txt
      continue
    }
    flush()
    rows.push(item)
  }
  flush()
  return rows
})

/**
 * 某条 assistant 消息能否并入工作条（简约模式的折叠条件）。
 *
 * 「有过程、没碰文件、没产物链接」三条由 processGrouping.isFoldableContent 统一定义
 *（MessageItem 的消息内聚合用同一套）。这里只补一条**上下文**判断：其后到下一个提问
 * 之间还有 assistant，说明它不是本轮结尾——结尾那条承载结论正文与重新生成入口。
 */
function isFoldableStep(list: LayoutItem[], index: number): boolean {
  const item = list[index]
  const m = item.message as { role?: string; content?: unknown }
  if (m.role !== 'assistant') return false
  if (!isFoldableContent(m.content)) return false
  for (let j = index + 1; j < list.length; j++) {
    const role = (list[j].message as { role?: string }).role
    if (role === 'user') break
    if (role === 'assistant') return true
  }
  return false
}

/**
 * 右边缘提问导航的数据源：取本轮布局里所有 user 消息（DB id + 拍平后的首段文本）。
 * 文本只作列表摘要，完整内容仍在正文里，所以截到 80 字足够（渲染层再单行省略）。
 */
function outlineText(content: unknown): string {
  const raw = extractUserText(content).replace(/\s+/g, ' ').trim()
  if (!raw) return '（仅附件）'
  return raw.length > 80 ? `${raw.slice(0, 80)}…` : raw
}

/**
 * 提问锚点签名：只有「提问增删」会改变它。
 * 流式增量每秒改几十次 assistant 内容，但用户提问不变——下游（提问导航、回退目标）
 * 靠这个签名短路，不必跟着重算。
 */
const userAnchorSig = computed(() => {
  let sig = ''
  for (const item of keyed.value) {
    const m = item.message as { role?: string; id?: number; timestamp?: number }
    if (m.role !== 'user') continue
    sig += `${item.id}:${m.timestamp ?? 0};`
  }
  return sig
})

let outlineCache: { sig: string; items: OutlineItem[] } = { sig: '', items: [] }

const outlineItems = computed<OutlineItem[]>(() => {
  const sig = userAnchorSig.value
  if (sig === outlineCache.sig) return outlineCache.items
  const out: OutlineItem[] = []
  for (const row of layout.value) {
    if (row.kind !== 'message') continue
    const m = row.message as { role?: string; id?: number; content?: unknown }
    if (m.role !== 'user' || typeof m.id !== 'number') continue
    out.push({ mid: m.id, text: outlineText(m.content) })
  }
  outlineCache = { sig, items: out }
  return out
})

/**
 * 显示条件：只要会话里已经有提问、且消息区确实超过一屏就出现——
 * 它同时是「读到第几段」的滚动位置指示，提问只有一条（长回答）时也有定位价值
 * （点一下即回到自己的提问）。正文区不足一屏的短会话不占右边缘。
 */
const outlineVisible = computed(() => outlineItems.value.length >= 1 && scrollOverflows.value)

/**
 * 消息级「回退到此处」目标（仅 user 消息）：按消息时间戳换算该条之后最早的 applied 记录，
 * 交给 MessageItem 渲染悬停回退按钮。该条之后无改动（或已全部撤销）则不给入口。
 */
let revertCache: { key: string; map: Map<string, RevertTarget> } = { key: '', map: new Map() }

const revertTargets = computed<Map<string, RevertTarget>>(() => {
  const sid = props.sessionId
  // 依赖三项：提问增删（签名）、文件变更版本（store 自增）、会话切换。
  // 流式 token 不改变其中任何一项，因此整轮回答只算一次（原来每个 token 都要
  // 对每个提问做一次 filter+sort，一次长回答是几十万次排序）。
  const cacheKey = `${sid ?? ''}|${userAnchorSig.value}|${fileHistoryStore.version}`
  if (revertCache.key === cacheKey) return revertCache.map
  const map = new Map<string, RevertTarget>()
  if (sid) {
    const anchors: { key: string; timestamp: number }[] = []
    for (const item of keyed.value) {
      const m = item.message as { role?: string; timestamp?: number }
      if (m.role !== 'user' || !m.timestamp) continue
      anchors.push({ key: item.id, timestamp: m.timestamp })
    }
    for (const [k, v] of fileHistoryStore.resolveRevertTargets(sid, anchors)) map.set(k, v)
  }
  revertCache = { key: cacheKey, map }
  return map
})

/**
 * 「等模型」占位行是否显示：正在生成，且最后一行还是用户的提问——说明 assistant 消息
 * 尚未进入列表（第一个 block 没到）。消息一旦出现，MessageItem 内部的占位接手。
 */
const showWaitingRow = computed(() => {
  if (!props.isBusy) return false
  const rows = layout.value
  const last = rows[rows.length - 1]
  if (!last || last.kind !== 'message') return false
  return (last.message as { role?: string }).role === 'user'
})

/** 本轮的起点（最后一条 user 消息的时间戳）：等待占位的计时从这里算，跨占位切换不重头。 */
const waitingSince = computed<number | null>(() => {
  for (let i = props.messages.length - 1; i >= 0; i--) {
    const m = props.messages[i] as { role?: string; timestamp?: number }
    if (m.role === 'user') return typeof m.timestamp === 'number' ? m.timestamp : null
  }
  return null
})

/** 已压缩消息条数（id <= compressLastIndex 的已落库消息；乐观/流式中消息无 id 不计）。 */ const compressedCount =
  computed(() => {
    const boundary = props.compressLastIndex
    if (boundary == null) return 0
    return props.messages.filter((m) => {
      const id = (m as { id?: number }).id
      return id !== undefined && id <= boundary
    }).length
  })

/* ===== 手写精简「粘底」滚动 =====
 * 规则：仅当「用户处于近底部」时才跟随内容增长滚到底；用户一上滚即解除跟随，此后
 * 完全不动 scrollTop，内容异步变高（echarts / monaco / 代码高亮）由浏览器原生
 * overflow-anchor 同帧补偿（CSS 已恢复 auto），不再用 JS 补锚，从根上消除跳动。
 * 原方案显式 overflow-anchor: none + ResizeObserver 逐帧补锚，补偿与库的 scrollTop
 * 写入互相竞争且晚于浏览器原生机制，是「小距离跳动」的来源。
 */
const NEAR_BOTTOM_PX = 70
/** NScrollbar 内部的原生滚动容器。 */
const scrollRef = ref<HTMLElement | null>(null)
/** 滚动内容层（观察高度变化）。 */
const contentEl = ref<HTMLElement | null>(null)
/** 距底 <= 70px（「回到底部」按钮显隐）。 */
const isNearBottom = ref(true)
/** 滚动区是否可滚（超过一屏）：提问导航只在长会话出现，短会话不占右边缘 */
const scrollOverflows = ref(false)
/** 出现提问导航所需的最小溢出量：再多就值得给定位入口，再少一屏基本装得下。 */
const OUTLINE_MIN_OVERFLOW_PX = 160
/** 当前视口顶部所在的提问（右边缘导航高亮项）。 */
const activeOutlineMid = ref<number | null>(null)
// 切会话清空导航态：旧会话的高亮/溢出结论对新会话无意义，等新的滚动与尺寸数据重算
watch(
  () => props.sessionId,
  () => {
    activeOutlineMid.value = null
    scrollOverflows.value = false
  }
)
/** 上滚期间新增的对话消息数（「回到最新 · N」的 N；工具结果不计）。 */
const unseenCount = ref(0)
/** 是否跟随内容增长滚底。 */
let stick = false
/** 最近一次「跟随」写下的 scrollTop：判断是否真的被用户上滚（见 syncStickState）。 */
let stickTop = 0
/** 最近一次「跟随」时的 scrollHeight：内容变矮（卡片自动收起）会把 scrollTop 向下夹紧。 */
let stickHeight = 0
/** 生成结束延迟解除跟随的 rAF id。 */
let stickRaf = 0
let contentObserver: ResizeObserver | null = null

/**
 * 会话恢复后的「沉降窗口」：恢复瞬间锚点行按「占位高度」定位，延迟渲染卡片
 * （echarts / monaco / markdown）进入视口后内容高度异步变化会把锚点行顶走。
 * 原生 overflow-anchor 补偿正常阅读时的变高，但恢复这一瞬仍会漂移，需要短窗口
 * 补锚——补锚只在锚点行实际偏离目标位置时动作（原生已补偿时 delta 为 0，不冲突），
 * 用户主动滚动或窗口超时即放弃。
 */
interface SettleAnchor {
  el: HTMLElement
  anchor: { mid: number; offset: number }
  lastScrollTop: number
  until: number
}
const SETTLE_MS = 2500
let settleAnchor: SettleAnchor | null = null

/** 近底部判定（与分页/恢复逻辑同一阈值）；回到近底部即清空「新消息」计数。 */
function updateNearBottom(el: HTMLElement): void {
  isNearBottom.value = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_BOTTOM_PX
  if (isNearBottom.value) unseenCount.value = 0
}

/**
 * 视口尺寸变化后重算两个「相对视口」的判断。
 *
 * 它们原先只由内容 ResizeObserver 驱动，而窗口变高/变矮时内容高度不变、RO 不触发：
 * 窗口拉大后内容已经装得下，导航仍占着 44px 槽位；窗口拉矮后用户已离开底部，
 * 却仍被判为「贴底跟随」，下一条消息会把视口猛拉到底。
 */
function syncViewportMetrics(): void {
  const el = scrollRef.value
  if (!el) return
  scrollOverflows.value = el.scrollHeight - el.clientHeight > OUTLINE_MIN_OVERFLOW_PX
  updateNearBottom(el)
}

/**
 * 计算「当前阅读位置落在第几个提问」：取视口顶部下方最近的一条 user 行
 * （顶部留 96px 余量，避免刚滚过提问行时就开始高亮下一段）。
 * 用 rAF 合并滚动期间的重复调用。
 */
let outlineRaf = 0
function updateOutlineActive(): void {
  if (outlineRaf) return
  outlineRaf = requestAnimationFrame(() => {
    outlineRaf = 0
    const el = scrollRef.value
    if (!el) return
    const rows = el.querySelectorAll<HTMLElement>('.row--user[data-mid]')
    if (rows.length === 0) {
      activeOutlineMid.value = null
      return
    }
    const edge = el.getBoundingClientRect().top + 96
    let current = Number(rows[0].dataset.mid)
    for (const row of Array.from(rows)) {
      if (row.getBoundingClientRect().top <= edge) current = Number(row.dataset.mid)
      else break
    }
    activeOutlineMid.value = current
  })
}

/** 定位高亮：同屏只亮一处；定时器共享一个，重复定位时不叠加、卸载时能清掉。
 *  时长与 CSS 的 row--flash 动画（1.8s）对齐。 */
let flashTimer = 0
function flashRow(el: HTMLElement, row: HTMLElement): void {
  el.querySelectorAll('.row--flash').forEach((r) => r.classList.remove('row--flash'))
  row.classList.add('row--flash')
  if (flashTimer) clearTimeout(flashTimer)
  flashTimer = window.setTimeout(() => {
    flashTimer = 0
    row.classList.remove('row--flash')
  }, 1800)
}

/** 提问导航跳转：把目标提问行滚到顶部（留 24px 呼吸），并闪一下定位。 */
function jumpToOutline(mid: number): void {
  const el = scrollRef.value
  if (!el) return
  const row = el.querySelector<HTMLElement>(midRowSelector(mid))
  if (!row) return
  const offset = row.getBoundingClientRect().top - el.getBoundingClientRect().top
  const top = el.scrollTop + offset - 24
  // 先解除粘底，否则定位后内容继续增长会把视口拉回底部
  stopStick()
  settleAnchor = null
  el.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
  updateNearBottom(el)
  activeOutlineMid.value = mid
  flashRow(el, row)
}

/**
 * 滚动位置变化后同步粘底跟随状态。
 *
 * 不能简单用「距底 > 70px 就解除跟随」：内容**瞬间变高**时（工具报错卡片自动展开、
 * 长结果一次性注入），距底会在一帧内被推到 70px 之外，而此刻 scrollTop 可能还没变
 * （浏览器尚未派发滚动事件）——旧逻辑据此判定「用户上滚了」，于是彻底解除跟随，
 * 之后再怎么增长都不滚，表现为「偶发不滚动」，且越大的突变（报错卡）越容易触发。
 *
 * 现在的判据是「相对上次跟随写入位置是否明显上移」：
 * - 内容变高（scrollTop 未变小）→ 位置没退，继续跟随；
 * - 真的被用户上滚（scrollTop 比 stickTop 小一个容差以上）→ 解除；
 * - 本来就不在跟随时，靠近底部（用户自己滚回来了）→ 恢复跟随。
 * wheel / 触摸 / 键盘这些**明确的用户意图**另有监听直接解除（见 onUserScrollUp），
 * 保证内容持续增长时用户上滚不会被这里「保持跟随」的逻辑拽回去。
 */
function syncStickState(el: HTMLElement): void {
  updateNearBottom(el)
  // 判定本身是纯函数（stickDecision.ts），这里有副作用的是把新基线写回模块变量
  const next = decideStick(
    { stick, stickTop, stickHeight },
    { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, nearBottom: isNearBottom.value }
  )
  stick = next.stick
  stickTop = next.stickTop
  stickHeight = next.stickHeight
}

/**
 * 明确的用户「向上浏览」意图：滚轮上滑 / 触摸拖动 / PageUp·Home·↑。
 * 这些事件不会由内容增长产生，可直接解除跟随；交给 syncStickState 的
 * 几何判定只在没有意图信号时兜底（拖动滚动条）。
 */
function onUserScrollUp(e: Event): void {
  if (e.type === 'wheel' && (e as WheelEvent).deltaY >= 0) return
  if (e.type === 'keydown') {
    const key = (e as KeyboardEvent).key
    if (key !== 'PageUp' && key !== 'Home' && key !== 'ArrowUp') return
  }
  if (stick) stick = false
}

/** 滚动事件：近底部恢复跟随，上滚解除；沉降窗口内用户主动滚动则放弃锚定。 */
function onScroll(): void {
  const el = scrollRef.value
  if (!el) return
  syncStickState(el)
  updateOutlineActive()
  const s = settleAnchor
  if (s && s.el === el && s.lastScrollTop !== el.scrollTop) {
    // 用户在沉降窗口内主动滚动：恢复锚定交给原生 overflow-anchor，不再补锚
    settleAnchor = null
  }
}

/** 立即滚到底并开启跟随（发送消息 / 生成开始 / 点回到底部）。滚到底后必然近底，直接置位。 */
function scrollToBottom(): void {
  const el = scrollRef.value
  if (!el) return
  el.scrollTop = el.scrollHeight
  stickTop = el.scrollTop
  stickHeight = el.scrollHeight
  isNearBottom.value = true
  unseenCount.value = 0
  stick = true
}

/** 解除跟随（可展开卡片展开 / 搜索跳转定位后）。 */
function stopStick(): void {
  stick = false
}

/**
 * 沉降窗口内：把锚点行补回目标位置。窗口超时 / 锚点行不在当前加载窗口 /
 * 补锚无位移（原生锚定已接手）→ 结束沉降窗口。
 */
function trySettle(el: HTMLElement): void {
  const s = settleAnchor
  if (!s || s.el !== el) return
  if (performance.now() > s.until || !restoreScrollAnchor(el, s.anchor)) {
    settleAnchor = null
    return
  }
  const moved = Math.abs(el.scrollTop - s.lastScrollTop)
  s.lastScrollTop = el.scrollTop
  if (moved <= 1) settleAnchor = null
}

/** 开启沉降窗口：记录锚点行与窗口截止时间，内容异步变高时由 trySettle 补锚。 */
function openSettleWindow(el: HTMLElement, anchor: { mid: number; offset: number }): void {
  settleAnchor = {
    el,
    anchor,
    lastScrollTop: el.scrollTop,
    until: performance.now() + SETTLE_MS
  }
}

/**
 * 内容高度变化的实际处理：跟随中滚底；沉降窗口内补回锚点行；
 * 否则仅同步 nearBottom（原生 overflow-anchor 已同帧补偿视口）。
 *
 * 必须与 ResizeObserver 回调分开、经 rAF 调度：回调里直接写响应式状态会改变
 * 内容层宽度（长出提问导航时 padding-right 44px）→ 高度再变 → 本帧通知无法交付，
 * Chromium 报 "ResizeObserver loop completed with undelivered notifications"。
 * 同帧合并成一帧一次，循环被切断。
 */
function applyContentResize(): void {
  const el = scrollRef.value
  if (!el) return
  // 溢出量足够多才算「长会话」：提问导航只在需要定位时出现
  const overflows = el.scrollHeight - el.clientHeight > OUTLINE_MIN_OVERFLOW_PX
  if (scrollOverflows.value !== overflows) scrollOverflows.value = overflows
  updateOutlineActive()
  if (stick) {
    el.scrollTop = el.scrollHeight
    stickTop = el.scrollTop
    stickHeight = el.scrollHeight
    return
  }
  if (settleAnchor) {
    trySettle(el)
    return
  }
  updateNearBottom(el)
}

/** 内容尺寸变化的 rAF 合并调度（RO 回调只置位，不碰 DOM 与状态）。 */
let contentResizeRaf = 0
function onContentResize(): void {
  if (contentResizeRaf) return
  contentResizeRaf = requestAnimationFrame(() => {
    contentResizeRaf = 0
    applyContentResize()
  })
}

/**
 * 向可展开卡片（ToolCallCard / ReasoningBlock 等）提供「暂停粘底」入口：
 * 点击展开时先解除跟随，让卡片就地向下撑开、视口稳定，不被拉回底部。
 */
provideStickToBottomPause(stopStick)

// 生成中跟随滚底；生成结束等终态内容（markdown 重排/代码高亮）在跟随下完成，
// 再解除跟随（用户仍贴底时保持跟随）。
watch(
  () => props.isBusy,
  (busy) => {
    if (busy) {
      if (stickRaf) cancelAnimationFrame(stickRaf)
      scrollToBottom()
    } else {
      stickRaf = requestAnimationFrame(() => {
        stickRaf = requestAnimationFrame(() => {
          stickRaf = 0
          const el = scrollRef.value
          if (el) updateNearBottom(el)
          if (!isNearBottom.value) stick = false
        })
      })
    }
  },
  { immediate: true }
)

/** 回到底部按钮：空闲时平滑滚到底（到位后 onScroll 恢复跟随）；生成中即时滚底并保持跟随。 */
function onScrollToBottom(): void {
  const el = scrollRef.value
  if (!el) return
  unseenCount.value = 0
  if (props.isBusy) {
    scrollToBottom()
  } else {
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }
}

/**
 * 函数式模板 ref：vue-tsc 的 noUnusedLocals 不把静态 `ref="scrollRef"` 计为使用，
 * 改用 `:ref="setContentRef"` 表达式形式。滚动容器（scrollRef）不在模板上直接绑定：
 * NScrollbar 的模板 ref 拿到的是暴露对象（无 $el），改为在 scrollWrapRef
 * 的 DOM 树里查 .n-scrollbar-container（见 scrollWrapRef 的 watch），供滚动监听 /
 * 分页哨兵 / 搜索跳转直接操作。
 */
function setContentRef(el: Element | ComponentPublicInstance | null): void {
  contentEl.value = el instanceof HTMLElement ? el : null
}

/** 上一次 watch 记录到的「会话 + 末条消息」（区分同会话尾部新增 / 跨会话替换）。 */
let lastTail: { sessionId: string | null | undefined; message: AgentMessage | null } | null = null

// 用户发送的新消息强制滚底（即便用户正在上滚浏览历史，发送后也应跳到底部看回复）。
// assistant / toolResult 追加与流式 token 增长一律交给内容 ResizeObserver：在底部时
// 自动跟随，上滚时不打扰。flush:'post' 确保用户消息已渲染后再滚动到真实底部。
// 分页适配：向上加载 prepend 也会让 length 增长，但末条引用未变（lastTail 相同），
// 不会误触滚底，避免打断用户阅读历史。
// 跨会话适配：仅「同会话内新增 user 消息」才滚底；切换会话引起的 length 变化不滚底，
// 交给下方的 applyScrollRestore 恢复该会话的滚动锚点。
watch(
  () => props.messages.length,
  (newLen, oldLen) => {
    if (newLen <= (oldLen ?? 0)) return
    const last = props.messages[newLen - 1] as { role?: string } | undefined
    const sameSession = lastTail?.sessionId === props.sessionId
    const tailChanged = !sameSession || lastTail?.message !== last
    // 上滚浏览历史时，同会话尾部新增对话消息才计数（prepend 更早消息不算新消息）
    if (sameSession && tailChanged && !isNearBottom.value) {
      const added = props.messages
        .slice(oldLen ?? 0)
        .filter((m) => m.role === 'user' || m.role === 'assistant').length
      if (added > 0) unseenCount.value += added
    }
    lastTail = { sessionId: props.sessionId, message: last as AgentMessage | null }
    if (sameSession && last?.role === 'user') scrollToBottom()
  },
  { flush: 'post' }
)

// 切换会话：新会话的滚动位置由下方锚点恢复逻辑接管，计数清零
watch(
  () => props.sessionId,
  () => {
    unseenCount.value = 0
  }
)

/**
 * 历史分页：顶部哨兵 + IntersectionObserver 自动加载更早消息。
 * - 哨兵挂在内容顶部，root 为滚动容器，rootMargin 提前 120px 触发，上滚临近顶部即加载下一页。
 * - 用户停在底部看流式回复时哨兵不在视口内，不会触发加载（与流式不冲突）。
 * - 加载后按「距底部距离」锚定滚动位置：prepend + nextTick 后恢复 scrollTop，
 *   保证正在阅读的历史不被顶出视口。
 */
const sentinelRef = ref<HTMLElement | null>(null)
/** 包裹 NScrollbar 的普通 div：挂载后从中查找内部滚动容器（.n-scrollbar-container）。 */
const scrollWrapRef = ref<HTMLElement | null>(null)
let sentinelObserver: IntersectionObserver | null = null
let scrollListenerEl: HTMLElement | null = null

function detachScrollListener(): void {
  if (!scrollListenerEl) return
  scrollListenerEl.removeEventListener('scroll', onScroll)
  scrollListenerEl.removeEventListener('wheel', onUserScrollUp)
  scrollListenerEl.removeEventListener('touchmove', onUserScrollUp)
  scrollListenerEl.removeEventListener('keydown', onUserScrollUp)
  scrollListenerEl = null
}

/**
 * 滚动容器就绪回调：滚动区现在仅在有消息时挂载（空会话渲染 WelcomeView），
 * 首屏可能是欢迎页、发消息后滚动区才出现，因此不能用 onMounted 一次性赋值。
 * 监听 scrollWrapRef 模板 ref（挂载/卸载时自动更新），每次就绪时挂滚动监听、
 * 重建顶部哨兵观察器（滚动容器/哨兵任一重新挂载后旧 observer 已失效），
 * 并恢复该会话上次滚动锚点（无记录/正在生成则落底）。
 */
watch(
  scrollWrapRef,
  (wrap) => {
    scrollRef.value = wrap?.querySelector<HTMLElement>('.n-scrollbar-container') ?? null
    detachScrollListener()
    const el = scrollRef.value
    if (el) {
      el.addEventListener('scroll', onScroll, { passive: true })
      // 用户意图信号：内容增长不会产生这些事件，可安全地直接解除跟随
      el.addEventListener('wheel', onUserScrollUp, { passive: true })
      el.addEventListener('touchmove', onUserScrollUp, { passive: true })
      el.addEventListener('keydown', onUserScrollUp)
      scrollListenerEl = el
    }
    sentinelObserver?.disconnect()
    sentinelObserver = null
    const root = scrollRef.value
    const target = sentinelRef.value
    if (root && target) {
      sentinelObserver = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) void loadOlder()
        },
        { root, rootMargin: '120px 0px 0px 0px' }
      )
      sentinelObserver.observe(target)
    }
    // 容器（重新）挂载：优先恢复该会话上次滚动锚点；无记录/正在生成则落底
    if (root) applyScrollRestore(root)
  },
  { flush: 'post' }
)

/** 视口顶部第一条「底部未滚出视口」的消息行作为滚动锚点；offset 为该行顶部相对视口顶部的距离（可为负）。 */
function captureScrollAnchor(el: HTMLElement): { mid: number; offset: number } | null {
  const viewportTop = el.getBoundingClientRect().top
  for (const row of el.querySelectorAll<HTMLElement>(MID_ROWS)) {
    if (row.getBoundingClientRect().bottom > viewportTop) {
      const mid = Number(row.dataset.mid)
      if (Number.isFinite(mid))
        return { mid, offset: row.getBoundingClientRect().top - viewportTop }
    }
  }
  return null
}

/** 把锚点消息行恢复到「行顶 = 视口顶 + offset」；消息不在当前加载窗口时返回 false。 */
function restoreScrollAnchor(el: HTMLElement, anchor: { mid: number; offset: number }): boolean {
  const row = el.querySelector<HTMLElement>(midRowSelector(anchor.mid))
  if (!row) return false
  const viewportTop = el.getBoundingClientRect().top
  el.scrollTop += row.getBoundingClientRect().top - viewportTop - anchor.offset
  return true
}

// 观察内容元素高度：跟随中滚底，否则仅同步 nearBottom（非底部变高由原生
// overflow-anchor 同帧补偿，无需也不应再手动补锚）。
watch(
  contentEl,
  (content) => {
    contentObserver?.disconnect()
    contentObserver = null
    if (content) {
      contentObserver = new ResizeObserver(onContentResize)
      contentObserver.observe(content)
    }
  },
  { flush: 'post' }
)

/** 恢复会话滚动锚点：正在生成则落底跟随；有锚点则定位到锚点消息行；无记录/锚点不在窗口则落底。 */
function applyScrollRestore(el: HTMLElement): void {
  settleAnchor = null
  const anchor = props.sessionId ? chatStore.getSessionScroll(props.sessionId) : undefined
  if (props.isBusy || !anchor || !restoreScrollAnchor(el, anchor)) {
    el.scrollTop = el.scrollHeight
    syncStickState(el)
    return
  }
  // 恢复成功：进入沉降窗口，内容异步变高时把锚点行补回原位（原生锚定已接手时无位移、自动退出）
  openSettleWindow(el, anchor)
  syncStickState(el)
}

/** 保存当前会话的滚动锚点（须在旧内容仍挂载时调用）。 */
function saveCurrentAnchor(sessionId: string | null | undefined): void {
  const el = scrollRef.value
  if (!el || !sessionId) return
  const anchor = captureScrollAnchor(el)
  if (anchor) chatStore.saveSessionScroll(sessionId, anchor)
}

// 切走会话前（DOM 仍是旧会话内容）保存滚动锚点；切回后由 applyScrollRestore 恢复。
watch(
  () => props.sessionId,
  (_newId, oldId) => {
    if (oldId) saveCurrentAnchor(oldId)
  }
)

/**
 * 切换会话：消息整体替换后恢复该会话上次滚动锚点（无记录/正在生成则落底）。
 * 同步定位（先于浏览器绘制，无中间帧）：既不「先见中间再滑到底」，也不在旧会话
 * 贴底时被视作「内容增长」触发平滑滚底/跳变闪烁。
 */
watch(
  () => props.sessionId,
  () => {
    const el = scrollRef.value
    if (!el || props.messages.length === 0) return
    applyScrollRestore(el)
  },
  { flush: 'post' }
)

onMounted(() => window.addEventListener('resize', syncViewportMetrics))

onBeforeUnmount(() => {
  // 路由离开（如切到设置页）前保存当前会话滚动锚点，返回聊天页时可恢复
  saveCurrentAnchor(props.sessionId)
  contentObserver?.disconnect()
  contentObserver = null
  if (contentResizeRaf) cancelAnimationFrame(contentResizeRaf)
  contentResizeRaf = 0
  settleAnchor = null
  detachScrollListener()
  sentinelObserver?.disconnect()
  sentinelObserver = null
  if (stickRaf) cancelAnimationFrame(stickRaf)
  if (outlineRaf) cancelAnimationFrame(outlineRaf)
  outlineRaf = 0
  if (flashTimer) clearTimeout(flashTimer)
  flashTimer = 0
  window.removeEventListener('resize', syncViewportMetrics)
})

async function loadOlder(): Promise<void> {
  if (chatStore.loadingOlder || !chatStore.hasMore) return
  const el = scrollRef.value
  const sessionIdAtStart = props.sessionId
  // 消息行锚点（与会话恢复同策略）：加载前记录「视口顶部第一条可见消息行」。
  // 新页消息在加载后持续异步变高（markstream 节点分批渲染、Monaco 挂载），
  // 像素锚（距底距离）会随 scrollHeight 漂移导致恢复位置偏移；消息行锚点
  // 只依赖该行自身位置，不受其上下内容高度变化影响。
  const anchor = el ? captureScrollAnchor(el) : null
  // 兜底像素锚：视口内找不到带 id 的消息行时使用
  const distanceFromBottom = el ? el.scrollHeight - el.scrollTop : 0
  await chatStore.loadMoreMessages()
  await nextTick()
  // 加载期间切换了会话：锚点行已不在 DOM，恢复交给会话切换 watch（applyScrollRestore）
  if (props.sessionId !== sessionIdAtStart) return
  const el2 = scrollRef.value
  if (!el2) return
  if (anchor && restoreScrollAnchor(el2, anchor)) {
    // 新页消息异步变高同样会让锚点行漂移，进入沉降窗口补锚
    openSettleWindow(el2, anchor)
    syncStickState(el2)
    return
  }
  el2.scrollTop = el2.scrollHeight - distanceFromBottom
  syncStickState(el2)
}

/**
 * 搜索跳转定位：消费 chatStore.pendingJumpMessageId，滚动到目标消息并闪亮高亮。
 * - 在 post 渲染后按 data-mid 找到行节点，垂直居中到视口。
 * - 随后解除跟随（stick=false），避免随后的内容渲染把位置拉回底部。
 * - 高亮通过临时 class 实现，1.8s 后移除。
 */
watch(
  () => chatStore.pendingJumpMessageId,
  async (targetId) => {
    if (targetId == null) return
    await nextTick()
    const scroll = scrollRef.value
    if (!scroll) return
    // 目标消息若是被并入工具调用卡片的 toolResult（layout 不单独成行，DOM 无对应
    // .row[data-mid]），退化为锚定到包含它的助手消息行再滚动 + 高亮。
    // 简约模式下该助手消息可能被折进工作条，再退化到工作条的 anchorId。
    let anchorId = targetId
    const host = layout.value.find((it) => {
      const matched =
        it.kind === 'turn'
          ? it.matchedToolResults
          : (it.matchedToolResults as Map<string, ToolResultMessage> | undefined)
      if (!matched) return false
      if (it.kind === 'message' && (it.message as { role?: string }).role !== 'assistant')
        return false
      for (const res of matched.values()) {
        if ((res as { id?: number }).id === targetId) return true
      }
      return false
    })
    if (host) {
      anchorId =
        host.kind === 'turn'
          ? (host.anchorId ?? targetId)
          : ((host.message as { id?: number }).id ?? targetId)
    }
    const row = scroll.querySelector<HTMLElement>(midRowSelector(anchorId))
    if (row) {
      const scrollRect = scroll.getBoundingClientRect()
      const rowRect = row.getBoundingClientRect()
      const top =
        scroll.scrollTop +
        (rowRect.top - scrollRect.top) -
        scroll.clientHeight / 2 +
        row.offsetHeight / 2
      scroll.scrollTop = Math.max(0, top)
      stopStick()
      settleAnchor = null
      updateNearBottom(scroll)
      flashRow(scroll, row)
    }
    chatStore.clearPendingJump()
  },
  { flush: 'post' }
)
</script>

<template>
  <div class="message-list">
    <!-- 空会话：欢迎页（不渲染滚动容器；welcome 在 flex 容器内直接居中） -->
    <WelcomeView
      v-if="messages.length === 0"
      :is-busy="isBusy"
      :session-id="sessionId"
      @send="emit('send', $event)"
    />

    <template v-else>
      <!-- 滚动容器：naive-ui NScrollbar 接管（与应用其余区域一致：悬停显示滚动条、自带淡入淡出）。
           外层 scrollWrapRef 用于挂载后定位内部 .n-scrollbar-container（见 watch）。 -->
      <div ref="scrollWrapRef" class="message-list__scroll-wrap">
        <NScrollbar class="message-list__scroll">
          <div
            :ref="setContentRef"
            class="message-list__content"
            :class="{ 'message-list__content--outline': outlineVisible }"
          >
            <!-- 历史分页哨兵：上滚到顶部附近时自动加载更早消息（hasMore 时显示加载态） -->
            <div ref="sentinelRef" class="message-list__sentinel">
              <span v-if="chatStore.loadingOlder" class="message-list__sentinel-tip">
                加载更早的消息…
              </span>
            </div>
            <template v-for="(item, i) in layout" :key="item.id">
              <!-- 简约模式：一轮里的中间步骤聚合成一条工作条（结论与产物仍按消息渲染） -->
              <ActivityGroup
                v-if="item.kind === 'turn'"
                :items="item.items"
                :statuses="chatStore.toolStatus"
                :results="item.matchedToolResults"
                :live="isBusy && i === layout.length - 1"
                :time="item.time"
                :copy-text="item.copyText"
                show-actions
                :data-mid="item.anchorId ?? undefined"
                class="message-list__turn"
              />
              <MessageItem
                v-else
                :message="item.message"
                :matched-tool-results="item.matchedToolResults"
                :is-last-message="i === layout.length - 1"
                :revert-target="revertTargets.get(item.id) ?? null"
                :turn-artifacts="
                  isBusy && i === layout.length - 1
                    ? undefined
                    : turnArtifacts.pathsByTailId.get(item.id)
                "
                @regenerate="emit('regenerate')"
              />
              <!-- 压缩分界：在该条（或分界 toolResult 所并入的工具卡）之后插入分界卡片 -->
              <CompressDivider
                v-if="compressLastIndex != null && item.isCompressBoundary"
                :count="compressedCount"
                :summary="compressSummary ?? null"
              />
            </template>
            <!-- 生成中但 assistant 消息还没出现：给一行带计时的活动指示，别让消息区空着 -->
            <WaitingRow :active="showWaitingRow" :since="waitingSince" />
            <!-- 会话收尾：本会话改动过的文件汇总（散落的工具行在此收敛成一份清单）。
                 生成中不出现（文件还在变），文件为空时组件自身不渲染。 -->
            <SessionFilesCard
              v-if="!isBusy && sessionId"
              :session-id="sessionId"
              :artifact-paths="turnArtifacts.allPaths"
            />
          </div>
        </NScrollbar>

        <!-- 右边缘提问导航：长会话常驻（可收成窄条），点条目跳到对应提问 -->
        <SessionOutline
          v-if="outlineVisible"
          :items="outlineItems"
          :active-mid="activeOutlineMid"
          @jump="jumpToOutline"
        />
      </div>

      <!-- 回到最新：用户上滚离开底部时浮现；上滚期间有新回复则带计数 -->
      <Transition name="to-bottom">
        <button
          v-if="!isNearBottom && messages.length > 0"
          class="message-list__to-bottom"
          :class="{ 'is-counted': unseenCount > 0 }"
          type="button"
          :title="unseenCount > 0 ? `${unseenCount} 条新消息，点击回到最新` : '回到最新'"
          @click="onScrollToBottom"
        >
          <NIcon :size="16"><ChevronDownOutline /></NIcon>
          <span>{{ unseenCount > 0 ? `回到最新 · ${unseenCount}` : '回到最新' }}</span>
        </button>
      </Transition>
    </template>
  </div>
</template>

<style scoped>
.message-list {
  flex: 1;
  min-height: 0;
  position: relative;
  display: flex;
  flex-direction: column;
}
/* 包裹 NScrollbar 的外层：占满消息区高度，NScrollbar 根元素在其中纵向撑满 */
.message-list__scroll-wrap {
  flex: 1;
  min-height: 0;
  min-width: 0;
  display: flex;
  flex-direction: column;
  position: relative;
}
/* 底部渐隐：内容不会硬切在输入框上方（与 ChatGPT 的尾部淡出一致），不拦截点击 */
.message-list__scroll-wrap::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 56px;
  background: linear-gradient(to top, var(--bg) 42%, transparent);
  pointer-events: none;
  z-index: 2;
}
/* NScrollbar 根元素：撑满外层，滚动由内部 .n-scrollbar-container 承担 */
.message-list__scroll {
  flex: 1;
  min-height: 0;
  min-width: 0;
}
/* 保留内部滚动容器的原生滚动锚定（overflow-anchor 默认 auto）：非底部浏览时，
 * 视口上方内容异步变高（echarts/monaco/代码高亮）由浏览器同帧补偿，肉眼不可见；
 * 底部跟随由 JS 粘底逻辑负责，两者互不冲突（不要再设 overflow-anchor: none）。 */
/* 让滚动内容层纵向撑满滚动区（消息不满一屏时滚动区整体可见，顶部哨兵贴顶） */
.message-list__scroll-wrap :deep(.n-scrollbar-content) {
  min-height: 100%;
}
.message-list__content {
  display: flex;
  flex-direction: column;
  /* 行间距由 MessageItem .row 的 padding-bottom 统一管理（为悬停操作条预留空间） */
  gap: 0;
  /* 左右 16px 对称内边距：NScrollbar 的滚动条轨道是绝对定位悬浮叠加（不占布局），
   * 右侧留白保证轨道不会压住右对齐的用户头像；左留白保持对称 */
  padding: 28px 24px;
}
/* 有提问导航时，右侧多留一条槽位：刻度列贴边站，但不压字。
 * 只能靠内边距让位——刻度列 18px 宽，右对齐的用户气泡又正好顶在内容右边缘，
 * 靠给浮层设负 right 是躲不开的（那会跨到滚动条外侧、还压住最后几个字）。 */
.message-list__content--outline {
  padding-right: 52px;
}
/* 轮次层级：轮内（工具→回答）保持 28px，轮间（用户↔助手）加 8px 到 36px，
 * 避免此前「agent 内部比 agent↔user 还大」的反转。 */
.message-list__content :deep(.row--user) {
  margin-top: 8px;
}
.message-list__content :deep(.row--user + .row--assistant),
.message-list__content :deep(.row--user + .message-list__turn) {
  margin-top: 8px;
}
/* 简约模式的工作条：底部留白由 ActivityGroup 的 .activity--with-actions 统一管理
 * （为悬停操作条预留，与 .row 的 padding-bottom 同义） */

/* 历史分页哨兵：默认零高，加载时显示提示文案 */
.message-list__sentinel {
  display: flex;
  justify-content: center;
  min-height: 0;
}
.message-list__sentinel-tip {
  padding: 4px 0 8px;
  font-size: 12px;
  color: var(--text-3);
}

.message-list__to-bottom {
  position: absolute;
  left: 50%;
  bottom: 12px;
  transform: translateX(-50%);
  z-index: 3;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 30px;
  padding: 0 12px 0 8px;
  border: 1px solid var(--border);
  border-radius: 15px;
  background: var(--bg);
  color: var(--text-2);
  font-size: 12px;
  white-space: nowrap;
  box-shadow: var(--shadow-md);
  cursor: pointer;
  transition:
    background 0.15s ease,
    color 0.15s ease,
    border-color 0.15s ease;
}
/* 宽主区：把「回到最新」移到正文列右侧的留白带，避免压住最后一行文字。
 * 窄主区没有留白带，保持底部居中（配合 56px 渐隐）。 */
@container chat-main (min-width: 900px) {
  .message-list__to-bottom {
    left: auto;
    right: 24px;
    transform: none;
  }
  .to-bottom-enter-from,
  .to-bottom-leave-to {
    transform: translate(0, 6px);
  }
}
/* 有新回复时用主色描边，和纯「回到底部」区分开 */
.message-list__to-bottom.is-counted {
  border-color: color-mix(in srgb, var(--primary) 45%, var(--border));
  color: var(--primary-pressed);
}
.message-list__to-bottom:hover {
  background: var(--primary);
  border-color: var(--primary);
  color: #fff;
}

.to-bottom-enter-active,
.to-bottom-leave-active {
  transition:
    opacity 0.18s ease,
    transform 0.18s ease;
}
.to-bottom-enter-from,
.to-bottom-leave-to {
  opacity: 0;
  transform: translate(-50%, 6px);
}

/* ===== 搜索跳转高亮：目标消息短暂闪亮后淡出 ===== */
.message-list__scroll-wrap :deep(.row--flash) {
  animation: row-flash 1.8s ease;
}
@keyframes row-flash {
  0% {
    background: var(--primary-soft);
  }
  100% {
    background: transparent;
  }
}
</style>
