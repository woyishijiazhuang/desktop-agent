import { IpcService } from 'electron-ipc-service/renderer'
import { SETTING_KEYS } from '@shared/setting-keys'
import { useSettingsStore } from '../store/useSettingsStore'
import { useThemeStore } from '../store/useThemeStore'

/** 设置变更同步载荷（key 为 settings 表键）。 */
export interface SettingChangedPayload {
  key: string
  value: unknown
}

/**
 * 设置变更同步服务：main 进程在 db.setSetting 后经
 * rendererClient.settingsSync.settingChanged 广播到全部窗口，
 * 各窗口据此刷新内存设置（多窗口下设置全局共享、实时同步）。
 */
export class SettingsSyncService extends IpcService {
  static override readonly namespace = 'settingsSync'

  /** 设置项变更（广播到所有窗口，含发起方自身；幂等刷新）。 */
  settingChanged(payload: SettingChangedPayload): void {
    useSettingsStore().handleSettingChanged(payload.key, payload.value)
    // 主题模式是主题 store 的状态（设置页单选绑定它），单独同步一次
    if (payload.key === SETTING_KEYS.themeMode) {
      useThemeStore().syncMode(payload.value as 'light' | 'dark' | 'system')
    }
  }
}
