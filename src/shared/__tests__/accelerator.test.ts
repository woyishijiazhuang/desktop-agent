import { describe, expect, it } from 'vitest'
import {
  buildAccelerator,
  formatAccelerator,
  isValidAccelerator,
  normalizeAccelerator
} from '@shared/accelerator'

describe('normalizeAccelerator', () => {
  it('规范化大小写、别名与修饰键顺序', () => {
    expect(normalizeAccelerator('shift+cmdorctrl+space')).toBe('CommandOrControl+Shift+Space')
    expect(normalizeAccelerator('Alt+Shift+Space')).toBe('Alt+Shift+Space')
    expect(normalizeAccelerator('option+space')).toBe('Alt+Space')
    expect(normalizeAccelerator('ctrl+alt+k')).toBe('CommandOrControl+Alt+K')
  })

  it('把 Command/Cmd 归一到 Super，Control 保留为 Control，Ctrl 视为平台主修饰键', () => {
    expect(normalizeAccelerator('cmd+shift+x')).toBe('Super+Shift+X')
    expect(normalizeAccelerator('control+shift+x')).toBe('Control+Shift+X')
    expect(normalizeAccelerator('ctrl+shift+x')).toBe('CommandOrControl+Shift+X')
  })

  it('支持功能键与特殊键别名', () => {
    expect(normalizeAccelerator('ctrl+f5')).toBe('CommandOrControl+F5')
    expect(normalizeAccelerator('alt+arrowup')).toBe('Alt+Up')
    expect(normalizeAccelerator('commandorcontrol+esc')).toBe('CommandOrControl+Escape')
  })

  it('拒绝无修饰键 / 多主键 / 空值', () => {
    expect(normalizeAccelerator('')).toBeNull()
    expect(normalizeAccelerator('space')).toBeNull()
    expect(normalizeAccelerator('CommandOrControl')).toBeNull()
    expect(normalizeAccelerator('CommandOrControl+A+B')).toBeNull()
    expect(normalizeAccelerator('CommandOrControl+NotAKey')).toBeNull()
  })
})

describe('isValidAccelerator', () => {
  it('与 normalizeAccelerator 保持一致', () => {
    expect(isValidAccelerator('CommandOrControl+Shift+Space')).toBe(true)
    expect(isValidAccelerator('A')).toBe(false)
  })
})

describe('buildAccelerator', () => {
  it('macOS 把 ⌘ 映射为 CommandOrControl，⌃ 映射为 Control', () => {
    expect(buildAccelerator({ key: ' ', metaKey: true, shiftKey: true }, true)).toBe(
      'CommandOrControl+Shift+Space'
    )
    expect(buildAccelerator({ key: 'k', ctrlKey: true }, true)).toBe('Control+K')
  })

  it('Windows/Linux 把 Ctrl 映射为 CommandOrControl', () => {
    expect(buildAccelerator({ key: ' ', ctrlKey: true, altKey: true }, false)).toBe(
      'CommandOrControl+Alt+Space'
    )
  })

  it('纯修饰键与无修饰键的按键返回 null（等待主键）', () => {
    expect(buildAccelerator({ key: 'Shift', shiftKey: true }, true)).toBeNull()
    expect(buildAccelerator({ key: 'a' }, true)).toBeNull()
  })
})

describe('formatAccelerator', () => {
  it('macOS 用符号连写，其他平台用 + 连接', () => {
    expect(formatAccelerator('CommandOrControl+Shift+Space', true)).toBe('⌘⇧空格')
    expect(formatAccelerator('CommandOrControl+Shift+Space', false)).toBe(
      'CommandOrControl+Shift+空格'
    )
  })
})
