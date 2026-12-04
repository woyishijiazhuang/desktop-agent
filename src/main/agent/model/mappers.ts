import type {
  ApiFormat,
  CreateModelConfigParams,
  ModelConfig,
  ModelConfigSource,
  ModelPricing,
  ModelProvider,
  UpdateModelConfigParams
} from '../../database'

/**
 * 脱敏的模型配置（不含加密 key），所有跨进程序列化的 config 都用此形态。
 */
export interface ModelConfigSummary {
  id: string
  /** 所属服务商（列表分组 / 编辑时判断是否由服务商托管连接配置）。 */
  providerId: string | null
  displayName: string
  source: ModelConfigSource
  presetProvider: string | null
  apiFormat: ApiFormat
  baseUrl: string | null
  modelId: string
  contextWindow: number
  maxTokens: number
  multimodal: boolean
  reasoning: boolean
  /** 自定义定价（null = 沿用 catalog / 0） */
  pricing: ModelPricing | null
  hasApiKey: boolean
  /** unix ms 时间戳（与 DB 统一格式）。 */
  createdAt: number
  updatedAt: number
}

/**
 * 创建模型配置的输入（renderer → main）。apiKey 单独传，不混在 config 字段里。
 */
export interface CreateModelConfigInput {
  /** 所属服务商；服务商详情页内添加模型时必填。 */
  providerId?: string | null
  displayName: string
  source: ModelConfigSource
  presetProvider?: string | null
  apiFormat: ApiFormat
  baseUrl?: string | null
  modelId: string
  contextWindow: number
  maxTokens: number
  multimodal: boolean
  reasoning: boolean
  /** 自定义定价（null = 沿用 catalog / 0） */
  pricing?: ModelPricing | null
  apiKey?: string
}

/**
 * 更新模型配置的输入。apiKey: string=覆盖，null=清除，undefined=不动。
 */
export interface UpdateModelConfigInput {
  displayName?: string
  source?: ModelConfigSource
  presetProvider?: string | null
  apiFormat?: ApiFormat
  baseUrl?: string | null
  modelId?: string
  contextWindow?: number
  maxTokens?: number
  multimodal?: boolean
  reasoning?: boolean
  /** null = 清除（回退 catalog/0），undefined = 不动 */
  pricing?: ModelPricing | null
  apiKey?: string | null
}

export function toSummary(config: ModelConfig): ModelConfigSummary {
  return {
    id: config.id,
    providerId: config.providerId,
    displayName: config.displayName,
    source: config.source,
    presetProvider: config.presetProvider,
    apiFormat: config.apiFormat,
    baseUrl: config.baseUrl,
    modelId: config.modelId,
    contextWindow: config.contextWindow,
    maxTokens: config.maxTokens,
    multimodal: config.multimodal,
    reasoning: config.reasoning,
    pricing: config.pricing,
    hasApiKey: config.apiKeyEncrypted !== null,
    createdAt: config.createdAt,
    updatedAt: config.updatedAt
  }
}

export function toCreateParams(input: CreateModelConfigInput): CreateModelConfigParams {
  return {
    providerId: input.providerId ?? null,
    displayName: input.displayName,
    source: input.source,
    presetProvider: input.presetProvider ?? null,
    apiFormat: input.apiFormat,
    baseUrl: input.baseUrl ?? null,
    modelId: input.modelId,
    contextWindow: input.contextWindow,
    maxTokens: input.maxTokens,
    multimodal: input.multimodal,
    reasoning: input.reasoning,
    pricing: input.pricing ?? null,
    apiKeyEncrypted: undefined
  }
}

/**
 * 把 UpdateModelConfigInput 映射为 DB 层 UpdateModelConfigParams。
 * apiKey 不在此处理（由 agent-service 走 setConfigApiKey/clearConfigApiKey）。
 */
export function toUpdateParams(input: UpdateModelConfigInput): UpdateModelConfigParams {
  const params: UpdateModelConfigParams = {}
  if (input.displayName !== undefined) params.displayName = input.displayName
  if (input.source !== undefined) params.source = input.source
  if (input.presetProvider !== undefined) params.presetProvider = input.presetProvider
  if (input.apiFormat !== undefined) params.apiFormat = input.apiFormat
  if (input.baseUrl !== undefined) params.baseUrl = input.baseUrl
  if (input.modelId !== undefined) params.modelId = input.modelId
  if (input.contextWindow !== undefined) params.contextWindow = input.contextWindow
  if (input.maxTokens !== undefined) params.maxTokens = input.maxTokens
  if (input.multimodal !== undefined) params.multimodal = input.multimodal
  if (input.reasoning !== undefined) params.reasoning = input.reasoning
  if (input.pricing !== undefined) params.pricing = input.pricing
  return params
}

// ==================== 服务商 ====================

/** 脱敏的服务商（不含加密 Key）。modelCount 由服务层按模型列表统计。 */
export interface ModelProviderSummary {
  id: string
  name: string
  source: ModelConfigSource
  presetProvider: string | null
  apiFormat: ApiFormat
  baseUrl: string | null
  hasApiKey: boolean
  modelCount: number
  createdAt: number
  updatedAt: number
}

/** 创建服务商（renderer → main）。apiKey 单独传，不进 config 字段。 */
export interface CreateModelProviderInput {
  name: string
  source: ModelConfigSource
  presetProvider?: string | null
  apiFormat: ApiFormat
  baseUrl?: string | null
  apiKey?: string
}

/** 更新服务商。apiKey: string=覆盖，null=清除，undefined=不动。 */
export interface UpdateModelProviderInput {
  name?: string
  source?: ModelConfigSource
  presetProvider?: string | null
  apiFormat?: ApiFormat
  baseUrl?: string | null
  apiKey?: string | null
}

/** 批量加入服务商的模型（连接配置继承服务商，只填模型自身参数）。 */
export interface ProviderModelInput {
  modelId: string
  displayName: string
  contextWindow: number
  maxTokens: number
  multimodal: boolean
  reasoning: boolean
  pricing?: ModelPricing | null
}

export function toProviderSummary(
  provider: ModelProvider,
  modelCount: number,
  hasApiKey: boolean
): ModelProviderSummary {
  return {
    id: provider.id,
    name: provider.name,
    source: provider.source,
    presetProvider: provider.presetProvider,
    apiFormat: provider.apiFormat,
    baseUrl: provider.baseUrl,
    hasApiKey,
    modelCount,
    createdAt: provider.createdAt,
    updatedAt: provider.updatedAt
  }
}
