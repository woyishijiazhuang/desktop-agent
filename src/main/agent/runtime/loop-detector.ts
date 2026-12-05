import type { AgentEvent } from '@earendil-works/pi-agent-core'
import type { AssistantMessage, ToolCall } from '@earendil-works/pi-ai'
import { createLogger } from '../../utils/log'

const log = createLogger('loop-detector')

// ─── 配置常量 ────────────────────────────────────────────
/** 流式检测：每多少个新字符触发一次重复检查 */
const STRIDE = 50

/** 字符级检测：思考块末尾连续相同字符数阈值 */
const THINKING_CHAR_WINDOW = 80
/** 字符级检测：可见输出末尾连续相同字符数阈值 */
const OUTPUT_CHAR_WINDOW = 100
/** 字符级检测：最大回溯窗口（避免过长文本的 O(n²)） */
const MAX_WINDOW = 4000

/** 语义级检测：段落指纹长度 */
const FINGERPRINT_LEN = 60
/** 语义级检测：同一指纹出现多少次判定为循环 */
const SEMANTIC_THRESHOLD = 3

/** 跨轮次检测：调用序列循环检测的回溯窗口（按调用计，需容纳同序列连续 3 次） */
const TOOL_CALL_WINDOW = 9

/**
 * 跨轮次检测：连续「同一工具 + 同一参数」的次数阈值。
 * 只按工具名判定会把「连续跑 6 条不同命令」误伤成死循环——bash 是主力工具，
 * 一个正常任务里连续十几次调用很常见，真正说明卡住的是**参数也一模一样**。
 */
const SAME_CALL_REPEAT_THRESHOLD = 5

/** 跨轮次检测：同一调用在滑动窗口内的占比阈值（容忍少量其他调用穿插） */
const SAME_CALL_RATIO = 0.75

/** 跨轮次检测：连续 stopReason=length 的阈值 */
const LENGTH_STOP_THRESHOLD = 3

// ─── 类型 ────────────────────────────────────────────────

export type LoopDetectedKind =
  | 'thinking_char_loop'
  | 'thinking_semantic_loop'
  | 'output_char_loop'
  | 'output_semantic_loop'
  | 'tool_call_loop'
  | 'same_tool_repeat'
  | 'length_stop_loop'

export interface LoopDetectorResult {
  detected: boolean
  kind?: LoopDetectedKind
  message?: string
}

/** 单次工具调用的判重签名：名字 + 实质参数指纹，附带一句给人看的摘要。 */
interface CallSignature {
  name: string
  fingerprint: string
  brief: string
}

// ─── 工具 ────────────────────────────────────────────────

/** 归一化段落指纹（去掉行首序号差异，如 "23." → "N."） */
function fingerprintParagraph(text: string): string {
  const trimmed = text.trim()
  if (!trimmed) return ''
  // 统一行首数字编号为 N.
  const normalized = trimmed.replace(/^\d+\.\s*/m, 'N. ')
  return normalized.slice(0, FINGERPRINT_LEN)
}

/** 检测文本末尾是否存在长度为 >= windowSize 的连续重复片段 */
function detectEndRepeat(
  text: string,
  windowSize: number
): { found: boolean; cleanPrefix?: string } {
  if (text.length < windowSize * 2) return { found: false }
  const tail = text.slice(-windowSize)
  const prev = text.slice(-windowSize * 2, -windowSize)
  if (tail === prev) {
    // 向前找干净的前缀（去掉重复部分）
    let cleanEnd = text.length - windowSize
    while (cleanEnd >= windowSize) {
      const a = text.slice(cleanEnd - windowSize, cleanEnd)
      const b = text.slice(cleanEnd, cleanEnd + windowSize)
      if (a !== b) break
      cleanEnd -= windowSize
    }
    return { found: true, cleanPrefix: text.slice(0, cleanEnd) }
  }
  return { found: false }
}

/** 检测文本中同一段落是否出现 >= threshold 次（代码块内排除） */
function detectSemanticRepeat(
  text: string,
  threshold: number
): { found: boolean; paragraph?: string } {
  // 移除代码块
  const stripped = text.replace(/```[\s\S]*?```/g, '')
  const paragraphs = stripped.split(/\n\s*\n/).filter((p) => p.trim().length > FINGERPRINT_LEN)
  const seen = new Map<string, number>()
  for (const p of paragraphs) {
    const fp = fingerprintParagraph(p)
    if (!fp) continue
    const count = (seen.get(fp) ?? 0) + 1
    seen.set(fp, count)
    if (count >= threshold) {
      return { found: true, paragraph: fp }
    }
  }
  return { found: false }
}

