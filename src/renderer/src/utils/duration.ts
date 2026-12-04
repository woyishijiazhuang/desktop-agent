/**
 * 耗时的紧凑人话格式（工具卡片「已运行 12s」/ 工作摘要「用时 34s」共用）。
 *
 * 取值取向：一眼扫过就知道量级，不追求毫秒精度。
 * - < 1s：`0.4s`（避免出现「0s」这种像没执行的观感）
 * - < 60s：整数秒
 * - < 60min：`3m 12s`
 * - 更长：`1h 04m`
 */
export function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return ''
  if (ms < 1000) return `${Math.max(0.1, ms / 1000).toFixed(1)}s`
  const totalSec = Math.round(ms / 1000)
  if (totalSec < 60) return `${totalSec}s`
  const totalMin = Math.floor(totalSec / 60)
  const sec = totalSec % 60
  if (totalMin < 60) return `${totalMin}m ${String(sec).padStart(2, '0')}s`
  const hour = Math.floor(totalMin / 60)
  return `${hour}h ${String(totalMin % 60).padStart(2, '0')}m`
}
