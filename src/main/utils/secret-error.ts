/**
 * safeStorage / 系统钥匙串失败的用户可读文案（纯函数，便于单测）。
 *
 * 背景：macOS 上 safeStorage 的密钥存在系统钥匙串，未用固定 Developer ID 签名的包
 * 每次更新都会换一个签名身份，系统会重新弹窗要求输入登录密码。用户点「拒绝」后，
 * Electron 只给出 "Error while encrypting the text provided to safeStorage.encryptString"
 * 这类底层信息，直接展示等于没说。这里统一翻译成「该怎么做」。
 */

/** 与钥匙串授权/可用性相关的错误特征（Electron 原始消息或 macOS 错误域）。 */
const KEYCHAIN_PATTERN =
  /keychain|seckeychain|safe ?storage|passphrase|errsec|user cancel|denied|authorization (denied|failed)/i

/** 抛出可读错误：授权类给出操作指引，其余保留原始信息并压成一行。 */
export function describeSecretError(err: unknown, action: '加密' | '解密'): string {
  const raw = err instanceof Error ? err.message : String(err)
  if (KEYCHAIN_PATTERN.test(raw)) {
    return `系统钥匙串授权被拒绝，无法${action} API Key：请在系统弹窗中允许「桌面助手」访问钥匙串（可选「始终允许」并输入登录密码）后重试；仍失败可重启应用`
  }
  return `无法${action} API Key：${raw.replace(/\s*\n\s*/g, ' ').slice(0, 200)}`
}
