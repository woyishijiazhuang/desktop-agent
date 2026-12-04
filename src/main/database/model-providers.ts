import type { DatabaseSync } from 'node:sqlite'
import type {
  CreateModelProviderParams,
  ModelProvider,
  ModelProviderRow,
  UpdateModelProviderParams
} from './types'
import { toModelProvider } from './utils'

/** 服务商域 API（index.ts 组装进 db 门面）。 */
export interface ModelProvidersApi {
  createModelProvider(params: CreateModelProviderParams): ModelProvider
  listModelProviders(): ModelProvider[]
  listModelProviderHasKeyIds(): string[]
  getModelProvider(id: string): ModelProvider | undefined
  updateModelProvider(id: string, params: UpdateModelProviderParams): ModelProvider
  deleteModelProvider(id: string): void
  getModelProviderApiKey(id: string): Uint8Array | undefined
  upsertModelProviderApiKey(id: string, encrypted: Uint8Array | null): void
}

/**
 * 服务商（model_providers CRUD）。
 * 列表与单查都不带密文列；key 存在性由 listModelProviderHasKeyIds 单独批量查。
 */
export function createModelProvidersApi(db: DatabaseSync): ModelProvidersApi {
  const api: ModelProvidersApi = {
    createModelProvider(params: CreateModelProviderParams): ModelProvider {
      const id = crypto.randomUUID()
      db.prepare(
        `INSERT INTO model_providers
          (id, name, source, preset_provider, api_format, base_url, api_key_encrypted)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        params.name,
        params.source,
        params.presetProvider ?? null,
        params.apiFormat,
        params.baseUrl ?? null,
        params.apiKeyEncrypted ?? null
      )
      return api.getModelProvider(id)!
    },

    listModelProviders(): ModelProvider[] {
      const rows = db
        .prepare(
          `SELECT id, name, source, preset_provider, api_format, base_url, created_at, updated_at
           FROM model_providers ORDER BY created_at ASC`
        )
        .all() as unknown as ModelProviderRow[]
      return rows.map((r) => toModelProvider(r, true))
    },

    listModelProviderHasKeyIds(): string[] {
      const rows = db
        .prepare('SELECT id FROM model_providers WHERE api_key_encrypted IS NOT NULL')
        .all() as { id: string }[]
      return rows.map((r) => r.id)
    },

    getModelProvider(id: string): ModelProvider | undefined {
      const row = db.prepare('SELECT * FROM model_providers WHERE id = ?').get(id) as unknown as
        | ModelProviderRow
        | undefined
      return row ? toModelProvider(row) : undefined
    },

    updateModelProvider(id: string, params: UpdateModelProviderParams): ModelProvider {
      const sets: string[] = []
      const values: (string | number | null | Uint8Array)[] = []
      if (params.name !== undefined) {
        sets.push('name = ?')
        values.push(params.name)
      }
      if (params.source !== undefined) {
        sets.push('source = ?')
        values.push(params.source)
      }
      if (params.presetProvider !== undefined) {
        sets.push('preset_provider = ?')
        values.push(params.presetProvider)
      }
      if (params.apiFormat !== undefined) {
        sets.push('api_format = ?')
        values.push(params.apiFormat)
      }
      if (params.baseUrl !== undefined) {
        sets.push('base_url = ?')
        values.push(params.baseUrl)
      }
      if (params.apiKeyEncrypted !== undefined) {
        sets.push('api_key_encrypted = ?')
        values.push(params.apiKeyEncrypted)
      }
      if (sets.length > 0) {
        sets.push('updated_at = ?')
        values.push(Date.now())
        values.push(id)
        db.prepare(`UPDATE model_providers SET ${sets.join(', ')} WHERE id = ?`).run(...values)
      }
      return api.getModelProvider(id)!
    },

    deleteModelProvider(id: string): void {
      db.prepare('DELETE FROM model_providers WHERE id = ?').run(id)
    },

    getModelProviderApiKey(id: string): Uint8Array | undefined {
      const row = db
        .prepare('SELECT api_key_encrypted FROM model_providers WHERE id = ?')
        .get(id) as unknown as { api_key_encrypted: Uint8Array | null } | undefined
      return row?.api_key_encrypted ?? undefined
    },

    upsertModelProviderApiKey(id: string, encrypted: Uint8Array | null): void {
      db.prepare(
        `UPDATE model_providers
         SET api_key_encrypted = ?, updated_at = ?
         WHERE id = ?`
      ).run(encrypted, Date.now(), id)
    }
  }
  return api
}
