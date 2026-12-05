/**
 * 工具卡片「详情区」折叠状态的唯一真源（纯函数，便于测试与复用）。
 *
 * 用户反馈过的问题：同一屏卡片有的展开、有的收起，看不出规律。原因不是某个开关错了，
 * 而是「谁在什么时候改变状态」散落在多个 watcher 里：
 * - 吐过实时输出的步会自动展开，跑完却没人收回 → 这些卡一直张着；
 * - 失败的卡在挂载时也会自动摊开（把陈年报错一起撑开）；
 * - 用户点过的卡又被自动规则覆盖。
 *
 * 现在收敛成一套显式规则：
 * 1. 默认收起；
 * 2. 有实时输出 → 自动展开；该步正常结束 → 自动收回；
 * 3. 本轮仍在进行时失败 → 自动展开（failure-first）；
 * 4. 本轮结束 → 自动展开的一律收回（失败也收，行上仍有红色「失败」标记）；
 * 5. 用户点过头部 → 以用户为准，自动规则不再干预；
 * 6. 切换简约/详细 → 回到默认态（只有「正在跑且有输出 / 本轮失败」的才展开）。
 *
 * 所以任一时刻的可见规律是：结束的对话里全部收起；跑着的这一轮里，正在吐字或刚失败的
 * 那一步张开。不会再出现「一半开一半关」。
 */
export interface FoldState {
  expanded: boolean
  /** 用户手动点过：自动展开/收回让位，直到切换展示模式 */
  userToggled: boolean
  /** 当前展开由自动规则触发（可被自动收回）；用户点开的为 false */
  autoExpanded: boolean
}

export type FoldEvent =
  /** 收到了实时输出（tool_execution_update） */
  | { type: 'stream' }
  /** 该步正常结束（completed） */
  | { type: 'step-done' }
  /** 本轮仍在进行时失败 */
  | { type: 'error-live' }
  /** 本轮结束（仍在跑 → 已停） */
  | { type: 'turn-idle' }
  /** 可展开内容出现/消失 */
  | { type: 'can-expand'; canExpand: boolean }
  /** 用户点击头部 */
  | { type: 'toggle'; canExpand: boolean }
  /** 切换简约/详细：重置为用户默认视角 */
  | { type: 'mode-switch'; streaming: boolean; liveError: boolean }

export function initialFold(): FoldState {
  return { expanded: false, userToggled: false, autoExpanded: false }
}

/**
 * 这一步的失败是否属于「本轮」——决定要不要自动展开（工具卡片与工作条共用同一条判据）。
 *
 * 三个条件缺一不可：
 * 1. 本轮仍在进行（isBusy）：轮次结束后一律收起，失败也收（行上仍有红色失败标记）；
 * 2. 该步以失败结束且有结束时间：历史消息的状态由 DB 推导、没有时间戳；
 * 3. 结束时间不早于本轮起点：toolStatus 按 toolCallId 累积不清空，上一轮失败的那一步
 *    同样带 endedAt；没有这条边界，每发一条新消息都会把此前所有失败卡重新撑开一次。
 *
 * turnStartedAt 为 0（拿不到 user 时间戳）时退回「有结束时间即算本轮」，宁可多展开一次，
 * 也不把真正的本轮失败藏起来。
 */
export function isLiveError(
  status: { status: string; endedAt?: number } | undefined,
  turnStartedAt: number,
  busy: boolean
): boolean {
  if (!busy || !status || status.status !== 'error' || !status.endedAt) return false
  if (turnStartedAt <= 0) return true
  return status.endedAt >= turnStartedAt
}

function openAuto(): FoldState {
  return { expanded: true, userToggled: false, autoExpanded: true }
}

function closeAuto(): FoldState {
  return { expanded: false, userToggled: false, autoExpanded: false }
}

export function nextFold(s: FoldState, e: FoldEvent): FoldState {
  switch (e.type) {
    case 'stream':
      // 用户手动收起过就不再打扰
      return s.expanded || s.userToggled ? s : openAuto()
    case 'step-done':
    case 'turn-idle':
      // 只收回自动展开的那次；用户点开的保持原样
      return s.autoExpanded && !s.userToggled ? closeAuto() : s
    case 'error-live':
      return s.expanded || s.userToggled ? s : openAuto()
    case 'can-expand':
      return !e.canExpand && !s.userToggled ? closeAuto() : s
    case 'toggle': {
      if (!e.canExpand) return s
      return { expanded: !s.expanded, userToggled: true, autoExpanded: false }
    }
    case 'mode-switch': {
      const open = e.streaming || e.liveError
      if (!open) return initialFold()
      return openAuto()
    }
  }
}
