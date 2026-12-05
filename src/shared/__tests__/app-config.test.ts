import { describe, expect, it } from 'vitest'
import * as shared from '@shared/app-config'
import * as mainTypes from '@main/agent/types'

/**
 * 防漂移守卫：`@shared/app-config` 是渲染层读取设置常量 / 默认值的入口，
 * 主进程侧 `@main/agent/types` 仍保留同名定义。两份必须始终一致——
 * 改了一处忘另一处会表现为「设置页默认值与实际生效值不同」这类极难排查的问题。
 *
 * 这里显式 import 主进程模块：未来若有人在 types.ts 顶层引入 node / electron 依赖，
 * 本测试会直接失败，从而提醒「这个模块不能再被共享代码依赖」。
 */

/** object → 可索引记录（测试断言用，避免 any）。 */
function recordOf(mod: object): Record<string, unknown> {
  return mod as unknown as Record<string, unknown>
}

const SHARED = recordOf(shared)
const MAIN = recordOf(mainTypes)

const DEFAULT_KEYS = [
  'DEFAULT_CHAT_DISPLAY_MODE',
  'DEFAULT_GLOBAL_SHORTCUT_ACCELERATOR',
  'DEFAULT_GLOBAL_SHORTCUT_ENABLED',
  'DEFAULT_AUTO_COMPRESS_ENABLED',
  'DEFAULT_AUTO_COMPRESS_THRESHOLD',
  'DEFAULT_PERMISSION_TIMEOUT_SEC',
  'DEFAULT_MAX_TURNS_PER_RUN',
  'DEFAULT_FIND_SKILL_SOURCE',
  'DEFAULT_SANDBOX_ESCALATION_ENABLED',
  'DEFAULT_VOICE_REGION',
  'DEFAULT_VOICE_LANGUAGE',
  'DEFAULT_VOICE_TTS_VOICE',
  'DEFAULT_VOICE_SILENCE_SEC',
  'DEFAULT_VOICE_FAST_CHANNEL',
  'DEFAULT_VOICE_TOOL_PHRASES',
  'VOICE_PRESETS',
  'SANDBOX_DEFAULT_NETWORK_ALLOWLIST',
  'THINKING_LEVELS'
] as const

const SETTING_KEYS_ALIAS = [
  'SETTING_DEFAULT_MODEL',
  'SETTING_DEFAULT_SYSTEM_PROMPT',
  'SETTING_DEFAULT_THINKING_LEVEL',
  'SETTING_CLOSE_TO_TRAY',
  'SETTING_ENABLED_TOOLS',
  'SETTING_FIND_SKILL_SOURCE',
  'SETTING_MAX_TURNS_PER_RUN',
  'SETTING_NOTIFICATIONS_ENABLED',
  'SETTING_MEMORY_ENABLED',
  'SETTING_SKILLS_ENABLED',
  'SETTING_KB_ENABLED',
  'SETTING_AUTO_COMPRESS_ENABLED',
  'SETTING_AUTO_COMPRESS_THRESHOLD',
  'SETTING_CHAT_DISPLAY_MODE',
  'SETTING_TITLE_BAR_MODE',
  'SETTING_GLOBAL_SHORTCUT_ENABLED',
  'SETTING_GLOBAL_SHORTCUT_ACCELERATOR',
  'SETTING_AGENT_ENV',
  'SETTING_PERMISSION_AUTO_APPROVE',
  'SETTING_PERMISSION_TIMEOUT_SEC',
  'SETTING_SANDBOX_ENABLED',
  'SETTING_SANDBOX_WRITABLE_ROOTS',
  'SETTING_SANDBOX_DENY_READ_ROOTS',
  'SETTING_SANDBOX_NETWORK_ALLOWLIST',
  'SETTING_SANDBOX_ESCALATION_ENABLED'
] as const

describe('@shared/app-config 与 @main/agent/types 的一致性', () => {
  it.each(DEFAULT_KEYS)('默认值 %s 两侧相同', (key) => {
    expect(SHARED[key]).toBeDefined()
    expect(MAIN[key]).toBeDefined()
    expect(SHARED[key]).toEqual(MAIN[key])
  })

  it.each(SETTING_KEYS_ALIAS)('设置键别名 %s 两侧相同', (key) => {
    expect(SHARED[key]).toBeDefined()
    expect(MAIN[key]).toBeDefined()
    expect(SHARED[key]).toBe(MAIN[key])
  })

  it('模型键序列化 / 反序列化往返一致', () => {
    const key = { provider: 'cfg-1', id: 'gpt-5' }
    expect(shared.parseModelKey(shared.formatModelKey(key))).toEqual(key)
    expect(shared.parseModelKey(null)).toBeNull()
    expect(shared.parseModelKey('')).toBeNull()
  })

  it('思考级别守卫与主进程一致', () => {
    for (const level of shared.THINKING_LEVELS) {
      expect(shared.isThinkingLevel(level)).toBe(true)
      expect(mainTypes.isThinkingLevel(level)).toBe(true)
    }
    expect(shared.isThinkingLevel('ultra')).toBe(false)
    expect(shared.isThinkingLevel(1)).toBe(false)
  })
})
