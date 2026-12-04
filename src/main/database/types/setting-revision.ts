/**
 * settings 变更审计记录（供「撤回」与「谁改的」追溯）。
 *
 * 只记录**经过工具或设置页写入**且新旧值不同的变更；值以 JSON 字符串存
 *（与 settings 表一致的序列化方式），读取时再解析。
 */
export type SettingRevisionSource = 'user' | 'agent'

export interface SettingRevision {
  id: string
  /** settings 表键（SettingKey）。 */
  key: string
  /** 变更前的值（无记录为 undefined，落库为 NULL）。 */
  oldValue: unknown
  /** 变更后的值。 */
  newValue: unknown
  /** 发起方：设置页手动 user / Agent 工具 agent。 */
  source: SettingRevisionSource
  /** unix ms。 */
  createdAt: number
  /** 已撤回时间（null = 未撤回，仍在生效）。 */
  revertedAt: number | null
}

export interface SettingRevisionRow {
  id: string
  key: string
  old_value: string | null
  new_value: string | null
  source: string
  created_at: number
  reverted_at: number | null
}

export interface AddSettingRevisionParams {
  key: string
  oldValue: unknown
  newValue: unknown
  source: SettingRevisionSource
}
