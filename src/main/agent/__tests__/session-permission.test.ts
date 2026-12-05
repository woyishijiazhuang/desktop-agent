import { afterEach, describe, expect, it } from 'vitest'
import {
  clearSessionPermissionMode,
  getSessionPermissionMode,
  readonlyBlocksTool,
  setSessionPermissionMode
} from '../runtime/session-permission'

describe('session-permission', () => {
  afterEach(() => {
    clearSessionPermissionMode('s1')
    clearSessionPermissionMode('s2')
  })

  it('未知会话回落到默认档位', () => {
    expect(getSessionPermissionMode('s1')).toBe('ask')
  })

  it('按会话隔离：一个会话切到免确认不影响另一个', () => {
    setSessionPermissionMode('s1', 'auto')
    expect(getSessionPermissionMode('s1')).toBe('auto')
    expect(getSessionPermissionMode('s2')).toBe('ask')
  })

  it('切回默认档位时清掉记录（不在 Map 里留一份冗余状态）', () => {
    setSessionPermissionMode('s1', 'readonly')
    setSessionPermissionMode('s1', 'ask')
    expect(getSessionPermissionMode('s1')).toBe('ask')
  })

  it('清理后回到默认（会话删除/驱逐后不复用上次姿态）', () => {
    setSessionPermissionMode('s1', 'auto')
    clearSessionPermissionMode('s1')
    expect(getSessionPermissionMode('s1')).toBe('ask')
  })
})

/**
 * 只读档位的拦截边界：写与执行全拦，只读命令放行。
 * 这条规则是「只读」这个选项的唯一保障，放宽了用户就会以为没写、实际写了。
 */
describe('readonlyBlocksTool', () => {
  it('只读档位拦截写文件、编辑、非只读命令、技能安装与 MCP 调用', () => {
    for (const tool of ['write_file', 'edit_file', 'bash', 'install_skill', 'mcp_call']) {
      expect(readonlyBlocksTool('readonly', tool, false)).toBe(true)
    }
  })

  it('只读档位放行只读命令（用户是想看，不是不许看）', () => {
    expect(readonlyBlocksTool('readonly', 'bash', true)).toBe(false)
  })

  it('非只读档位一律不拦截（拦截交给后续确认流程）', () => {
    expect(readonlyBlocksTool('ask', 'write_file', false)).toBe(false)
    expect(readonlyBlocksTool('auto', 'bash', false)).toBe(false)
  })
})
