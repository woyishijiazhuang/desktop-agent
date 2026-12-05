import { describe, expect, it } from 'vitest'
import {
  MIN_CHAT_WIDTH,
  PANEL_SPLITTER_WIDTH,
  PREVIEW_OVERLAY_BREAKPOINT,
  previewMaxWidthFor,
  sidebarMaxWidthFor
} from '../layout'

/** 按三栏约束算实际主区宽度（侧栏取上限、预览取上限时最坏情况）。 */
function worstCaseMain(
  windowWidth: number,
  previewVisible: boolean
): { main: number; sidebar: number; preview: number } {
  const preview = previewVisible ? previewMaxWidthFor(windowWidth) : 0
  const sidebar = sidebarMaxWidthFor(windowWidth, preview, previewVisible)
  return { main: windowWidth - sidebar - PANEL_SPLITTER_WIDTH - preview, sidebar, preview }
}

describe('sidebarMaxWidthFor', () => {
  it('窗口够宽时侧栏落在 200–400 的舒适区', () => {
    expect(sidebarMaxWidthFor(1600, 0, false)).toBe(400)
    expect(sidebarMaxWidthFor(900, 0, false)).toBe(400)
  })

  it('窄窗口按主区保底收窄，但不低于最小宽度', () => {
    expect(sidebarMaxWidthFor(800, 0, false)).toBe(334)
    expect(sidebarMaxWidthFor(600, 0, false)).toBe(200)
  })

  it('预览打开时扣掉预览占位（仅占位布局生效的宽度段）', () => {
    // 1024 - 460 - 6 - 358 = 200
    expect(sidebarMaxWidthFor(1024, 358, true)).toBe(200)
    // 低于覆盖式断点：预览不占布局，不扣
    expect(sidebarMaxWidthFor(900, 500, true)).toBe(400)
  })
})

describe('previewMaxWidthFor', () => {
  it('宽窗口取 55% 与 760 的较小值', () => {
    expect(previewMaxWidthFor(1600)).toBe(760)
    expect(previewMaxWidthFor(1200)).toBe(534)
  })

  it('窄窗口给左侧让位，且不低于 320', () => {
    expect(previewMaxWidthFor(1024)).toBe(358)
    expect(previewMaxWidthFor(960)).toBe(320)
    expect(previewMaxWidthFor(800)).toBe(320)
  })
})

describe('三栏共存的主区保底', () => {
  it('预览打开、侧栏取上限时，主区不低于保底宽度', () => {
    for (const w of [PREVIEW_OVERLAY_BREAKPOINT, 1024, 1200, 1460, 1920]) {
      const { main, sidebar, preview } = worstCaseMain(w, true)
      // 320 是预览下限：窗口贴着覆盖式断点时允许略低于主区保底
      const floor = preview === 320 ? 320 : MIN_CHAT_WIDTH
      expect(main, `${w}px 窗口：侧栏 ${sidebar} + 预览 ${preview}`).toBeGreaterThanOrEqual(floor)
    }
  })

  it('没有预览时不占用宽度：侧栏回到舒适区上限', () => {
    const { main, sidebar } = worstCaseMain(1024, false)
    expect(sidebar).toBe(400)
    expect(main).toBe(1024 - 400 - PANEL_SPLITTER_WIDTH)
  })
})
