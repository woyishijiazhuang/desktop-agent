import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { ComputedRef, Ref } from 'vue'

export interface ResizablePanelOptions {
  /** localStorage 键：宽度按窗口类型记忆，不写设置表、不需要迁移。 */
  storageKey: string
  /** 默认宽度（px）。 */
  defaultWidth: number
  /** 最小宽度（px）。 */
  min: number
  /** 最大宽度：固定值或按窗口实时计算。 */
  max: number | (() => number)
  /**
   * 拖拽方向是否与 X 增长相反。
   * 左侧栏正常拖（往右变宽）为 false；右侧面板的把手在左边缘，往左拖变宽，为 true。
   */
  invert?: boolean
}

/** 从 localStorage 读宽度：非法值 / 越界值回退默认值。 */
function readWidth(key: string, fallback: number): number {
  try {
    const raw = localStorage.getItem(key)
    const n = raw ? Number(raw) : NaN
    return Number.isFinite(n) && n > 0 ? n : fallback
  } catch {
    return fallback
  }
}

/**
 * 可拖拽面板宽度（左/右侧栏、预览面板共用）。
 *
 * 交互约定（与 VS Code / Linear 一致）：
 * - 把手 6px，命中区大于视觉线；拖拽期间锁 body 光标与选区；
 * - 用 rAF 节流写宽度，避免每个 pointermove 触发一轮布局；
 * - 双击复位；左右方向键 ±16px（Shift ±48），把手可聚焦；
 * - 窗口变窄时自动把宽度收回到上限内，保证主内容区不被挤没。
 *
 * 宽度只存 localStorage：这是窗口级显示偏好，不需要跨设备同步，
 * 也避免为纯 UI 偏好新增设置键与迁移。
 */
export interface ResizablePanelApi {
  width: Ref<number>
  widthPx: ComputedRef<string>
  resizing: Ref<boolean>
  min: number
  maxWidth: () => number
  onPointerDown: (event: PointerEvent) => void
  onKeydown: (event: KeyboardEvent) => void
  reset: () => void
  nudge: (delta: number) => void
  setWidth: (value: number) => void
}

export interface CollapsiblePanelApi {
  collapsed: Ref<boolean>
  toggle: () => void
}

export function useResizablePanel(options: ResizablePanelOptions): ResizablePanelApi {
  const { storageKey, defaultWidth, min, invert = false } = options
  const width = ref(readWidth(storageKey, defaultWidth))
  const resizing = ref(false)

  function maxWidth(): number {
    const raw = typeof options.max === 'function' ? options.max() : options.max
    return Math.max(min, raw)
  }

  function clamp(value: number): number {
    return Math.min(Math.max(value, min), maxWidth())
  }

  // 首次挂载就按当前窗口收一次，避免上次在大窗口留下的宽度撑破小窗口
  width.value = clamp(width.value)

  function persist(): void {
    try {
      localStorage.setItem(storageKey, String(Math.round(width.value)))
    } catch {
      // 隐私模式 / 磁盘满：宽度仅在本次会话生效，不影响功能
    }
  }

  function reset(): void {
    width.value = clamp(defaultWidth)
    persist()
  }

  function nudge(delta: number): void {
    width.value = clamp(width.value + delta)
    persist()
  }

  /** 直接设宽（最大化 / 还原用），自动夹到范围内并持久化。 */
  function setWidth(value: number): void {
    width.value = clamp(value)
    persist()
  }

  /** 拖拽起点：挂在把手的 pointerdown 上。 */
  function onPointerDown(event: PointerEvent): void {
    if (event.button !== 0) return
    event.preventDefault()

    const startX = event.clientX
    const startWidth = width.value
    let next = startWidth
    let frame = 0
    resizing.value = true

    const prevCursor = document.body.style.cursor
    const prevSelect = document.body.style.userSelect
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'

    const flush = (): void => {
      frame = 0
      width.value = next
    }
    const onMove = (ev: PointerEvent): void => {
      const delta = (ev.clientX - startX) * (invert ? -1 : 1)
      next = clamp(startWidth + delta)
      if (!frame) frame = requestAnimationFrame(flush)
    }
    const finish = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', finish)
      window.removeEventListener('pointercancel', finish)
      if (frame) {
        cancelAnimationFrame(frame)
        width.value = next
      }
      resizing.value = false
      document.body.style.cursor = prevCursor
      document.body.style.userSelect = prevSelect
      persist()
    }

    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', finish)
    window.addEventListener('pointercancel', finish)
  }

  /** 键盘调整（把手上的 keydown）。 */
  function onKeydown(event: KeyboardEvent): void {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    event.preventDefault()
    const step = event.shiftKey ? 48 : 16
    const towardRight = event.key === 'ArrowRight'
    nudge((towardRight ? step : -step) * (invert ? -1 : 1))
  }

  function onWindowResize(): void {
    const clamped = clamp(width.value)
    if (clamped !== width.value) {
      width.value = clamped
      persist()
    }
  }

  onMounted(() => window.addEventListener('resize', onWindowResize))
  onBeforeUnmount(() => window.removeEventListener('resize', onWindowResize))

  // 外部改动（另一窗口拖拽）不自动同步：宽度是窗口级偏好，避免拖这边那边跟着跳
  const widthPx = computed(() => `${Math.round(width.value)}px`)

  return {
    width,
    widthPx,
    resizing,
    min,
    maxWidth,
    onPointerDown,
    onKeydown,
    reset,
    nudge,
    setWidth
  }
}

/** 折叠状态的持久化（与宽度分开：折叠不记录宽度，展开还能回到原值）。 */
export function useCollapsiblePanel(storageKey: string, initial = false): CollapsiblePanelApi {
  let saved = initial
  try {
    const raw = localStorage.getItem(storageKey)
    if (raw === '1') saved = true
    else if (raw === '0') saved = false
  } catch {
    // localStorage 不可用时用默认值
  }
  const collapsed = ref(saved)
  watch(collapsed, (value) => {
    try {
      localStorage.setItem(storageKey, value ? '1' : '0')
    } catch {
      // 同上，降级为仅本次会话
    }
  })
  function toggle(): void {
    collapsed.value = !collapsed.value
  }
  return { collapsed, toggle }
}
