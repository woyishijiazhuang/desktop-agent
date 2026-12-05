/**
 * 渲染层错误文案：去掉 `ipcRenderer.invoke` 自动追加的英文前缀。
 *
 * 主进程抛出的中文提示会变成
 * `Error invoking remote method 'modelConfig:createProvider': Error: 系统钥匙串授权被拒绝…`，
 * 直接丢给 message.error 会先看到一长串英文。这里只保留可读部分。
 */
export function ipcErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  return raw.replace(/^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/, '')
}
