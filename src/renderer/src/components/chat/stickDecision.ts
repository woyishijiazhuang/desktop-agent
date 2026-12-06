/**
 * 「粘底跟随」状态机的纯判定（从 MessageList 抽出来，便于单测锁住回归）。
 *
 * 背景 bug：旧实现每收到一次 scroll 事件就 `stick = 距底 <= 70px`。内容**瞬间变高**时
 * （工具报错卡片自动展开、长结果一次注入），距底会在一帧内被推过 70px，而此时
 * scrollTop 还没变——旧判定据此认为「用户上滚了」，于是永久解除跟随，之后再怎么增长
 * 都不滚，表现为「偶发不滚动」，且突变越大（正是报错卡）越容易触发。
 *
 * 现判据改为「相对上次跟随写入的位置是否明显上移」，并额外容忍内容变矮（滚动位置被
 * 浏览器向下夹紧）这种非用户行为。
 */

/** 跟随状态与基线（基线是判断「是否真的被上滚」的参照）。 */
export interface StickSnapshot {
  stick: boolean
  /** 上次跟随写入的 scrollTop。 */
  stickTop: number
  /** 上次跟随时的 scrollHeight。 */
  stickHeight: number
}

/** 一次滚动后的实测值。 */
export interface StickObservation {
  scrollTop: number
  scrollHeight: number
  /** 距底 <= 阈值。 */
  nearBottom: boolean
}

/** 允许的向上漂移（px）：小抖动 / 锚定补偿不算用户上滚。 */
export const STICK_UP_TOLERANCE_PX = 4

/**
 * 根据实测值推进状态：
 * - 正在跟随：只有「scrollTop 明显小于基线」才解除（内容变高/变矮都不算上滚）；
 * - 未跟随：靠近底部（用户自己滚回来了）恢复跟随，并重设基线。
 */
export function decideStick(
  prev: StickSnapshot,
  obs: StickObservation,
  tolerance: number = STICK_UP_TOLERANCE_PX
): StickSnapshot {
  if (prev.stick) {
    // 内容变矮：scrollTop 会被夹紧向下，这不是用户操作
    if (obs.scrollHeight < prev.stickHeight) {
      return { stick: true, stickTop: obs.scrollTop, stickHeight: obs.scrollHeight }
    }
    if (obs.scrollTop + tolerance >= prev.stickTop) {
      return { stick: true, stickTop: obs.scrollTop, stickHeight: obs.scrollHeight }
    }
    return { stick: false, stickTop: obs.scrollTop, stickHeight: obs.scrollHeight }
  }
  if (obs.nearBottom) {
    return { stick: true, stickTop: obs.scrollTop, stickHeight: obs.scrollHeight }
  }
  return { stick: false, stickTop: obs.scrollTop, stickHeight: obs.scrollHeight }
}
