import { IpcService } from 'electron-ipc-service'
import { db, type ModelConfig } from '../database'
import {
  clearConfigApiKey,
  clearProviderApiKey,
  getDecryptedProviderApiKey,
  writeProviderApiKey,
  writeConfigApiKey,
  registerModelConfig,
  unregisterModelConfig,
  ensureAllModelConfigsRegistered,
  listPresetProviders,
  listPresetModels,
  fetchPresetModelsOnline,
  fetchModelsAtEndpoint,
  getDecryptedApiKey,
  toSummary,
  toCreateParams,
  toUpdateParams,
  toProviderSummary,
  testModelConfig as runTestModelConfig,
  type ModelConfigSummary,
  type ModelProviderSummary,
  type CreateModelConfigInput,
  type UpdateModelConfigInput,
  type CreateModelProviderInput,
  type UpdateModelProviderInput,
  type ProviderModelInput,
  type PresetProviderInfo,
  type PresetModelInfo
} from '../agent/model'
import { getModelsInstance } from '../agent/model/models'
import { encryptSecret } from '../utils/safe-key'
import { createLogger } from '../utils/log'
import { rendererClient } from '../infra/render-client'

const log = createLogger('modelConfig')

/**
 * 模型配置服务：服务商（Key / 地址 / 协议）+ 模型（参数）两层管理，以及
 * 连通性测试、预置服务商目录、在线模型列表。
 *
 * 不变式：
 * - model_configs.id 仍是 pi-ai 的 provider id，`ModelKey {provider,id}` 不变，
 *   因此会话、用量、历史消息不需要迁移；
 * - 同一服务商下的模型共享一份加密 Key（存 model_providers），换 Key 只改一处；
 * - 服务商的连接字段变更时，同步回写子模型行（buildModel 依赖行内字段），并重注册。
 */
export class ModelConfigService extends IpcService {
  static override readonly namespace = 'modelConfig'

  // ==================== 模型 ====================

  /** 全部已添加的模型配置（脱敏）。hasApiKey 按「服务商 Key 或自身旧 Key」判定。 */
  listModelConfigs(): ModelConfigSummary[] {
    ensureAllModelConfigsRegistered(getModelsInstance())
    const configs = db.listModelConfigs()
    const configKeyIds = new Set(db.listModelConfigHasKeyIds())
    const providerKeyIds = new Set(db.listModelProviderHasKeyIds())
    return configs.map((c) => ({
      ...toSummary(c),
      hasApiKey: configKeyIds.has(c.id) || (!!c.providerId && providerKeyIds.has(c.providerId))
    }))
  }

  /** 创建一条模型配置并注册到运行时（旧单模型入口；新 UI 走 addModelsToProvider）。 */
  async createModelConfig(
    input: CreateModelConfigInput,
    apiKey?: string
  ): Promise<ModelConfigSummary> {
    ensureAllModelConfigsRegistered(getModelsInstance())
    const filled = this.withProviderConnection(input)
    // 先加密再建行：钥匙串授权被拒时直接抛错，不留下没有 Key 的模型配置
    const trimmed = apiKey?.trim()
    const encrypted = trimmed ? await encryptSecret(trimmed) : null
    const config = db.createModelConfig(toCreateParams(filled))
    if (encrypted) {
      if (config.providerId) writeProviderApiKey(config.providerId, encrypted)
      else writeConfigApiKey(config.id, encrypted)
    }
    registerModelConfig(getModelsInstance(), config)
    log.info('创建模型配置', {
      configId: config.id,
      providerId: config.providerId,
      displayName: input.displayName,
      modelId: input.modelId,
      hasApiKey: !!apiKey?.trim()
    })
    rendererClient.modelConfigSync.changed()
    return this.summaryOf(db.getModelConfig(config.id)!)
  }

