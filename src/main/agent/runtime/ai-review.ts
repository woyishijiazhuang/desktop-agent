import type { Api, Model } from '@earendil-works/pi-ai'
import { db } from '../../database'
import { createLogger } from '../../utils/log'
import { extractMessageText } from '@shared/message-text'
import { completeText } from '../model/models'
import { resolveAssistantCost } from '../model/pricing'
import { resolveSessionWorkdir } from './workdir'
import {
  buildReviewUserText,
  parseVerdict,
  REVIEW_SYSTEM_PROMPT,
  type ToolReviewVerdict
} from './review-verdict'

const log = createLogger('ai-review')

/**
 * 「AI 辅助审核」档的风险审核器（permission.ts 在 ask(soft) 之后调用）。
 *
 * 定位：只在用户显式选了 review 档时介入，替代「每一条都弹卡」。
 * 三件事它**不做**，这是设计红线：
 * - 不审 hardAsk（破坏性命令 / 改应用设置）—— 那类操作必须人看，AI 说安全也不行；
 * - 不审沙箱提权 —— 提权是「扩可写根」，属于边界变更，仍由人批准；
 * - 不写放行规则 —— 放行只对这一次调用有效，不落白名单、不进会话放行表，
 *   下次同样的命令仍会重新判断（避免把一次 AI 判断固化成长期规则）。
 *
 * 失败语义一律 fail-closed：无模型 / 超时 / 输出不可解析 → 转人工确认，
 * 绝不因为「审核器坏了」而静默放行。
 */

export interface ToolReviewRequest {
  toolName: string
  /** 决策目标：bash=命令原文，write/edit=路径，mcp_call=server/tool。 */
  target: string
}

/** permission.ts 注入的审核入口：拿到工具与目标，返回判定。 */
export type ToolReviewer = (req: ToolReviewRequest) => Promise<ToolReviewVerdict>

/** 审核超时：超过这个时间还没判完，就不再让用户等，直接转人工。 */
const REVIEW_TIMEOUT_MS = 6000

/** 只缓存「放行」结论：一次误判放行会在下次重新判断，而误判拦截只是多弹一次卡。 */
const allowCache = new Map<string, Map<string, string>>()
/** 同一条命令并发触发时复用同一次审核，避免一次 run 里重复计费。 */
const inflight = new Map<string, Promise<ToolReviewVerdict>>()

/** 会话结束/删除时清掉缓存，避免 sessionId 复用继承上一轮的判断。 */
export function clearSessionAutoReviews(sessionId: string): void {
  allowCache.delete(sessionId)
  for (const key of [...inflight.keys()]) {
    if (key.startsWith(`${sessionId}\u0000`)) inflight.delete(key)
  }
}

/**
 * 审核一次危险操作。调用方必须传入解析好的模型实例（由 agent-manager 用 resolveAuxModel 提供）。
 * 同一个 (toolName, target) 的放行结论在会话内缓存；转人工的结论不缓存。
 */
export async function reviewToolCall(params: {
  sessionId: string
  request: ToolReviewRequest
  model: Model<Api>
  /** 用户最近一条需求，用于判断命令是否服务于当前任务。 */
  userIntent?: string
  workdir?: string
  signal?: AbortSignal
}): Promise<ToolReviewVerdict> {
  const { sessionId, request } = params
  const cacheKey = `${request.toolName}\u0000${request.target}`
  const cached = allowCache.get(sessionId)?.get(cacheKey)
  if (cached) return { verdict: 'allow', reason: cached }

  const flightKey = `${sessionId}\u0000${cacheKey}`
  const running = inflight.get(flightKey)
  if (running) return running

  const task = runReview(params, cacheKey).finally(() => inflight.delete(flightKey))
  inflight.set(flightKey, task)
  return task
}

