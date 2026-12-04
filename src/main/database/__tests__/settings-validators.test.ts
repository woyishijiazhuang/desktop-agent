import { describe, expect, it } from 'vitest'
import * as agentTypes from '@main/agent/types'
import { isRegisteredSettingKey } from '../settings'

/**
 * 守卫测试：settings 表写入走白名单（SETTING_VALIDATORS），未注册的 key 会直接抛
 * 「未知的设置项」。新增 SETTING_* 常量却忘记注册时，界面上表现为「配置项无法写入」，
 * 这里用静态枚举提前拦住。
 */

/** agent/types.ts 导出的全部 SETTING_* key 常量。 */
const agentSettingKeys = Object.entries(agentTypes)
  .filter(([name, value]) => name.startsWith('SETTING_') && typeof value === 'string')
  .map(([name, value]) => ({ name, key: value as string }))

/** 不在 agent/types.ts 里定义、但同样写库的 key（见注释中的定义位置）。 */
const EXTERNAL_SETTING_KEYS = [
  'webSearchApiKey', // agent/model/web-search-config.ts SETTING_WEB_SEARCH_API_KEY
  'window.alwaysOnTop', // infra/window-manager.ts SETTING_ALWAYS_ON_TOP
  'workspace.openWindows' // infra/window-manager.ts SETTING_OPEN_WORKSPACES
]

describe('settings 白名单注册', () => {
  it('能枚举到 agent/types.ts 中的设置 key（防止枚举失效导致测试空转）', () => {
    expect(agentSettingKeys.length).toBeGreaterThan(20)
  })

  it.each(agentSettingKeys)('$name（$key）已在 SETTING_VALIDATORS 注册', ({ key }) => {
    expect(isRegisteredSettingKey(key)).toBe(true)
  })

  it.each(EXTERNAL_SETTING_KEYS)('%s 已在 SETTING_VALIDATORS 注册', (key) => {
    expect(isRegisteredSettingKey(key)).toBe(true)
  })

  it('未注册的 key 一律不通过', () => {
    expect(isRegisteredSettingKey('not.a.real.key')).toBe(false)
  })
})