  /** 更新一条模型配置并重新注册。apiKey: string=覆盖，null=清除，undefined=不动。 */
  async updateModelConfig(id: string, patch: UpdateModelConfigInput): Promise<ModelConfigSummary> {
    ensureAllModelConfigsRegistered(getModelsInstance())
    // 换 Key 时先加密：授权被拒直接抛错，其它字段一行都不改
    const nextKey = patch.apiKey?.trim()
    const encrypted = nextKey ? await encryptSecret(nextKey) : null
    db.updateModelConfig(id, toUpdateParams(patch))
    if (patch.apiKey !== undefined) {
      if (patch.apiKey === null) clearConfigApiKey(id)
      else if (encrypted) {
        const freshKeyOwner = db.getModelConfig(id)
        if (freshKeyOwner?.providerId) writeProviderApiKey(freshKeyOwner.providerId, encrypted)
        else writeConfigApiKey(id, encrypted)
      }
    }
    const fresh = db.getModelConfig(id)!
    unregisterModelConfig(getModelsInstance(), id)
    registerModelConfig(getModelsInstance(), fresh)
    log.info('更新模型配置', {
      configId: id,
      displayName: fresh.displayName,
      modelId: fresh.modelId,
      apiKeyAction:
        patch.apiKey === undefined ? 'unchanged' : patch.apiKey === null ? 'cleared' : 'updated'
    })
    rendererClient.modelConfigSync.changed()
    return this.summaryOf(fresh)
  }

  /** 删除一条模型配置并从运行时注销。 */
  deleteModelConfig(id: string): void {
    ensureAllModelConfigsRegistered(getModelsInstance())
    const config = db.getModelConfig(id)
    unregisterModelConfig(getModelsInstance(), id)
    db.deleteModelConfig(id)
    log.info('删除模型配置', { configId: id, displayName: config?.displayName })
    rendererClient.modelConfigSync.changed()
  }

  /** 测试某模型配置的连通性（收到首个非 error 事件即判成功，8s 超时）。 */
  async testModelConfig(id: string): Promise<{ ok: boolean; error?: string }> {
    ensureAllModelConfigsRegistered(getModelsInstance())
    return runTestModelConfig(getModelsInstance(), id)
  }

  // ==================== 服务商 ====================

  /** 服务商列表（含模型数量与 Key 状态）。 */
  listModelProviders(): ModelProviderSummary[] {
    const configs = db.listModelConfigs()
    const counts = new Map<string, number>()
    for (const c of configs) {
      if (!c.providerId) continue
      counts.set(c.providerId, (counts.get(c.providerId) ?? 0) + 1)
    }
    const keyIds = new Set(db.listModelProviderHasKeyIds())
    return db
      .listModelProviders()
      .map((p) => toProviderSummary(p, counts.get(p.id) ?? 0, keyIds.has(p.id)))
  }

  /** 新建服务商（可同时写入 Key）；模型在详情页批量加入。 */
  async createModelProvider(
    input: CreateModelProviderInput,
    apiKey?: string
  ): Promise<ModelProviderSummary> {
    // 先加密再建行：钥匙串授权被拒时抛错，不会留下一个没有 Key 的服务商空壳
    const trimmed = apiKey?.trim()
    const encrypted = trimmed ? await encryptSecret(trimmed) : null
    const provider = db.createModelProvider({
      name: input.name.trim(),
      source: input.source,
      presetProvider: input.presetProvider ?? null,
      apiFormat: input.apiFormat,
      baseUrl: input.baseUrl?.trim() || null
    })
    if (encrypted) writeProviderApiKey(provider.id, encrypted)
    log.info('创建服务商', {
      providerId: provider.id,
      name: provider.name,
      source: provider.source,
      presetProvider: provider.presetProvider
    })
    rendererClient.modelConfigSync.changed()
    return toProviderSummary(provider, 0, !!apiKey?.trim())
  }

