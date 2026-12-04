import type { SettingKey } from '@shared/setting-keys'
import { SETTING_KEYS } from '@shared/setting-keys'
import { db, type SettingRevisionSource } from '../database'
import { rendererClient } from '../infra/render-client'
import { isThemeColorKey } from '../infra/theme-palettes'
import { applyGlobalThemeColor, applyThemeMode } from './theme-service'
import { createLogger } from '../utils/log'

const log = createLogger('setting-writer')

/**
 * 设置写入的**唯一落点**（Agent 工具 / 撤回 / 后续 MCP 配置都走这里）。
 *
 * 为什么需要它：绝大多数设置只是 db.setSetting + 广播，但主题类要让主进程真的生效
 *（nativeTheme.themeSource / 向工作区窗口推 palette）。三处各写一遍必然分叉，
 * 所以收敛成一个函数：按 key 走对应路径，并统一登记审计。
 *
 * 审计只在「值确实变了」时记录；source 标明是用户操作还是 Agent 写的，
 * 撤回时按同样的路径写回旧值，避免「撤回后界面没变」的假成功。
 */
export function writeSettingValue(
  key: SettingKey,
  value: unknown,
  source: SettingRevisionSource
): void {
  const before = db.getSetting(key)
  if (sameValue(before, value)) return

  if (key === SETTING_KEYS.themeMode) {
    // applyThemeMode 内部已包含写库 + nativeTheme + 广播
    applyThemeMode(value as 'light' | 'dark' | 'system')
  } else if (key === SETTING_KEYS.themeColor) {
    if (typeof value === 'string' && isThemeColorKey(value)) {
      applyGlobalThemeColor(value)
    } else {
      throw new Error(`非法主题色：${String(value)}`)
    }
  } else {
    db.setSetting(key, value)
    rendererClient.settingsSync.settingChanged({ key, value })
  }

  db.addSettingRevision({ key, oldValue: before, newValue: value, source })
  log.info('设置已写入', { key, source })
}

/** 撤回一条审计记录：把值写回旧值并标记已撤回。 */
export function revertSettingRevision(id: string): {
  key: SettingKey
  source: SettingRevisionSource
} {
  const revision = db.getSettingRevision(id)
  if (!revision) throw new Error('修改记录不存在或已被清理')
  if (revision.revertedAt !== null) throw new Error('这条修改已经撤回过了')
  const key = revision.key as SettingKey

  if (revision.oldValue === undefined) {
    // 旧值不存在（原本未设置）：删除而非写空，避免留下「空字符串」影响默认值判定
    db.deleteSetting(key)
    rendererClient.settingsSync.settingChanged({ key, value: undefined })
  } else {
    writeSettingValue(key, revision.oldValue, 'user')
  }
  db.markSettingRevisionReverted(id)
  log.info('设置修改已撤回', { id, key })
  return { key, source: revision.source }
}

/** 浅比较：对象/数组按 JSON 比（设置值都是 JSON 可序列化的小结构）。 */
function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}
