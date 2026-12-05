import { onBeforeUnmount, watch, type Ref } from 'vue'

/**
 * textarea 按内容自动增高（夹在 minRows~maxRows 之间，超出后在框内滚动）。
 *
 * 为什么不用 naive-ui 的 `autosize`：它的实现在 ResizeObserver **回调里同步**写
 * `textarea` 的像素宽度（读滚动容器 offsetWidth 再写回），宽度动画期间每帧都变，
 * 同一帧又生成新的尺寸通知，Chromium 就报
 * 「ResizeObserver loop completed with undelivered notifications」。
 * 实测：同一个页面，开了 `:autosize` 逐帧改宽度必现，`autosize=false` 时 0 次。
 *
 * 这里的写法遵守同一条纪律：**观察器/事件回调只调度，布局改动一律在 rAF 里做**，
 * 因此自身不会形成「回调改布局 → 又触发观察器」的环。
 *
 * 用法：
 * ```ts
 * const wrap = ref<HTMLElement | null>(null)   // 包住 NInput 的元素
 * const { sync } = useTextareaAutoSize(wrap, { minRows: 3, maxRows: 12 })
 * ```
 * `sync()` 用于值被程序改动（清空、插入引用）后的补算；打字由内部 input 监听自动处理。
 *
 * ⚠️ 用了它就必须关掉 naive 自带的拖拽缩放：`:resizable="false"`。
 * 高度既然由这里算，就不该再有一个能手动拉高的把手——naive 的 `resizable` 默认 true，
 * 而且**只在开了 autosize 时才自动失效**；`autosize` 一去掉，`.n-input-wrapper` 就重新
 * 带上 `resize: vertical`，输入框右下角会冒出一对原生斜线把手（压在发送按钮上方），
 * 拖它还会把高度改掉、和这里的写入互相打架。
 */
export interface TextareaAutoSizeOptions {
  /** 最少行数（对应 `rows`，也是首帧高度）。 */
  minRows: number
  /** 最多行数，超出后 textarea 内部滚动。 */
  maxRows: number
}

export interface TextareaHeightMetrics {
  /** 内容实际需要的高度（textarea.scrollHeight）。 */
  content: number
  lineHeight: number
  paddingY: number
  minRows: number
  maxRows: number
}

/** 纯计算：由行高/内边距/内容高度得出最终高度与是否需要内部滚动（可单测）。 */
export function resolveTextareaHeight(m: TextareaHeightMetrics): {
  height: number
  scrolls: boolean
} {
  const minRows = Math.max(m.minRows, 1)
  const maxRows = Math.max(m.maxRows, minRows)
  const min = m.paddingY + m.lineHeight * minRows
  const max = m.paddingY + m.lineHeight * maxRows
  return {
    height: Math.min(Math.max(m.content, min), max),
    scrolls: m.content > max
  }
}

export function useTextareaAutoSize(
  wrapper: Ref<HTMLElement | null>,
  options: TextareaAutoSizeOptions
): { sync: () => void } {
  let raf = 0
  let observer: ResizeObserver | null = null
  let textarea: HTMLTextAreaElement | null = null

  function apply(): void {
    raf = 0
    const el = textarea
    if (!el || !el.isConnected) return
    // 先归零再量：否则 scrollHeight 会被上一次写入的固定高度撑住，永远缩不回去
    el.style.height = 'auto'
    const style = getComputedStyle(el)
    const { height, scrolls } = resolveTextareaHeight({
      content: el.scrollHeight,
      lineHeight: parseFloat(style.lineHeight),
      paddingY: parseFloat(style.paddingTop) + parseFloat(style.paddingBottom),
      minRows: options.minRows,
      maxRows: options.maxRows
    })
    el.style.height = `${height}px`
    el.style.overflowY = scrolls ? 'auto' : 'hidden'
  }

  function sync(): void {
    if (raf) return
    raf = requestAnimationFrame(apply)
  }

  function onInput(): void {
    sync()
  }

  function unbind(): void {
    observer?.disconnect()
    observer = null
    textarea?.removeEventListener('input', onInput)
    textarea = null
  }

  /** 绑定/重绑：wrapper 可能因 v-if 晚于 setup 出现，也可能被替换。 */
  function bind(): void {
    unbind()
    const host = wrapper.value
    if (!host) return
    textarea = host.querySelector('textarea')
    if (!textarea) return
    textarea.addEventListener('input', onInput)
    // 宽度变化（侧栏收起、窗口缩放、预览面板拖宽）会改变换行数 → 内容高度要重算。
    // 回调只调度，不碰布局。
    observer = new ResizeObserver(sync)
    observer.observe(host)
    sync()
  }

  watch(wrapper, bind, { immediate: true, flush: 'post' })
  onBeforeUnmount(() => {
    if (raf) cancelAnimationFrame(raf)
    raf = 0
    unbind()
  })

  return { sync }
}
