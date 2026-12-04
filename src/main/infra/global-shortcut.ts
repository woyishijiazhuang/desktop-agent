import { globalShortcut } from 'electron'
import { normalizeAccelerator } from '@shared/accelerator'
import { db } from '../database'
import {
  DEFAULT_GLOBAL_SHORTCUT_ACCELERATOR,
  DEFAULT_GLOBAL_SHORTCUT_ENABLED,
  SETTING_GLOBAL_SHORTCUT_ACCELERATOR,
  SETTING_GLOBAL_SHORTCUT_ENABLED
} from '../agent/types'
import { createLogger } from '../utils/log'
import { toggleMainWindow } from '../services/window-service'

const log = createLogger('shortcut')

/** 全局快捷键的运行状态（渲染层用于展示「已生效 / 被占用」）。 */
export interface GlobalShortcutStatus {
  enabled: boolean
  /** 规范化后的组合键（Electron Accelerator）。 */
  accelerator: string
  /** 当前是否真的注册成功（关闭或被其他应用占用时为 false）。 */
  registered: boolean
  /** 未生效原因（仅在 enabled 且未注册时出现）。 */
  error?: string
}

/** 当前已注册的组合键（unregister 需精确匹配，避免误伤其他 globalShortcut）。 */
let registeredAccelerator: string | null = null

/** 读取持久化配置并兜底（非法值回退默认）。 */
function readConfig(): { enabled: boolean; accelerator: string } {
  const enabledRaw = db.getSetting<boolean>(SETTING_GLOBAL_SHORTCUT_ENABLED)
  const enabled = typeof enabledRaw === 'boolean' ? enabledRaw : DEFAULT_GLOBAL_SHORTCUT_ENABLED
  const saved = db.getSetting<string>(SETTING_GLOBAL_SHORTCUT_ACCELERATOR)
  const accelerator =
    (typeof saved === 'string' ? normalizeAccelerator(saved) : null) ??
    DEFAULT_GLOBAL_SHORTCUT_ACCELERATOR
  return { enabled, accelerator }
}

function unregisterCurrent(): void {
  if (!registeredAccelerator) return
  try {
    globalShortcut.unregister(registeredAccelerator)
  } catch (err) {
    log.warn('注销全局快捷键失败', {
      accelerator: registeredAccelerator,
      error: err instanceof Error ? err.message : String(err)
    })
  }
  registeredAccelerator = null
}

/**
 * 按当前设置重新注册全局快捷键（幂等）。
 * 呼出行为复用托盘逻辑：窗口可见则隐藏，否则显示并聚焦（豆包/ChatGPT 同款）。
 */
export function applyGlobalShortcut(): GlobalShortcutStatus {
  unregisterCurrent()
  const { enabled, accelerator } = readConfig()
  if (!enabled) return { enabled, accelerator, registered: false }
  try {
    const ok = globalShortcut.register(accelerator, toggleMainWindow)
    if (ok) {
      registeredAccelerator = accelerator
      log.info('全局快捷键已注册', { accelerator })
      return { enabled, accelerator, registered: true }
    }
    log.warn('全局快捷键注册失败（可能被占用）', { accelerator })
    return {
      enabled,
      accelerator,
      registered: false,
      error: '快捷键已被系统或其他应用占用，请换一个组合'
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    log.warn('全局快捷键注册异常', { accelerator, error: message })
    return { enabled, accelerator, registered: false, error: message }
  }
}

/** 读取当前状态（不重新注册；用于设置页首屏展示）。 */
export function getGlobalShortcutStatus(): GlobalShortcutStatus {
  const { enabled, accelerator } = readConfig()
  return {
    enabled,
    accelerator,
    registered: enabled && registeredAccelerator === accelerator
  }
}

/** 应用退出前释放（避免残留的系统级占用）。 */
export function disposeGlobalShortcut(): void {
  unregisterCurrent()
  globalShortcut.unregisterAll()
}
