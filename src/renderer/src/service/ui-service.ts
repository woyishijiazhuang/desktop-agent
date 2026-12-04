import { IpcService } from 'electron-ipc-service/renderer'
import { useWindowStore } from '../store/useWindowStore'
import type { WindowState } from 'src/main/services/window-service'
import { showToast } from '../utils/toast'
import type { ShowToastOptions } from '../utils/toast'
import type { SettingsTabKey } from '@main/agent/types'

export type { SettingsTabKey }

/** 托盘动作 → 渲染侧事件名。App.vue 监听后执行导航/新建对话。
 * 不在此处直接 import vue-router/.vue：service/ 目录会被 tsconfig.node.json 纳入
 * plain tsc 检查，跨到 .vue 会解析失败（见 tsconfig.node.json include）。
 */
export const TRAY_ACTION_EVENT = 'tray-action'

/** 设置页 tab 导航 → 渲染侧事件名。SettingsView 监听后切换 activeTab（跨窗口导航用）。
 * 仅用于设置窗口已打开时的实时切换；首次创建由 settings 的 ui.settingsTab 恢复（见 openSettingsTab）。 */
export const SETTINGS_TAB_EVENT = 'settings-tab'

/**
 * 设置项聚焦 → 渲染侧事件名（detail 为 settings 表键）。
 * Agent 只负责「把用户带到对的输入框」（如 API Key），值仍由用户亲手输入。
 */
export const SETTING_FOCUS_EVENT = 'setting-focus'

/** 托盘动作类型。 */
export type TrayAction = 'new-chat' | 'open-settings'

export class UiService extends IpcService {
  static override readonly namespace = 'ui'

  /** main 进程经 rendererClient.ui.showToast(options) 弹出全局 toast。 */
  showToast(options: ShowToastOptions): void {
    showToast(options)
  }

  async windowStateChange(state: WindowState): Promise<void> {
    const windowStore = useWindowStore()
    Object.assign(windowStore.state, state)
  }

  /** 托盘菜单动作（main 进程已确保窗口显示，此处仅转发给 App.vue 处理）。 */
  trayAction(action: TrayAction): void {
    window.dispatchEvent(new CustomEvent<TrayAction>(TRAY_ACTION_EVENT, { detail: action }))
  }

  /**
   * 设置窗口 tab 导航（跨窗口）：工作区窗口点击「管理工作区」等入口时，
   * main 进程确保设置窗口打开后定向推送，SettingsView 据此切换 activeTab。
   * 首次创建设置窗口时的兜底由 settings 的 ui.settingsTab 持久化承担（见 window.openSettingsTab）。
   */
  settingsTab(tab: SettingsTabKey): void {
    window.dispatchEvent(new CustomEvent<SettingsTabKey>(SETTINGS_TAB_EVENT, { detail: tab }))
  }

  /** 聚焦某个设置输入框（设置页把 data-setting-key 挂到对应控件上）。 */
  focusSetting(key: string): void {
    window.dispatchEvent(new CustomEvent<string>(SETTING_FOCUS_EVENT, { detail: key }))
  }
}
