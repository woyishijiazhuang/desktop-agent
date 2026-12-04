import { describe, expect, it } from 'vitest'
import * as agentTypes from '@main/agent/types'
import { ALL_SETTING_KEYS, SETTING_KEYS } from '@shared/setting-keys'
import { isRegisteredSettingKey } from '../settings'

/**
 * 守卫测试：settings 写入的键清单唯一真源是 `@shared/setting-keys`，
 * 校验表类型为 `Record<SettingKey, Validator>`，漏写 / 写错在 typecheck 阶段就会失败。
 * 这里再做运行时兜底断言，防止有人用 `as` 绕过类型检查后悄悄留下不一致。
 */

/** agent/types.ts 导出的全部 SETTING_* key 常量。 */
const agentSettingKeys = Object.entries(agentTypes)
  .filter(([name, value]) => name.startsWith('SETTING_') && typeof value === 'string')
  .map(([name, value]) => ({ name, key: value as string }))

/** 不在 agent/types.ts 里定义、但同样写库的常量（各自模块内定义）。 */
const EXTERNAL_SETTING_KEYS = [
  'webSearchApiKey', // agent/model/web-search-config.ts SETTING_WEB_SEARCH_API_KEY
  'window.alwaysOnTop', // infra/window-manager.ts SETTING_ALWAYS_ON_TOP
  'workspace.openWindows' // infra/window-manager.ts SETTING_OPEN_WORKSPACES
]

describe('settings 键清单唯一真源', () => {
  it('能枚举到 agent/types.ts 中的设置 key（防止枚举失效导致测试空转）', () => {
    expect(agentSettingKeys.length).toBeGreaterThan(20)
  })

  it('键清单本身没有重复值（复制粘贴写错会在这里暴露）', () => {
    expect(new Set(ALL_SETTING_KEYS).size).toBe(ALL_SETTING_KEYS.length)
  })

  it.each(Object.entries(SETTING_KEYS))('%s 已在 SETTING_VALIDATORS 注册', (_name, key) => {
    expect(isRegisteredSettingKey(key)).toBe(true)
  })

  it.each(agentSettingKeys)('$name（$key）派生自 SETTING_KEYS 而非手写字面量', ({ key }) => {
    expect(ALL_SETTING_KEYS).toContain(key)
  })

  it.each(EXTERNAL_SETTING_KEYS)('%s 已纳入 SETTING_KEYS', (key) => {
    expect(ALL_SETTING_KEYS).toContain(key)
  })

  it('未登记的 key 一律不通过', () => {
    expect(isRegisteredSettingKey('not.a.real.key')).toBe(false)
  })
})