  /**
   * 更新服务商。连接字段（source / preset / baseUrl / apiFormat）变更时：
   * 1) 回写该服务商下全部模型行（buildModel 读行内字段）；
   * 2) 重新注册受影响模型（Provider 的 baseUrl/api 不能原地改）；
   * 3) 换 Key 只动服务商一行，模型无需重注册。
   */
  async updateModelProvider(
    id: string,
    patch: UpdateModelProviderInput
  ): Promise<ModelProviderSummary> {
    const before = db.getModelProvider(id)
    if (!before) throw new Error('服务商不存在')
    const nextKey = patch.apiKey?.trim()
    const encrypted = nextKey ? await encryptSecret(nextKey) : null
    const provider = db.updateModelProvider(id, {
      name: patch.name?.trim(),
      source: patch.source,
      presetProvider: patch.presetProvider,
      apiFormat: patch.apiFormat,
      baseUrl: patch.baseUrl === undefined ? undefined : patch.baseUrl?.trim() || null
    })
    if (patch.apiKey !== undefined) {
      if (patch.apiKey === null) clearProviderApiKey(id)
      else if (encrypted) writeProviderApiKey(id, encrypted)
    }

    const connectionChanged =
      provider.source !== before.source ||
      provider.presetProvider !== before.presetProvider ||
      provider.baseUrl !== before.baseUrl ||
      provider.apiFormat !== before.apiFormat

    const configs = db.listModelConfigs().filter((c) => c.providerId === id)
    if (connectionChanged) {
      ensureAllModelConfigsRegistered(getModelsInstance())
      for (const c of configs) {
        db.updateModelConfig(c.id, {
          source: provider.source,
          presetProvider: provider.presetProvider,
          baseUrl: provider.baseUrl,
          apiFormat: provider.apiFormat
        })
        unregisterModelConfig(getModelsInstance(), c.id)
        registerModelConfig(getModelsInstance(), db.getModelConfig(c.id)!)
      }
    }

    log.info('更新服务商', {
      providerId: id,
      name: provider.name,
      connectionChanged,
      affectedModels: configs.length,
      apiKeyAction:
        patch.apiKey === undefined ? 'unchanged' : patch.apiKey === null ? 'cleared' : 'updated'
    })
    rendererClient.modelConfigSync.changed()
    return toProviderSummary(provider, configs.length, this.providerHasKey(id))
  }

  /** 删除服务商及其全部模型（会话中对旧模型的引用会失效，UI 需明确提示）。 */
  deleteModelProvider(id: string): void {
    ensureAllModelConfigsRegistered(getModelsInstance())
    const configs = db.listModelConfigs().filter((c) => c.providerId === id)
    for (const c of configs) {
      unregisterModelConfig(getModelsInstance(), c.id)
      db.deleteModelConfig(c.id)
    }
    db.deleteModelProvider(id)
    log.info('删除服务商', { providerId: id, models: configs.length })
    rendererClient.modelConfigSync.changed()
  }

  /** 批量加入模型：连接配置继承服务商，只填模型自身参数；同服务商下 modelId 已存在则跳过。 */
  addModelsToProvider(providerId: string, models: ProviderModelInput[]): ModelConfigSummary[] {
    const provider = db.getModelProvider(providerId)
    if (!provider) throw new Error('服务商不存在')
    ensureAllModelConfigsRegistered(getModelsInstance())
    const existing = new Set(
      db
        .listModelConfigs()
        .filter((c) => c.providerId === providerId)
        .map((c) => c.modelId)
    )
    const created: ModelConfigSummary[] = []
    for (const m of models) {
      const modelId = m.modelId.trim()
      if (!modelId || existing.has(modelId)) continue
      const config = db.createModelConfig({
        providerId,
        displayName: m.displayName.trim() || modelId,
        source: provider.source,
        presetProvider: provider.presetProvider,
        apiFormat: provider.apiFormat,
        baseUrl: provider.baseUrl,
        modelId,
        contextWindow: m.contextWindow,
        maxTokens: m.maxTokens,
        multimodal: m.multimodal,
        reasoning: m.reasoning,
        pricing: m.pricing ?? null
      })
      registerModelConfig(getModelsInstance(), config)
      existing.add(modelId)
      created.push(this.summaryOf(config))
    }
    log.info('批量加入模型', { providerId, requested: models.length, created: created.length })
    if (created.length > 0) rendererClient.modelConfigSync.changed()
    return created
  }

