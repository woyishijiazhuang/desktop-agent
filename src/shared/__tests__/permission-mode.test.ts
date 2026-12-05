import { describe, expect, it } from 'vitest'
import {
  DEFAULT_SESSION_PERMISSION_MODE,
  SESSION_PERMISSION_MODES,
  SESSION_PERMISSION_OPTIONS,
  isSessionPermissionMode,
  sessionPermissionHint,
  sessionPermissionLabel
} from '@shared/permission-mode'

/**
 * 档位表是「界面下拉」与「主进程判定」共用的真源，漏一项就会出现
 * 「界面能选、后端不认识」或反过来的静默不一致，所以逐项对齐。
 */
describe('permission-mode', () => {
  it('默认档位是每次确认（与历史行为一致）', () => {
    expect(DEFAULT_SESSION_PERMISSION_MODE).toBe('ask')
    expect(SESSION_PERMISSION_MODES).toContain(DEFAULT_SESSION_PERMISSION_MODE)
  })

  it('每个档位都有 label 与 hint，且与枚举一一对应', () => {
    expect(SESSION_PERMISSION_OPTIONS.map((o) => o.value)).toEqual([...SESSION_PERMISSION_MODES])
    for (const option of SESSION_PERMISSION_OPTIONS) {
      expect(option.label.length).toBeGreaterThan(0)
      expect(option.hint.length).toBeGreaterThan(0)
    }
  })

  it('只认枚举内的值（防止 IPC 传入任意字符串）', () => {
    expect(isSessionPermissionMode('readonly')).toBe(true)
    expect(isSessionPermissionMode('ask')).toBe(true)
    expect(isSessionPermissionMode('review')).toBe(true)
    expect(isSessionPermissionMode('auto')).toBe(true)
    expect(isSessionPermissionMode('full')).toBe(false)
    expect(isSessionPermissionMode(undefined)).toBe(false)
    expect(isSessionPermissionMode(1)).toBe(false)
  })

  it('档位按「保守 → 放开」排列，AI 审核夹在每次确认与免确认之间', () => {
    expect([...SESSION_PERMISSION_MODES]).toEqual(['readonly', 'ask', 'review', 'auto'])
  })

  it('label / hint 对未知值回落到默认档位而不是空串', () => {
    const bogus = 'yolo' as never
    expect(sessionPermissionLabel(bogus)).toBe('每次确认')
    expect(sessionPermissionHint(bogus)).toBe(sessionPermissionHint('ask'))
  })
})
