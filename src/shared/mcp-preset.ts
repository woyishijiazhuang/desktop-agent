/**
 * 内置 MCP 预设的参数模板（纯函数，无 Electron 依赖，便于单测）。
 *
 * 这里只放「参数长什么样」与「如何识别历史默认值」，播种/迁移的副作用留在
 * main/agent/mcp/presets.ts。分层理由：迁移判定是纯数据比较，不该被 db 初始化绑架。
 */

/** Playwright MCP 的浏览器通道：Windows 默认 Edge，其余平台默认 Chrome（通常已装）。 */
export type PlaywrightBrowser = 'chrome' | 'msedge'

/**
 * 当前默认参数。
 *
 * 相比 v1 去掉了 `--isolated`：该参数让 profile 只留内存，进程退出即丢登录态，
 * 等于每个任务都要重新登录。去掉后 profile 落盘，登录态跨任务保留。
 * （注意 @playwright/mcp 0.0.86 并没有 `--user-data-dir` 参数，落盘位置由 Playwright 决定。）
 */
export function playwrightArgs(browser: PlaywrightBrowser): string[] {
  return ['-y', '@playwright/mcp@latest', '--browser', browser, '--headless']
}

/** 历史默认参数（v1）：带 `--isolated`。仅用于识别「用户没动过」的存量行。 */
export function legacyPlaywrightArgs(browser: PlaywrightBrowser): string[] {
  return [...playwrightArgs(browser), '--isolated']
}

/**
 * 参数是否仍等于 v1 默认值。
 *
 * 逐项、顺序敏感地比较：MCP 的 args 是位置参数数组，顺序变了含义就变了，
 * 因此这里不做「集合相等」的宽松判断。非数组 / 长度不符 / 任一项不同都返回 false。
 */
export function isLegacyPlaywrightArgs(args: unknown, browser: PlaywrightBrowser): boolean {
  const legacy = legacyPlaywrightArgs(browser)
  return (
    Array.isArray(args) && args.length === legacy.length && args.every((v, i) => v === legacy[i])
  )
}
