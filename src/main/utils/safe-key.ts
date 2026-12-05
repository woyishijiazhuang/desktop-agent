import { safeStorage } from 'electron'
import { describeSecretError } from './secret-error'

/**
 * safeStorage 加解密统一封装（模型 API key / Tavily key / 语音 key / 知识库 embedding key 共用）。
 * 明文仅在内存中存在，永不落库；落库形态由调用方决定（字节列或 base64 字符串）。
 *
 * 一律走异步 API（Electron 46 将移除同步版）：
 * - macOS 上取钥匙串密钥可能阻塞线程等用户点授权弹窗，同步调用会把整个主进程卡住；
 * - 异步版还能拿到 `shouldReEncrypt`（密钥轮换），后续要支持轮换时无需再改接口。
 */

/** 校验系统安全存储可用；不可用时给出可操作的引导文案。 */
async function assertEncryptionAvailable(action: '加密' | '解密'): Promise<void> {
  let available = false
  try {
    available = await safeStorage.isAsyncEncryptionAvailable()
  } catch (err) {
    throw new Error(describeSecretError(err, action))
  }
  if (!available) {
    throw new Error(
      `系统钥匙串不可用，无法${action} API Key：请在系统弹窗中允许「桌面助手」访问钥匙串（可选「始终允许」）后重试；仍失败可重启应用`
    )
  }
}

/** safeStorage 加密，返回加密字节。 */
export async function encryptSecret(plain: string): Promise<Buffer> {
  await assertEncryptionAvailable('加密')
  try {
    return await safeStorage.encryptStringAsync(plain)
  } catch (err) {
    throw new Error(describeSecretError(err, '加密'))
  }
}

/** safeStorage 解密（输入为 encryptSecret 的返回字节）。 */
export async function decryptSecret(encrypted: Uint8Array): Promise<string> {
  await assertEncryptionAvailable('解密')
  try {
    const { result } = await safeStorage.decryptStringAsync(Buffer.from(encrypted))
    return result
  } catch (err) {
    throw new Error(describeSecretError(err, '解密'))
  }
}