/** 从 turn_end 的消息中提取工具调用 */
function extractToolCalls(message: AssistantMessage): ToolCall[] {
  return message.content.filter((c): c is ToolCall => c.type === 'toolCall')
}

/**
 * 说明性参数：由模型每次自由生成（同一操作也会写成不同的话），
 * 与操作实质无关。若纳入指纹，同一个命令重复调用会被判成「每次都不一样」而漏检；
 * 若反过来只看工具名，又会把不同命令误判成循环。两者都不对，所以这里只剔掉说明字段、
 * 其余参数全部参与比较。
 */
const IGNORED_ARG_KEYS = new Set(['reason', 'description', 'explanation', 'why', 'comment', 'note'])

/** 稳定序列化：对象键排序，避免同一语义的参数因键序不同得到两个指纹。 */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  const obj = value as Record<string, unknown>
  return `{${Object.keys(obj)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`)
    .join(',')}}`
}

/** FNV-1a 32 位：只要稳定、短、无依赖，不需要密码学强度。 */
function hashString(text: string): string {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(36)
}

/** 压成单行并限长：用于事件文案，不参与判重。 */
function clipSingleLine(text: string, max: number): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  return oneLine.length > max ? `${oneLine.slice(0, max)}…` : oneLine
}

/** 生成判重签名：只有「工具名 + 实质参数」都相同才算同一次调用。 */
function toCallSignature(call: ToolCall): CallSignature {
  const args = (call.arguments ?? {}) as Record<string, unknown>
  const meaningful: Record<string, unknown> = {}
  for (const key of Object.keys(args).sort()) {
    if (IGNORED_ARG_KEYS.has(key)) continue
    const value = args[key]
    if (value === undefined || value === null || value === '') continue
    meaningful[key] = value
  }
  return {
    name: call.name,
    fingerprint: `${call.name}#${hashString(stableStringify(meaningful))}`,
    brief: describeCall(call.name, meaningful)
  }
}

/** 给人看的调用摘要：优先展示命令，其次展示路径/检索词，便于用户判断为什么被中止。 */
function describeCall(name: string, args: Record<string, unknown>): string {
  for (const key of ['command', 'path', 'file_path', 'pattern', 'query', 'url', 'name', 'prompt']) {
    const value = args[key]
    if (typeof value === 'string' && value.trim()) return `${name}: ${clipSingleLine(value, 60)}`
  }
  return name
}

// ─── LoopDetector 类 ─────────────────────────────────────

/**
 * Agent 循环检测器。
 *
 * 三层防护：
 * - Layer 1: 流式输出检测（单次生成内部的重复）
 * - Layer 2: 工具调用序列检测（跨轮次的重复）
 * - Layer 3: stopReason=length 连续检测（兜底）
 *
 * 生命周期：每次 run 创建一个实例，run 结束后丢弃。
 * 在 agent-manager.ts 的 bridgeEvents 中调用 feedEvent() 驱动检测。
 */
export class LoopDetector {
  // ── 流式检测状态 ──
  private thinkingBuffer = ''
  private outputBuffer = ''
  private lastCheckedLen = 0
  private lastCheckedOutputLen = 0

  // ── 跨轮次检测状态 ──
  /** 扁平化的工具调用指纹序列（跨轮拼接，多步序列循环检测用） */
  private toolCallHistory: string[] = []
  /** 最近若干次调用的签名（连续重复 / 频率异常检测用） */
  private recentCalls: CallSignature[] = []
  private lengthStopCount = 0

  // ── 通用状态 ──
  private abortFn?: () => void
  private aborted = false

  /** 注入 abort 函数（创建 agent 后立即设置） */
  setAbortFn(fn: () => void): void {
    this.abortFn = fn
  }

  /** 本次 run 是否已触发过循环检测 */
  get wasTriggered(): boolean {
    return this.aborted
  }

  /**
   * 主入口：喂入 agent 事件，返回检测结果。
   * 调用方应在 bridgeEvents 中对每个事件调用此方法。
   */
  feedEvent(event: AgentEvent): LoopDetectorResult {
    switch (event.type) {
      case 'message_update':
        return this.handleMessageUpdate(event)
      case 'message_end':
        if (event.message.role === 'assistant') {
          return this.handleMessageEnd(event.message)
        }
        return { detected: false }
      case 'turn_end':
        if (event.message.role === 'assistant') {
          return this.handleTurnEnd(event.message)
        }
        return { detected: false }
      case 'agent_start':
        this.reset()
        return { detected: false }
      default:
        return { detected: false }
    }
  }

