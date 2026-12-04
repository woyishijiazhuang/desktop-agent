/** 模型配置来源：预置服务商 / 完全自定义 */
export type ModelConfigSource = 'preset' | 'custom'

/** 支持的 API 格式（与 pi-ai 的 api 工厂对应） */
export type ApiFormat = 'openai-completions' | 'anthropic-messages'

/**
 * 高峰定价时段（分时段定价用）。
 * startMinutes/endMinutes 为本地时间分钟（0-1439），跨午夜时 start > end。
 */
export interface ModelPeakPeriod {
  /** 时段起始（本地时间分钟，0-1439） */
  startMinutes: number
  /** 时段结束（本地时间分钟，0-1439） */
  endMinutes: number
  /** 高峰倍率：命中时段时价格 = 基准价 × multiplier（如 2 = 翻倍） */
  multiplier: number
}

/**
 * 模型定价（自定义）：基准价（平时价）+ 高峰时段。
 * 价格单位：人民币（¥）/ 百万 tokens。
 * 落库成本按消息时间戳命中时段选择倍率；pricing 为 null 时沿用默认 0（不统计消费）。
 */
export interface ModelPricing {
  /** 基准输入价（¥/M tokens） */
  input: number
  /** 基准输出价（¥/M tokens） */
  output: number
  /** 基准缓存命中价（¥/M tokens） */
  cacheRead: number
  /** 基准缓存写入价（¥/M tokens） */
  cacheWrite: number
  /** 高峰时段列表（空数组 = 不分时段） */
  peakPeriods: ModelPeakPeriod[]
}

/**
 * 模型配置实体：每行 = 一个模型（endpoint + model）。
 * - source='preset' 时 presetProvider 为 builtin provider id，baseUrl 可选覆盖。
 * - source='custom' 时 baseUrl 必填，presetProvider 为 null。
 * - apiKeyEncrypted 仅作迁移前的旧形态保留；新配置的 key 存在 model_providers（按服务商共享）。
 * - providerId 指向 model_providers；行的 id 同时是 pi-ai 的 provider id，保持不变，
 *   因此 sessions.model / usage_logs.provider / 历史消息都不受分层改造影响。
 */
export interface ModelConfig {
  id: string
  /** 所属服务商（model_providers.id）；迁移前的旧行可能为 null。 */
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
  /** 自定义定价（null = 沿用 catalog / 0）。序列化为 JSON 存 pricing 列。 */
  pricing: ModelPricing | null
  /** safeStorage.encryptString 输出，DB 存 BLOB，读出为 Uint8Array；null = 未配置 */
  apiKeyEncrypted: Uint8Array | null
  /** unix ms 时间戳（与 sessions/messages 一致）。 */
  createdAt: number
  updatedAt: number
}

export interface CreateModelConfigParams {
  /** 所属服务商（新链路必填；旧单模型链路可空）。 */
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
  apiKeyEncrypted?: Uint8Array | null
}

export interface UpdateModelConfigParams {
  providerId?: string | null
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
  /** null = 清除（回退 catalog/0），undefined = 不修改 */
  pricing?: ModelPricing | null
  /** null = 清除，undefined = 不修改，Uint8Array = 覆盖 */
  apiKeyEncrypted?: Uint8Array | null
}

/** 数据库行类型（内部）：model_configs 表 */
export interface ModelConfigRow {
  id: string
  provider_id: string | null
  display_name: string
  source: string
  preset_provider: string | null
  api_format: string
  base_url: string | null
  model_id: string
  context_window: number
  max_tokens: number
  multimodal: number
  reasoning: number
  /** pricing 列：JSON 字符串或 null */
  pricing: string | null
  api_key_encrypted: Uint8Array | null
  created_at: number
  updated_at: number
}

// ==================== 服务商（模型分组的父实体） ====================

/**
 * 服务商：一个 endpoint 的公共配置（Key / 地址 / 协议），下挂多个模型。
 * 同一份 Key 只存一处：改 Key、换地址、换代理都只影响一行。
 */
export interface ModelProvider {
  id: string
  name: string
  source: ModelConfigSource
  presetProvider: string | null
  apiFormat: ApiFormat
  baseUrl: string | null
  /** safeStorage 加密后的 Key（null = 未配置）。列表查询不读此列。 */
  apiKeyEncrypted: Uint8Array | null
  createdAt: number
  updatedAt: number
}

export interface CreateModelProviderParams {
  name: string
  source: ModelConfigSource
  presetProvider?: string | null
  apiFormat: ApiFormat
  baseUrl?: string | null
  apiKeyEncrypted?: Uint8Array | null
}

export interface UpdateModelProviderParams {
  name?: string
  source?: ModelConfigSource
  presetProvider?: string | null
  apiFormat?: ApiFormat
  baseUrl?: string | null
  apiKeyEncrypted?: Uint8Array | null
}

export interface ModelProviderRow {
  id: string
  name: string
  source: string
  preset_provider: string | null
  api_format: string
  base_url: string | null
  api_key_encrypted: Uint8Array | null
  created_at: number
  updated_at: number
}
