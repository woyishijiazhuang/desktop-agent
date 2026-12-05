/**
 * 抑制 Chromium 的 ResizeObserver 循环通知：
 * 「ResizeObserver loop completed with undelivered notifications.」
 *
 * 它是一条**通知**而不是异常：只表示「这一帧里某个 ResizeObserver 在回调中改了布局，
 * 新尺寸没能同帧交付」，浏览器会在后续帧自行收敛，画面不会缺一块、交互也不受影响。
 * 但 Chromium 按 error 上报，开发终端里就冒出一条红字，看着像真出了问题。
 *
 * 本项目自己的 ResizeObserver 都遵守「回调只置位、改动经 rAF 合并」的写法
 * （MessageList 内容层、SessionOutline 宿主、EChartsBlock 容器），不会触发它。
 * 已知触发方是 naive-ui 的 NInput autosize 镜像：handleTextAreaMirrorResize 在
 * RO 回调里同步写 textarea 高度，高度跨过滚动条阈值时同一帧里镜像宽度又变一次
 * ——组件库内部实现，调用方改不到（除非放弃 autosize 自己量高度）。
 *
 * 所以这里只吞掉这一条：error 事件 preventDefault 后浏览器不再打印，其余错误照旧冒泡。
 * 开发期把次数记在 window.__resizeLoopCount 上，真出现病态循环时能看出端倪。
 */
export function suppressResizeObserverLoopNotice(): void {
  window.addEventListener('error', (event) => {
    if (!event.message.startsWith('ResizeObserver loop')) return
    event.preventDefault()
    const host = window as typeof window & { __resizeLoopCount?: number }
    host.__resizeLoopCount = (host.__resizeLoopCount ?? 0) + 1
  })
}
