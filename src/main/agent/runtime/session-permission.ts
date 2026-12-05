import {
  DEFAULT_SESSION_PERMISSION_MODE,
  type SessionPermissionMode
} from '@shared/permission-mode'
import { createLogger } from '../../utils/log'

const log = createLogger('permission')

/**
 * 会话 → 权限档位。
 *
 * 只存内存，不落库：档位是「这一轮对话怎么对待危险操作」的临时姿态，
 * 重启后回到默认的「每次确认」是更安全的行为（用户不会因为上周开过免确认，
 * 今天重新打开应用就失去确认弹窗）。
 *
 * 生命周期与会话的其它放行记录一致：会话删除 / 驱逐时由 clearSessionPermissions 清理，
 * 防止 sessionId 复用时把上一轮的姿态带过来。
 */
const modes = new Map<string, SessionPermissionMode>()

export function getSessionPermissionMode(sessionId: string): SessionPermissionMode {
  return modes.get(sessionId) ?? DEFAULT_SESSION_PERMISSION_MODE
}

export function setSessionPermissionMode(sessionId: string, mode: SessionPermissionMode): void {
  if (mode === DEFAULT_SESSION_PERMISSION_MODE) {
    modes.delete(sessionId)
    log.info('会话权限档位回到默认', { sessionId, mode })
    return
  }
  modes.set(sessionId, mode)
  log.info('会话权限档位变更', { sessionId, mode })
}

export function clearSessionPermissionMode(sessionId: string): void {
  modes.delete(sessionId)
}

/**
 * 只读档位下是否拦截某个工具。
 *
 * 唯一例外是 bash 的只读简单命令（ls / git status 等）：用户选「只读」是「别动我的东西」，
 * 不是「不许看」。把例外放在这里而不是散在钩子里，是为了让这条规则可以被单测固定住——
 * 一旦有人放宽「只读」，测试会先红。
 */
export function readonlyBlocksTool(
  mode: SessionPermissionMode,
  toolName: string,
  isReadonlyCommand: boolean
): boolean {
  if (mode !== 'readonly') return false
  return !(toolName === 'bash' && isReadonlyCommand)
}
