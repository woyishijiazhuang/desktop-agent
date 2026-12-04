/**
 * 「带用户去某个设置输入框」的一次性意图。
 *
 * 为什么不用纯事件：设置页首次打开时 Vue 还没挂载完，main 推过去的 window 事件会丢。
 * 因此 main 侧先落一个待消费的键，设置页挂载后主动取一次；已经开着窗口时事件也能即时生效，
 * 两条路互不依赖（取走后清空，避免下次进设置页莫名跳焦点）。
 */
let pendingKey: string | null = null

export function setPendingSettingFocus(key: string): void {
  pendingKey = key
}

export function consumePendingSettingFocus(): string | null {
  const key = pendingKey
  pendingKey = null
  return key
}
