import { db } from '../../database'
import { createLogger } from '../../utils/log'
import { encryptSecret, decryptSecret } from '../../utils/safe-key'

const log = createLogger('modelConfig')

/**
 * 读取并解密某模型的 API key。
 * 服务商分层后 Key 存在 model_providers：先读父行，缺失时回退模型行的旧 Key
 * （迁移前写入、尚未搬走的行）。两处都没有则抛错。
 */
export async function getDecryptedApiKey(configId: string): Promise<string> {
  const config = db.getModelConfig(configId)
  const fromProvider = config?.providerId ? db.getModelProviderApiKey(config.providerId) : undefined
  const encrypted = fromProvider ?? db.getModelConfigApiKey(configId)
  if (!encrypted) throw new Error(`未找到模型 ${config?.displayName ?? configId} 的 API key`)
  return decryptSecret(encrypted)
}

/**
 * 加密并存储某模型的 API key。
 * 有服务商归属时写到服务商（同组模型共享一份 Key）；旧的无归属行写回自身列。
 */
export async function setConfigApiKey(configId: string, key: string): Promise<void> {
  const config = db.getModelConfig(configId)
  if (config?.providerId) {
    await setProviderApiKey(config.providerId, key)
    log.info('已设置服务商 API key（按模型调用）', {
      configId,
      providerId: config.providerId
    })
    return
  }
  writeConfigApiKey(configId, await encryptSecret(key))
  log.info('已设置模型 API key', { configId })
}

/** 清除某模型的 API key：有服务商归属时清服务商（该组全部模型失效），否则清自身。 */
export function clearConfigApiKey(configId: string): void {
  const config = db.getModelConfig(configId)
  if (config?.providerId) {
    db.upsertModelProviderApiKey(config.providerId, null)
    log.info('已清除服务商 API key（按模型调用）', { configId, providerId: config.providerId })
    return
  }
  db.upsertModelConfigApiKey(configId, null)
  log.info('已清除模型 API key', { configId })
}

/** 读取并解密服务商的 API key（服务商设置页 / 拉取模型列表用）。无 key 抛错。 */
export async function getDecryptedProviderApiKey(providerId: string): Promise<string> {
  const encrypted = db.getModelProviderApiKey(providerId)
  if (!encrypted) throw new Error('该服务商尚未配置 API Key')
  return decryptSecret(encrypted)
}

/** 加密并存储服务商的 API key。 */
export async function setProviderApiKey(providerId: string, key: string): Promise<void> {
  writeProviderApiKey(providerId, await encryptSecret(key))
  log.info('已设置服务商 API key', { providerId })
}

/** 清除服务商的 API key（null）。 */
export function clearProviderApiKey(providerId: string): void {
  db.upsertModelProviderApiKey(providerId, null)
  log.info('已清除服务商 API key', { providerId })
}

/**
 * 写入已加密的 Key（不负责加密）。
 *
 * 「加密」和「落库」拆开是为了让创建流程先把密文算出来再建行：
 * 钥匙串授权被拒时在第一步就抛错，不会留下一个没有 Key 的服务商/模型空壳。
 */
export function writeProviderApiKey(providerId: string, encrypted: Buffer): void {
  db.upsertModelProviderApiKey(providerId, encrypted)
}

/** 同上：写入已加密的模型（旧的无归属行）Key。 */
export function writeConfigApiKey(configId: string, encrypted: Buffer): void {
  db.upsertModelConfigApiKey(configId, encrypted)
}
