/**
 * 三栏布局（会话栏 / 聊天主区 / 预览面板）的宽度约束。
 *
 * 单独成文件的原因：这几个数字原先分别写在 ChatView（侧栏上限）、
 * FilePreviewPanel（预览上限）、useResizablePanel 的调用参数里，彼此不知道对方的保底，
 * 于是「1024px 窗口 + 打开预览」会把聊天区压到 200px 以下、输入框工具条被面板盖住。
 * 现在只有一份，任何一处调整都会同时约束另外两栏。
 */

/** 聊天主区最小宽度：再小输入框的三段工具条与消息正文就不可用了。 */
export const MIN_CHAT_WIDTH = 460

/** 会话栏最小 / 最大宽度（可拖范围）。 */
export const SIDEBAR_MIN_WIDTH = 200
export const SIDEBAR_MAX_WIDTH = 400

/** 会话栏与主区之间的拖拽条宽度（视觉 4px + 命中余量）。 */
export const PANEL_SPLITTER_WIDTH = 6

/** 预览面板宽度范围。 */
export const PREVIEW_MIN_WIDTH = 320
export const PREVIEW_MAX_WIDTH = 760

/** 窗口低于此宽度时预览改为覆盖式抽屉，不再挤压主区（与 FilePreviewPanel 的媒体查询一致）。 */
export const PREVIEW_OVERLAY_BREAKPOINT = 960

/** 预览占位的「不可侵占」总量：最窄会话栏 + 分隔条 + 主区保底。 */
export const PREVIEW_RESERVED_WIDTH = SIDEBAR_MIN_WIDTH + PANEL_SPLITTER_WIDTH + MIN_CHAT_WIDTH

/**
 * 会话栏最大宽度（随窗口与预览占位实时变化）。
 * 保证「会话栏 + 分隔条 + 预览 + 聊天主区 ≥ MIN_CHAT_WIDTH」，
 * 只是会话栏自身还有 200–400 的舒适区，窗口过窄时优先保主区。
 */
export function sidebarMaxWidthFor(
  windowWidth: number,
  previewWidth: number,
  previewVisible: boolean
): number {
  const preview = previewVisible && windowWidth >= PREVIEW_OVERLAY_BREAKPOINT ? previewWidth : 0
  const room = windowWidth - MIN_CHAT_WIDTH - PANEL_SPLITTER_WIDTH - preview
  return Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, room))
}

/**
 * 预览面板最大宽度：窗口 55% 与 760 取小，并给左侧留出
 * 「会话栏最小 + 分隔条 + 聊天主区保底」；极窄时保底 320（此时已切覆盖式抽屉）。
 */
export function previewMaxWidthFor(windowWidth: number): number {
  const byWindow = Math.min(windowWidth * 0.55, windowWidth - PREVIEW_RESERVED_WIDTH)
  return Math.max(PREVIEW_MIN_WIDTH, Math.min(PREVIEW_MAX_WIDTH, byWindow))
}
