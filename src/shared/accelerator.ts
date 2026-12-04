/**
 * 全局快捷键（Electron Accelerator）的解析 / 规范化和展示。
 *
 * 放在 shared 供主进程（globalShortcut.register）与渲染进程（设置页录制）共用，
 * 保证「界面录出来的字符串」与「主进程注册的字符串」始终是同一份规范：
 *   - 修饰键统一成 CommandOrControl / Control / Alt / Shift / Super（顺序固定）
 *   - 主键统一大小写与别名（space → Space、esc → Escape、arrowup → Up）
 *   - 至少一个修饰键（避免把单个字母注册成全局快捷键，抢掉所有应用的输入）
 */

/** 支持的修饰键（规范化后的名字，数组顺序即输出顺序）。 */
const MODIFIERS = ['CommandOrControl', 'Super', 'Control', 'Alt', 'Shift'] as const

/** 修饰键别名 → 规范名。ctrl 按「平台主修饰键」处理（macOS 上是 ⌘），与常见配置习惯一致。 */
const MODIFIER_ALIASES: Record<string, (typeof MODIFIERS)[number]> = {
  commandorcontrol: 'CommandOrControl',
  cmdorctrl: 'CommandOrControl',
  ctrl: 'CommandOrControl',
  command: 'Super',
  cmd: 'Super',
  meta: 'Super',
  super: 'Super',
  control: 'Control',
  alt: 'Alt',
  option: 'Alt',
  altgr: 'Alt',
  shift: 'Shift'
}

/** 主键别名 → 规范名（小写匹配）。 */
const KEY_ALIASES: Record<string, string> = {
  space: 'Space',
  spacebar: 'Space',
  esc: 'Escape',
  escape: 'Escape',
  enter: 'Enter',
  return: 'Enter',
  tab: 'Tab',
  backspace: 'Backspace',
  delete: 'Delete',
  del: 'Delete',
  insert: 'Insert',
  ins: 'Insert',
  up: 'Up',
  arrowup: 'Up',
  down: 'Down',
  arrowdown: 'Down',
  left: 'Left',
  arrowleft: 'Left',
  right: 'Right',
  arrowright: 'Right',
  home: 'Home',
  end: 'End',
  pageup: 'PageUp',
  pagedown: 'PageDown',
  plus: 'Plus',
  '=': 'Plus',
  capslock: 'Capslock',
  numlock: 'Numlock',
  scrolllock: 'Scrolllock',
  printscreen: 'PrintScreen'
}

/** 单个主键归一化：别名表 → F1~F24 → 单字符；无法识别返回 null。 */
function normalizeKey(raw: string): string | null {
  // 空格键的 KeyboardEvent.key 就是单个空格字符，先于 trim 处理
  if (raw === ' ') return 'Space'
  const key = raw.trim()
  if (!key) return null
  const alias = KEY_ALIASES[key.toLowerCase()]
  if (alias) return alias
  // F1 ~ F24
  const fn = /^f([1-9]|1\d|2[0-4])$/i.exec(key)
  if (fn) return `F${fn[1]}`
  // 单个可打印字符（字母统一大写；数字/符号原样）
  if ([...key].length === 1) {
    const ch = key
    if (ch === '+') return 'Plus'
    if (ch.toUpperCase() !== ch.toLowerCase()) return ch.toUpperCase()
    if (/^[0-9]$/.test(ch)) return ch
    if (/^[!-~]$/.test(ch)) return ch
  }
  return null
}

/**
 * 将任意写法的快捷键规范化为 Electron Accelerator 字符串。
 * 非法（缺主键 / 无修饰键 / 多个主键）返回 null。
 */
export function normalizeAccelerator(input: string): string | null {
  if (typeof input !== 'string') return null
  const parts = input
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean)
  if (parts.length < 2) return null

  const modifiers = new Set<string>()
  let key: string | null = null
  for (const part of parts) {
    const modifier = MODIFIER_ALIASES[part.toLowerCase()]
    if (modifier) {
      modifiers.add(modifier)
      continue
    }
    const normalized = normalizeKey(part)
    if (!normalized || key !== null) return null
    key = normalized
  }
  if (!key || modifiers.size === 0) return null

  const ordered = MODIFIERS.filter((m) => modifiers.has(m))
  return [...ordered, key].join('+')
}

/** 快捷键字符串是否合法。 */
export function isValidAccelerator(input: string): boolean {
  return normalizeAccelerator(input) !== null
}

/** 录制键盘事件所需的修饰/按键状态（避免依赖 DOM 类型，便于单测）。 */
export interface KeyboardChord {
  key: string
  metaKey?: boolean
  ctrlKey?: boolean
  altKey?: boolean
  shiftKey?: boolean
}

/** 纯修饰键按下（等待主键）时应返回 null。 */
const PURE_MODIFIER_KEYS = new Set(['Meta', 'Control', 'Alt', 'Shift', 'CapsLock', 'OS'])

/**
 * 键盘事件 → 规范化快捷键。
 * macOS：⌘ → CommandOrControl（跨平台同义），⌃ → Control；
 * 其他平台：Ctrl → CommandOrControl，Win 键 → Super。
 */
export function buildAccelerator(chord: KeyboardChord, isMac: boolean): string | null {
  const { key } = chord
  if (!key || PURE_MODIFIER_KEYS.has(key)) return null

  const modifiers: string[] = []
  if (isMac) {
    if (chord.metaKey) modifiers.push('CommandOrControl')
    if (chord.ctrlKey) modifiers.push('Control')
  } else {
    if (chord.ctrlKey) modifiers.push('CommandOrControl')
    if (chord.metaKey) modifiers.push('Super')
  }
  if (chord.altKey) modifiers.push('Alt')
  if (chord.shiftKey) modifiers.push('Shift')

  const normalizedKey = normalizeKey(key)
  if (!normalizedKey || modifiers.length === 0) return null
  return [...modifiers, normalizedKey].join('+')
}

const MAC_SYMBOLS: Record<string, string> = {
  CommandOrControl: '⌘',
  Control: '⌃',
  Alt: '⌥',
  Shift: '⇧',
  Super: '⌘'
}

const KEY_LABELS: Record<string, string> = {
  Space: '空格',
  Escape: 'Esc',
  Enter: '回车',
  Tab: 'Tab',
  Backspace: '⌫',
  Delete: 'Del',
  Up: '↑',
  Down: '↓',
  Left: '←',
  Right: '→'
}

/** 快捷键的可读展示（macOS 用符号连写，其他平台用 + 连接）。 */
export function formatAccelerator(accelerator: string, isMac: boolean): string {
  const parts = accelerator.split('+').filter(Boolean)
  if (parts.length === 0) return ''
  const label = (p: string): string => KEY_LABELS[p] ?? p
  if (!isMac) return parts.map(label).join('+')
  const modifiers = parts.slice(0, -1).map((p) => MAC_SYMBOLS[p] ?? p)
  return `${modifiers.join('')}${label(parts[parts.length - 1])}`
}