  /** 用服务商已存的 Key 在线拉取其模型列表（设置页「获取模型列表」）。 */
  async fetchProviderModels(providerId: string): Promise<PresetModelInfo[]> {
    const provider = db.getModelProvider(providerId)
    if (!provider) throw new Error('服务商不存在')
    const apiKey = await getDecryptedProviderApiKey(providerId)
    // 预置服务商未覆盖地址时走 catalog endpoint（Anthropic 等路径规则不同）
    if (provider.source === 'preset' && provider.presetProvider && !provider.baseUrl) {
      return fetchPresetModelsOnline(provider.presetProvider, apiKey)
    }
    return fetchModelsAtEndpoint({
      baseUrl: provider.baseUrl ?? '',
      apiFormat: provider.apiFormat,
      apiKey
    })
  }

  /** 逐个模型测连通性；空服务商直接报错。 */
  async testModelProvider(
    providerId: string
  ): Promise<{ ok: boolean; results: { modelId: string; ok: boolean; error?: string }[] }> {
    ensureAllModelConfigsRegistered(getModelsInstance())
    const models = db.listModelConfigs().filter((c) => c.providerId === providerId)
    if (models.length === 0) return { ok: false, results: [] }
    const results: { modelId: string; ok: boolean; error?: string }[] = []
    for (const m of models) {
      const r = await runTestModelConfig(getModelsInstance(), m.id)
      results.push({ modelId: m.modelId, ok: r.ok, error: r.error })
    }
    const ok = results.every((r) => r.ok)
    log.info('服务商连通性测试完成', { providerId, models: results.length, ok })
    return { ok, results }
  }

  // ==================== 预置目录（对话框用） ====================

  listPresetProviders(): PresetProviderInfo[] {
    return listPresetProviders()
  }

  listPresetModels(providerId: string): PresetModelInfo[] {
    return listPresetModels(providerId)
  }

  /** 从服务商 GET /models 在线拉取模型（表单未保存 Key 时用；key 仅透传，不落库）。 */
  async listPresetModelsOnline(providerId: string, apiKey: string): Promise<PresetModelInfo[]> {
    return fetchPresetModelsOnline(providerId, apiKey)
  }

  /** 用某模型配置所属服务商的已存 Key 在线拉取模型（旧对话框兼容入口）。 */
  async listPresetModelsOnlineById(configId: string): Promise<PresetModelInfo[]> {
    const config = db.getModelConfig(configId)
    if (!config) throw new Error('模型配置不存在')
    if (config.providerId) return this.fetchProviderModels(config.providerId)
    if (config.source !== 'preset' || !config.presetProvider) {
      throw new Error('该配置不是预置服务商模型')
    }
    let apiKey: string
    try {
      apiKey = await getDecryptedApiKey(configId)
    } catch (err) {
      throw new Error(err instanceof Error ? err.message : '无法读取已存储的 API Key')
    }
    return fetchPresetModelsOnline(config.presetProvider, apiKey)
  }

  // ==================== 内部 ====================

  /** 带服务商归属的创建：连接字段以服务商为准，避免调用方漏填导致 buildModel 异常。 */
  private withProviderConnection(input: CreateModelConfigInput): CreateModelConfigInput {
    if (!input.providerId) return input
    const provider = db.getModelProvider(input.providerId)
    if (!provider) throw new Error('服务商不存在')
    return {
      ...input,
      source: provider.source,
      presetProvider: provider.presetProvider,
      apiFormat: provider.apiFormat,
      baseUrl: provider.baseUrl
    }
  }

  /** 服务商 Key 是否存在。 */
  private providerHasKey(id: string): boolean {
    return db.listModelProviderHasKeyIds().includes(id)
  }

  /** 单模型摘要（带服务商 Key 判定）。 */
  private summaryOf(config: ModelConfig): ModelConfigSummary {
    const hasKey =
      db.listModelConfigHasKeyIds().includes(config.id) ||
      (!!config.providerId && this.providerHasKey(config.providerId))
    return { ...toSummary(config), hasApiKey: hasKey }
  }
}