  /** 每次 run 结束时调用，清理所有状态 */
  reset(): void {
    this.thinkingBuffer = ''
    this.outputBuffer = ''
    this.lastCheckedLen = 0
    this.lastCheckedOutputLen = 0
    this.toolCallHistory = []
    this.recentCalls = []
    this.lengthStopCount = 0
    this.aborted = false
  }

  // ── Layer 1: 流式检测 ──────────────────────────────────

  private handleMessageUpdate(
    event: Extract<AgentEvent, { type: 'message_update' }>
  ): LoopDetectorResult {
    if (this.aborted) return { detected: false }
    const { assistantMessageEvent } = event
    if (assistantMessageEvent.type === 'done' || assistantMessageEvent.type === 'error')
      return { detected: false }

    // 从 partial message 中提取 thinking 和 text 的累积内容
    const partial = assistantMessageEvent.partial
    if (!partial) return { detected: false }

    const thinkingContent = partial.content.find((c) => c.type === 'thinking')
    const textContent = partial.content.find((c) => c.type === 'text')

    // ── Thinking block 检测 ──
    if (thinkingContent && thinkingContent.type === 'thinking') {
      const text = thinkingContent.thinking
      if (text.length - this.lastCheckedLen >= STRIDE) {
        this.thinkingBuffer = text.slice(-MAX_WINDOW)
        this.lastCheckedLen = text.length

        // 字符级检测
        const charCheck = detectEndRepeat(this.thinkingBuffer, THINKING_CHAR_WINDOW)
        if (charCheck.found) {
          log.warn('Thinking block 字符级循环检测触发')
          return this.trigger({
            detected: true,
            kind: 'thinking_char_loop',
            message: `Thinking 中检测到连续重复（≥${THINKING_CHAR_WINDOW}字符），已中止生成。`
          })
        }

        // 语义级检测
        const semCheck = detectSemanticRepeat(this.thinkingBuffer, SEMANTIC_THRESHOLD)
        if (semCheck.found) {
          log.warn('Thinking block 语义级循环检测触发', {
            paragraph: semCheck.paragraph?.slice(0, 40)
          })
          return this.trigger({
            detected: true,
            kind: 'thinking_semantic_loop',
            message: `Thinking 中检测到段落重复（${SEMANTIC_THRESHOLD}次），已中止生成。`
          })
        }
      }
    }

    // ── Output text 检测 ──
    if (textContent && textContent.type === 'text') {
      const text = textContent.text
      if (text.length - this.lastCheckedOutputLen >= STRIDE) {
        this.outputBuffer = text.slice(-MAX_WINDOW)
        this.lastCheckedOutputLen = text.length

        // 字符级检测
        const charCheck = detectEndRepeat(this.outputBuffer, OUTPUT_CHAR_WINDOW)
        if (charCheck.found) {
          log.warn('Output 字符级循环检测触发')
          return this.trigger({
            detected: true,
            kind: 'output_char_loop',
            message: `输出中检测到连续重复（≥${OUTPUT_CHAR_WINDOW}字符），已中止生成。`
          })
        }

        // 语义级检测
        const semCheck = detectSemanticRepeat(this.outputBuffer, SEMANTIC_THRESHOLD)
        if (semCheck.found) {
          log.warn('Output 语义级循环检测触发', { paragraph: semCheck.paragraph?.slice(0, 40) })
          return this.trigger({
            detected: true,
            kind: 'output_semantic_loop',
            message: `输出中检测到段落重复（${SEMANTIC_THRESHOLD}次），已中止生成。`
          })
        }
      }
    }

    return { detected: false }
  }

  // ── Layer 2: message_end 时的 stopReason 检测 ──────────

  private handleMessageEnd(message: AssistantMessage): LoopDetectorResult {
    if (this.aborted || !message) return { detected: false }

    // stopReason=length 检测：连续多次触发说明模型在循环中撞上限
    if (message.stopReason === 'length') {
      this.lengthStopCount++
      if (this.lengthStopCount >= LENGTH_STOP_THRESHOLD) {
        log.warn('连续多次 stopReason=length，检测到输出循环', { count: this.lengthStopCount })
        return this.trigger({
          detected: true,
          kind: 'length_stop_loop',
          message: `连续 ${this.lengthStopCount} 次输出被截断（撞上 max_tokens），疑似输出循环，已中止。`
        })
      }
    } else {
      this.lengthStopCount = 0
    }

    return { detected: false }
  }

