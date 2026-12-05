import { describe, expect, it } from 'vitest'
import { ALL_SETTING_KEYS } from '@shared/setting-keys'
import { SETTING_LABELS } from '@shared/setting-labels'
import { SETTINGS_NAV_TABS, SETTINGS_TAB_KEYS, resolveSettingsNav } from '@shared/app-config'
import { SETTING_KEY_TABS, SETTINGS_SEARCH_INDEX, searchSettings } from '@shared/settings-search'

describe('SETTING_KEY_TABS', () => {
  it('每个设置键都有归属页面（Record 已强制，此处防止运行时漏项）', () => {
    for (const key of ALL_SETTING_KEYS) {
      expect(SETTING_KEY_TABS[key], key).toBeTruthy()
    }
  })
})

describe('导航结构', () => {
  it('左栏不含已合并的历史键', () => {
    expect(SETTINGS_NAV_TABS).not.toContain('usage')
    expect(SETTINGS_NAV_TABS).not.toContain('skills')
    expect(SETTINGS_NAV_TABS).not.toContain('mcp')
  })

  it('历史键仍合法，并映射到合并后的位置', () => {
    // 键仍在白名单里：老配置/Agent 指令不会因「未知值」被丢弃
    for (const key of ['usage', 'skills', 'mcp']) {
      expect(SETTINGS_TAB_KEYS).toContain(key)
    }
    expect(resolveSettingsNav('usage')).toEqual({ tab: 'models' })
    expect(resolveSettingsNav('skills')).toEqual({ tab: 'tools', section: 'skills' })
    expect(resolveSettingsNav('mcp')).toEqual({ tab: 'tools', section: 'mcp' })
  })

  it('新键原样返回，未知值返回 null', () => {
    expect(resolveSettingsNav('tools')).toEqual({ tab: 'tools' })
    expect(resolveSettingsNav('nope')).toBeNull()
  })

  it('左栏每一项都是合法 tab，且无重复', () => {
    for (const tab of SETTINGS_NAV_TABS) expect(SETTINGS_TAB_KEYS).toContain(tab)
    expect(new Set(SETTINGS_NAV_TABS).size).toBe(SETTINGS_NAV_TABS.length)
  })
})

describe('searchSettings', () => {
  it('按设置项名字命中，并给出可聚焦的键', () => {
    const [hit] = searchSettings('超时')
    expect(hit.title).toBe('工具确认超时')
    expect(hit.settingKey).toBe('permission.timeoutSec')
    expect(hit.tab).toBe('general')
  })

  it('按口语别名命中（不要求与标签逐字一致）', () => {
    expect(searchSettings('音色')[0].tab).toBe('voice')
    expect(searchSettings('配色')[0].title).toBe('主题色')
    expect(searchSettings('总是允许')[0].title).toBe('bash 白名单')
  })

  it('命中合并后的分段：技能 / MCP 都落在工具页', () => {
    const skill = searchSettings('安装技能')[0]
    expect(skill).toMatchObject({ tab: 'tools', section: 'skills' })
    const mcp = searchSettings('mcp 服务器')[0]
    expect(mcp.tab).toBe('tools')
    expect(mcp.section).toBe('mcp')
  })

  it('多词要求全部命中', () => {
    expect(searchSettings('语音 音色').length).toBeGreaterThan(0)
    expect(searchSettings('语音 沙箱')).toEqual([])
  })

  it('空查询与仅空白返回空，不返回整张索引', () => {
    expect(searchSettings('')).toEqual([])
    expect(searchSettings('   ')).toEqual([])
  })

  it('结果不超过 limit', () => {
    expect(searchSettings('模', 3).length).toBeLessThanOrEqual(3)
  })

  it('无 UI 的键不进索引（避免跳到页面却找不到控件）', () => {
    const keys = SETTINGS_SEARCH_INDEX.map((e) => e.settingKey).filter(Boolean)
    expect(keys).not.toContain('ui.settingsTab')
    expect(keys).not.toContain('agent.agentMdInjectionChars')
    expect(keys).not.toContain('enabledTools')
  })

  it('索引里的每个键都有 index 可跳到合法页面', () => {
    for (const entry of SETTINGS_SEARCH_INDEX) {
      expect(SETTINGS_TAB_KEYS).toContain(entry.tab)
      if (entry.settingKey) expect(SETTING_LABELS[entry.settingKey]).toBeTruthy()
    }
  })
})
