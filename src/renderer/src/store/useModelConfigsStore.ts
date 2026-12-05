import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { mainClient } from '../utils/main-client'
import type {
  ModelConfigSummary,
  ModelProviderSummary,
  CreateModelConfigInput,
  UpdateModelConfigInput,
  CreateModelProviderInput,
  UpdateModelProviderInput,
  ProviderModelInput,
  PresetProviderInfo,
  PresetModelInfo,
  ModelKey
} from '@main/agent/types'
import { SETTING_DEFAULT_MODEL, formatModelKey, parseModelKey } from '@shared/app-config'

/**
 * 模型配置状态：服务商（Key / 地址）→ 模型（参数）两层。
 *
 * config 的加密 key 永远不进入渲染进程——renderer 只接触 summary（脱敏）。
 * 增删改经 mainClient.modelConfig.* IPC，main 进程同步注册/注销运行时 provider。
 *
 * settings.defaultModel 语义是「上次使用模型」：新建会话沿用；每个会话的 session.model
 * 独立记录。ModelKey 的 provider 仍是 model_configs.id（与改造前一致）。
 */
export const useModelConfigsStore = defineStore('modelConfigs', () => {
  const configs = ref<ModelConfigSummary[]>([])
  const providers = ref<ModelProviderSummary[]>([])
  const loading = ref(false)
  const presetProviders = ref<PresetProviderInfo[]>([])
  /** 上次使用的模型（读 settings.defaultModel）。新建会话沿用。 */
  const lastUsedModel = ref<ModelKey | null>(null)

  /** 加载全部服务商与模型配置（并行，减少设置页首屏等待）。 */
  async function load(): Promise<void> {
    loading.value = true
    try {
      const [nextConfigs, nextProviders] = await Promise.all([
        mainClient.modelConfig.listModelConfigs(),
        mainClient.modelConfig.listModelProviders()
      ])
      configs.value = nextConfigs
      providers.value = nextProviders
    } finally {
      loading.value = false
    }
  }

  /** 加载预置服务商列表（服务商对话框用）。 */
  async function loadPresetProviders(): Promise<void> {
    presetProviders.value = await mainClient.modelConfig.listPresetProviders()
  }

  /** 从服务商 GET /models 在线拉取模型（表单未保存 Key 时用）。 */
  async function listPresetModelsOnline(
    providerId: string,
    apiKey: string
  ): Promise<PresetModelInfo[]> {
    return mainClient.modelConfig.listPresetModelsOnline(providerId, apiKey)
  }

  /** 用某服务商已存 Key 拉取模型（「获取模型列表」用）。 */
  async function fetchProviderModels(providerId: string): Promise<PresetModelInfo[]> {
    return mainClient.modelConfig.fetchProviderModels(providerId)
  }

  // ==================== 服务商 ====================

  async function createProvider(
    input: CreateModelProviderInput,
    apiKey?: string
  ): Promise<ModelProviderSummary> {
    const summary = await mainClient.modelConfig.createModelProvider(input, apiKey)
    await load()
    return summary
  }

  async function updateProvider(
    id: string,
    patch: UpdateModelProviderInput
  ): Promise<ModelProviderSummary> {
    const summary = await mainClient.modelConfig.updateModelProvider(id, patch)
    await load()
    return summary
  }

  async function removeProvider(id: string): Promise<void> {
    await mainClient.modelConfig.deleteModelProvider(id)
    await load()
  }

  async function testProvider(
    id: string
  ): Promise<{ ok: boolean; results: { modelId: string; ok: boolean; error?: string }[] }> {
    return mainClient.modelConfig.testModelProvider(id)
  }

  /** 批量加入模型：返回实际新建的模型（已存在的自动跳过）。 */
  async function addModels(
    providerId: string,
    models: ProviderModelInput[]
  ): Promise<ModelConfigSummary[]> {
    const created = await mainClient.modelConfig.addModelsToProvider(providerId, models)
    await load()
    return created
  }

  // ==================== 模型 ====================

  /** 创建单条模型配置（带服务商归属；旧入口保留）。apiKey 非空时一并写入。 */
  async function create(
    input: CreateModelConfigInput,
    apiKey?: string
  ): Promise<ModelConfigSummary> {
    const summary = await mainClient.modelConfig.createModelConfig(input, apiKey)
    await load()
    return summary
  }

  /** 更新模型参数。apiKey: string=覆盖，null=清除，undefined=不动。 */
  async function update(id: string, patch: UpdateModelConfigInput): Promise<ModelConfigSummary> {
    const summary = await mainClient.modelConfig.updateModelConfig(id, patch)
    await load()
    return summary
  }

  /** 删除单个模型（服务商保留）。 */
  async function remove(id: string): Promise<void> {
    await mainClient.modelConfig.deleteModelConfig(id)
    await load()
  }

  /** 测试单个模型连通性。 */
  async function test(id: string): Promise<{ ok: boolean; error?: string }> {
    return mainClient.modelConfig.testModelConfig(id)
  }

  // ==================== 选择器 ====================

  /** 加载「上次使用模型」。 */
  async function loadLastUsed(): Promise<void> {
    const raw = await mainClient.db.getSetting(SETTING_DEFAULT_MODEL)
    lastUsedModel.value = parseModelKey(raw as string | undefined)
  }

  /** 设置「上次使用模型」并写回 DB。 */
  async function setLastUsed(key: ModelKey): Promise<void> {
    await mainClient.db.setSetting(SETTING_DEFAULT_MODEL, formatModelKey(key))
    lastUsedModel.value = key
  }

  /** 是否已添加任一模型（启动引导用）。 */
  const hasModel = computed(() => configs.value.length > 0)

  /** 根据 ModelKey 查找对应 config summary。 */
  function findConfig(key: ModelKey | null): ModelConfigSummary | undefined {
    if (!key) return undefined
    return configs.value.find((c) => c.id === key.provider && c.modelId === key.id)
  }

  /** 某服务商下的模型（服务商详情页用）。 */
  function configsOfProvider(providerId: string): ModelConfigSummary[] {
    return configs.value.filter((c) => c.providerId === providerId)
  }

  /** 服务商名称（聊天输入框分组用）；找不到返回「其他模型」。 */
  function providerName(providerId: string | null): string {
    if (!providerId) return '其他模型'
    return providers.value.find((p) => p.id === providerId)?.name ?? '其他模型'
  }

  /**
   * 上次使用模型（若其配置仍存在）；无则返回 null。
   * 不做「首个 config」自动回退——模型必须由用户显式选择，新会话仅沿用上次使用。
   */
  function defaultModelKey(): ModelKey | null {
    if (lastUsedModel.value && findConfig(lastUsedModel.value)) return lastUsedModel.value
    return null
  }

  return {
    configs,
    providers,
    loading,
    presetProviders,
    lastUsedModel,
    hasModel,
    load,
    loadPresetProviders,
    listPresetModelsOnline,
    fetchProviderModels,
    createProvider,
    updateProvider,
    removeProvider,
    testProvider,
    addModels,
    create,
    update,
    remove,
    test,
    loadLastUsed,
    setLastUsed,
    findConfig,
    configsOfProvider,
    providerName,
    defaultModelKey
  }
})
