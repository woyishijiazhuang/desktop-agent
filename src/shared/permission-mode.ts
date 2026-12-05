/**
 * 会话级权限档位（输入框工具条上那颗胶囊）。
 *
 * 四档对应用户的四种真实意图，而不是照搬竞品的名字：
 * - readonly：这次只想问问 / 看看，别动我的文件；
 * - ask     ：默认。危险操作逐次确认，边界内的写入直接放行；
 * - review  ：逐次确认太吵、全放开又不放心，先让 AI 判一遍风险；
 * - auto    ：接下来一段连续操作别再问我（破坏性命令与应用自配置仍除外）。
 *
 * 为什么不做「完全访问」：现有沙箱把「可写范围」与「是否确认」分成两件事，
 * 让一个档位同时放开两者会绕过沙箱红线（见 sandbox.ts）。档位只影响**确认**，
 * 不改变可写边界；需要越界写仍然走提权申请。
 *
 * review 档同样只影响确认：AI 放行不写白名单、不扩可写根，破坏性命令与改设置不参与
 * 审核（见 permission.ts 的 hardAsk 分支），失败/超时一律降级为人工确认。
 */
export const SESSION_PERMISSION_MODES = ['readonly', 'ask', 'review', 'auto'] as const

export type SessionPermissionMode = (typeof SESSION_PERMISSION_MODES)[number]

/** 默认档位：每次确认（与历史行为一致，也是重启后的回落值）。 */
export const DEFAULT_SESSION_PERMISSION_MODE: SessionPermissionMode = 'ask'

export interface SessionPermissionOption {
  value: SessionPermissionMode
  label: string
  /** 一句话说明「选它会发生什么」，直接显示在下拉里。 */
  hint: string
}

export const SESSION_PERMISSION_OPTIONS: readonly SessionPermissionOption[] = [
  {
    value: 'readonly',
    label: '只读',
    hint: '只能查看与搜索，不写文件、不执行命令'
  },
  {
    value: 'ask',
    label: '每次确认',
    hint: '危险操作逐次询问；工作区内写入直接放行'
  },
  {
    value: 'review',
    label: 'AI 辅助审核',
    hint: '先由 AI 判风险；低风险自动放行，其余仍问你'
  },
  {
    value: 'auto',
    label: '免确认',
    hint: '自动放行；破坏性命令与修改设置仍需确认'
  }
]

export function isSessionPermissionMode(value: unknown): value is SessionPermissionMode {
  return SESSION_PERMISSION_MODES.includes(value as SessionPermissionMode)
}

/** 档位 → 展示名（未知值回落到默认档位的名字，避免界面出现空标签）。 */
export function sessionPermissionLabel(mode: SessionPermissionMode): string {
  return optionOf(mode)?.label ?? optionOf(DEFAULT_SESSION_PERMISSION_MODE)!.label
}

/** 档位 → 一句话说明。 */
export function sessionPermissionHint(mode: SessionPermissionMode): string {
  return optionOf(mode)?.hint ?? optionOf(DEFAULT_SESSION_PERMISSION_MODE)!.hint
}

function optionOf(mode: SessionPermissionMode): SessionPermissionOption | undefined {
  return SESSION_PERMISSION_OPTIONS.find((o) => o.value === mode)
}
