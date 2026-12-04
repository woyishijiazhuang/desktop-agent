/**
 * 定时任务「无人值守」自动放行标记。
 *
 * 定时任务在无人看窗口时运行，危险工具确认弹窗没人点会一直等到超时（默认数分钟）后拒绝，
 * 导致任务半途而废。因此任务可显式开启 autoApprove：运行期间给会话打标，让权限判定按
 * 「计划已批准」同样的口径放行。
 *
 * 边界（与语音 run 一致）：仅覆盖普通 ask 类决策；命中破坏性命令（hardAsk）
 * 仍强制人工确认——无人值守时会超时拒绝，这是刻意的安全底线。
 * 用 Set 而非会话字段：只在本进程本次 run 内有效，崩溃/重启自动丢弃。
 */

const scheduledAutoAllow = new Set<string>()

/** 标记该会话的下一次 run 为定时任务自动放行态。 */
export function markScheduledAutoAllow(sessionId: string): void {
  scheduledAutoAllow.add(sessionId)
}

/** 清除标记（run 结束后必须调用，避免影响用户后续的手动对话）。 */
export function clearScheduledAutoAllow(sessionId: string): void {
  scheduledAutoAllow.delete(sessionId)
}

/** 当前 run 是否处于定时任务自动放行态。 */
export function isScheduledAutoAllow(sessionId: string): boolean {
  return scheduledAutoAllow.has(sessionId)
}