  // ── Layer 2: turn_end 时的工具调用序列检测 ────────────

  private handleTurnEnd(message: AssistantMessage): LoopDetectorResult {
    if (this.aborted || !message) return { detected: false }

    const calls = extractToolCalls(message)
    if (calls.length === 0) return { detected: false }

    const signatures = calls.map(toCallSignature)
    // 序列检测记录指纹而非名字：连续跑 6 条不同命令的 bash 不该被当成同一个序列。
    // 按调用扁平拼接（跨轮），这样「每轮调两个工具、重复三轮」也能识别出来。
    this.toolCallHistory.push(...signatures.map((s) => s.fingerprint))

    // ── 同一调用连续重复检测（工具名 + 参数全同才算）──
    this.recentCalls.push(...signatures)
    const maxRecent = SAME_CALL_REPEAT_THRESHOLD * 2
    if (this.recentCalls.length > maxRecent) {
      this.recentCalls = this.recentCalls.slice(-maxRecent)
    }

    const tail = this.recentCalls.slice(-SAME_CALL_REPEAT_THRESHOLD)
    if (
      tail.length === SAME_CALL_REPEAT_THRESHOLD &&
      tail.every((s) => s.fingerprint === tail[0].fingerprint)
    ) {
      log.warn('工具调用连续重复检测', { call: tail[0].brief, count: tail.length })
      return this.trigger({
        detected: true,
        kind: 'same_tool_repeat',
        message: `「${tail[0].brief}」已连续调用 ${tail.length} 次且参数完全相同，疑似死循环，已中止。`
      })
    }

    // ── 同一调用频率异常（容忍少量其他调用穿插）──
    if (this.recentCalls.length >= SAME_CALL_REPEAT_THRESHOLD) {
      const counts = new Map<string, number>()
      for (const call of this.recentCalls) {
        counts.set(call.fingerprint, (counts.get(call.fingerprint) ?? 0) + 1)
      }
      const windowSize = this.recentCalls.length
      const required = Math.max(SAME_CALL_REPEAT_THRESHOLD, Math.ceil(windowSize * SAME_CALL_RATIO))
      for (const call of this.recentCalls) {
        const count = counts.get(call.fingerprint) ?? 0
        if (count < required) continue
        log.warn('工具调用频率异常检测', { call: call.brief, count, windowSize })
        return this.trigger({
          detected: true,
          kind: 'same_tool_repeat',
          message: `最近 ${windowSize} 次调用中有 ${count} 次是「${call.brief}」，参数完全相同，疑似死循环，已中止。`
        })
      }
    }

    // ── 工具调用序列循环检测（多步序列须连续出现 3 次才判定）──
    // 单步（len=1）的重复由上面的连续/占比检测负责；此处只处理多步模式
    // （如 A→B→A→B…）。同序列仅出现 2 次多为正常推进，不算循环。
    // 比较单元是「工具+参数」指纹，因此 A(read x)→B(read y) 交替推进不会被误判。
    if (this.toolCallHistory.length >= 3) {
      const recent = this.toolCallHistory.slice(-TOOL_CALL_WINDOW)
      for (let len = 2; len <= Math.floor(recent.length / 3); len++) {
        const b1 = recent.slice(-len * 3, -len * 2)
        const b2 = recent.slice(-len * 2, -len)
        const b3 = recent.slice(-len)
        if (
          b1.length === len &&
          JSON.stringify(b1) === JSON.stringify(b2) &&
          JSON.stringify(b2) === JSON.stringify(b3)
        ) {
          const names = b3.map((fp) => fp.slice(0, fp.lastIndexOf('#')))
          log.warn('工具调用序列循环检测', { sequenceLength: len, sequence: names.join('→') })
          return this.trigger({
            detected: true,
            kind: 'tool_call_loop',
            message: `工具调用序列 [${names.join('→')}] 已连续出现 3 次且参数相同，疑似循环，已中止。`
          })
        }
      }
    }

    // 限制历史长度
    if (this.toolCallHistory.length > TOOL_CALL_WINDOW * 2) {
      this.toolCallHistory = this.toolCallHistory.slice(-TOOL_CALL_WINDOW * 2)
    }

    return { detected: false }
  }

  // ── 触发中止 ───────────────────────────────────────────

  private trigger(result: LoopDetectorResult): LoopDetectorResult {
    this.aborted = true
    if (this.abortFn) {
      try {
        this.abortFn()
      } catch (err) {
        log.error('循环检测 abort 失败', { error: err })
      }
    }
    return result
  }
}
