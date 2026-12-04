import { onBeforeUnmount, ref, watch, type Ref } from 'vue'

/**
 * 秒级时钟：仅当 `active()` 为真时每 500ms 推进一次 `now`。
 *
 * 用途：给「已运行 12s」这类计时文案提供响应式时间源。只在有工具正在跑的时候
 * 开定时器——终态卡片不空转（一屏几十条消息也不会各带一个 interval）。
 */
export function useNowTicker(active: () => boolean): Ref<number> {
  const now = ref(Date.now())
  let timer: number | undefined

  function stop(): void {
    if (timer !== undefined) {
      window.clearInterval(timer)
      timer = undefined
    }
  }

  function start(): void {
    if (timer !== undefined) return
    now.value = Date.now()
    timer = window.setInterval(() => {
      now.value = Date.now()
    }, 500)
  }

  watch(active, (on) => (on ? start() : stop()), { immediate: true })
  onBeforeUnmount(stop)

  return now
}
