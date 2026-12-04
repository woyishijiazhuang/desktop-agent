import { describe, expect, it } from 'vitest'
import { initialFold, nextFold, type FoldState } from '../toolCardFold'

/**
 * 折叠规则（见 toolCardFold.ts 顶部注释）：
 * 结束的一轮全部收起；跑着的一轮里只有「正在吐输出 / 刚失败」的那一步展开；
 * 用户点过就以用户为准。
 */
function run(events: Parameters<typeof nextFold>[1][]): FoldState {
  return events.reduce<FoldState>((s, e) => nextFold(s, e), initialFold())
}

describe('toolCardFold', () => {
  it('默认收起', () => {
    expect(initialFold().expanded).toBe(false)
  })

  it('有实时输出才展开，该步结束自动收回', () => {
    const running = run([{ type: 'stream' }])
    expect(running).toMatchObject({ expanded: true, autoExpanded: true })
    const done = nextFold(running, { type: 'step-done' })
    expect(done).toMatchObject({ expanded: false, autoExpanded: false })
  })

  it('没有输出的一步始终收起（不会出现"这一步开着、那一步关着"）', () => {
    const s = run([{ type: 'step-done' }, { type: 'turn-idle' }])
    expect(s.expanded).toBe(false)
  })

  it('本轮进行中失败展开，本轮结束收回', () => {
    const fail = nextFold(initialFold(), { type: 'error-live' })
    expect(fail).toMatchObject({ expanded: true, autoExpanded: true })
    const idle = nextFold(fail, { type: 'turn-idle' })
    expect(idle.expanded).toBe(false)
  })

  it('用户点开过：自动规则不再收回，也不会被流式重新弹开', () => {
    const opened = nextFold(initialFold(), { type: 'toggle', canExpand: true })
    expect(opened).toMatchObject({ expanded: true, userToggled: true, autoExpanded: false })
    expect(nextFold(opened, { type: 'turn-idle' }).expanded).toBe(true)
    expect(nextFold(opened, { type: 'step-done' }).expanded).toBe(true)
    expect(nextFold(opened, { type: 'stream' }).expanded).toBe(true)
  })

  it('用户收起过：数据后续到达也不再自动弹开', () => {
    const auto = nextFold(initialFold(), { type: 'stream' })
    const closed = nextFold(auto, { type: 'toggle', canExpand: true })
    expect(closed.expanded).toBe(false)
    expect(nextFold(closed, { type: 'stream' }).expanded).toBe(false)
  })

  it('不可展开时点击无效', () => {
    expect(nextFold(initialFold(), { type: 'toggle', canExpand: false })).toEqual(initialFold())
  })

  it('内容消失时收起（用户点开的例外）', () => {
    const auto = nextFold(initialFold(), { type: 'stream' })
    expect(nextFold(auto, { type: 'can-expand', canExpand: false }).expanded).toBe(false)
    const user = nextFold(initialFold(), { type: 'toggle', canExpand: true })
    expect(nextFold(user, { type: 'can-expand', canExpand: false }).expanded).toBe(true)
  })

  it('切换展示模式回到默认态：只有正在跑且有输出 / 本轮失败的展开', () => {
    const userOpened = nextFold(initialFold(), { type: 'toggle', canExpand: true })
    expect(
      nextFold(userOpened, { type: 'mode-switch', streaming: false, liveError: false })
    ).toEqual(initialFold())
    expect(
      nextFold(userOpened, { type: 'mode-switch', streaming: true, liveError: false })
    ).toMatchObject({ expanded: true, userToggled: false, autoExpanded: true })
    expect(
      nextFold(userOpened, { type: 'mode-switch', streaming: false, liveError: true }).expanded
    ).toBe(true)
    // 切过模式后自动收回重新生效
    expect(
      nextFold(nextFold(userOpened, { type: 'mode-switch', streaming: true, liveError: false }), {
        type: 'step-done'
      }).expanded
    ).toBe(false)
  })

  it('整轮结束后全部收起（失败与流式输出都不再张着）', () => {
    const mixed = run([
      { type: 'stream' },
      { type: 'step-done' },
      { type: 'error-live' },
      { type: 'turn-idle' }
    ])
    expect(mixed.expanded).toBe(false)
    expect(mixed.autoExpanded).toBe(false)
  })
})
