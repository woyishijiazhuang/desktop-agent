import { db } from '../../database'
import { createLogger } from '../../utils/log'
import { encryptSecret, decryptSecret } from '../../utils/safe-key'

const log = createLogger('modelConfig')

/**
 * 读取并解密某模型的 API key。
 * 服务商分层后 Key 存在 model_providers：先读父行，缺失时回退模型行的旧 Key
 * （迁移前写入、尚未搬走的行）。两处都没有则抛错。
 */
export function getDecryptedApiKey(configId: string): string {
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
export function setConfigApiKey(configId: string, key: string): void {
  const config = db.getModelConfig(configId)
  if (config?.providerId) {
    db.upsertModelProviderApiKey(config.providerId, encryptSecret(key))
    log.info('已设置服务商 API key（按模型调用）', {
      configId,
      providerId: config.providerId
    })
    return
  }
  db.upsertModelConfigApiKey(configId, encryptSecret(key))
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
export function getDecryptedProviderApiKey(providerId: string): string {
  const encrypted = db.getModelProviderApiKey(providerId)
  if (!encrypted) throw new Error('该服务商尚未配置 API Key')
  return decryptSecret(encrypted)
}

/** 加密并存储服务商的 API key。 */
export function setProviderApiKey(providerId: string, key: string): void {
  db.upsertModelProviderApiKey(providerId, encryptSecret(key))
  log.info('已设置服务商 API key', { providerId })
}

/** 清除服务商的 API key（null）。 */
export function clearProviderApiKey(providerId: string): void {
  db.upsertModelProviderApiKey(providerId, null)
  log.info('已清除服务商 API key', { providerId })
}