async function runReview(
  params: {
    sessionId: string
    request: ToolReviewRequest
    model: Model<Api>
    userIntent?: string
    workdir?: string
    signal?: AbortSignal
  },
  cacheKey: string
): Promise<ToolReviewVerdict> {
  const { sessionId, request, model } = params
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REVIEW_TIMEOUT_MS)
  // 用户中断（stop）时没必要继续烧 token：把外层 signal 链接进内层控制器
  const onOuterAbort = (): void => controller.abort()
  params.signal?.addEventListener('abort', onOuterAbort, { once: true })

  const startedAt = Date.now()
  try {
    const userText = buildReviewUserText({
      toolName: request.toolName,
      target: request.target,
      workdir: params.workdir,
      userIntent: params.userIntent
    })

    const res = await completeText(REVIEW_SYSTEM_PROMPT, userText, model, {
      signal: controller.signal
    })
    recordUsage(sessionId, res)

    const parsed = parseVerdict(res.text)
    if (!parsed) {
      log.warn('AI 审核输出不可解析，转人工', {
        sessionId,
        toolName: request.toolName,
        elapsedMs: Date.now() - startedAt,
        head: res.text.slice(0, 120)
      })
      return { verdict: 'ask', reason: 'AI 审核未给出明确结论，转人工确认' }
    }
    if (parsed.verdict === 'allow') {
      const map = allowCache.get(sessionId) ?? new Map<string, string>()
      map.set(cacheKey, parsed.reason)
      allowCache.set(sessionId, map)
    }
    log.info('AI 审核完成', {
      sessionId,
      toolName: request.toolName,
      verdict: parsed.verdict,
      elapsedMs: Date.now() - startedAt
    })
    return parsed
  } catch (err) {
    const timedOut = controller.signal.aborted && !params.signal?.aborted
    log.warn('AI 审核失败，转人工', {
      sessionId,
      toolName: request.toolName,
      timedOut,
      elapsedMs: Date.now() - startedAt,
      error: err
    })
    return {
      verdict: 'ask',
      reason: timedOut ? 'AI 审核超时，转人工确认' : 'AI 审核不可用，转人工确认'
    }
  } finally {
    clearTimeout(timer)
    params.signal?.removeEventListener('abort', onOuterAbort)
  }
}

/**
 * 构造注入 permission.ts 的审核器：每次调用现取模型与上下文，
 * 这样用户切换模型 / 修改工作区后无需重建 Agent。
 */
export function createToolReviewer(
  sessionId: string,
  getModel: () => Model<Api> | undefined,
  /** 意图覆盖：子代理应传自己的任务描述，读主会话最近消息会错位。 */
  intentOverride?: string
): ToolReviewer {
  return async (req) => {
    const model = getModel()
    if (!model) {
      // 没有可用模型时不能假装审过：直接转人工，保持 fail-closed
      return { verdict: 'ask', reason: '没有可用模型，AI 审核未执行' }
    }
    return reviewToolCall({
      sessionId,
      request: req,
      model,
      workdir: resolveSessionWorkdir(sessionId),
      userIntent: intentOverride ?? latestUserIntent(sessionId)
    })
  }
}

/** 取最近一条用户消息作为「意图」参考；取不到就只按操作本身判断。 */
function latestUserIntent(sessionId: string): string | undefined {
  try {
    const rows = db.listMessagesBySession(sessionId, { limit: 30 })
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i]
      if (row.role !== 'user') continue
      const text = extractMessageText(row.content).trim()
      if (text) return text.slice(0, 600)
    }
  } catch (err) {
    log.debug('读取用户意图失败，仅按操作本身审核', { sessionId, error: err })
  }
  return undefined
}

/** 审核调用也计入用量（kind='review'），让用户能看到这一档的真实开销。 */
function recordUsage(sessionId: string, res: Awaited<ReturnType<typeof completeText>>): void {
  try {
    db.recordUsage({
      sessionId,
      kind: 'review',
      provider: res.provider,
      model: res.model,
      promptTokens: res.usage.input,
      completionTokens: res.usage.output,
      cacheRead: res.usage.cacheRead,
      cacheWrite: res.usage.cacheWrite,
      cost: resolveAssistantCost(res.provider, res.usage, res.timestamp),
      timestamp: res.timestamp
    })
  } catch (err) {
    log.debug('AI 审核用量落库失败（不影响判定）', { sessionId, error: err })
  }
}
