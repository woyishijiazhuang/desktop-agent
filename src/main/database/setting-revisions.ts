import type { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { createLogger } from '../utils/log'
import type {
  AddSettingRevisionParams,
  SettingRevision,
  SettingRevisionRow,
  SettingRevisionSource
} from './types'

const log = createLogger('db')

/** 审计保留条数：够回溯最近几十次变更，又不至于把库撑大。 */
export const SETTING_REVISION_KEEP = 100

function parseValue(raw: string | null): unknown {
  if (raw === null) return undefined
  try {
    return JSON.parse(raw)
  } catch {
    return raw
  }
}

function toSource(v: string): SettingRevisionSource {
  return v === 'agent' ? 'agent' : 'user'
}

function toRevision(row: SettingRevisionRow): SettingRevision {
  return {
    id: row.id,
    key: row.key,
    oldValue: parseValue(row.old_value),
    newValue: parseValue(row.new_value),
    source: toSource(row.source),
    createdAt: row.created_at,
    revertedAt: row.reverted_at
  }
}

/** settings 变更审计 API（index.ts 组装进 db 门面）。 */
export interface SettingRevisionsApi {
  addSettingRevision(params: AddSettingRevisionParams): SettingRevision
  /** 最近的变更记录（新的在前）。 */
  listSettingRevisions(limit?: number): SettingRevision[]
  getSettingRevision(id: string): SettingRevision | undefined
  /** 标记已撤回（记录保留，撤回后不再重复撤回）。 */
  markSettingRevisionReverted(id: string): void
}

/** 变更审计：写入 + 查询 + 撤回标记（超上限自动裁剪最旧记录）。 */
export function createSettingRevisionsApi(db: DatabaseSync): SettingRevisionsApi {
  return {
    addSettingRevision(params: AddSettingRevisionParams): SettingRevision {
      const id = randomUUID()
      const now = Date.now()
      db.prepare(
        `INSERT INTO setting_revisions (id, key, old_value, new_value, source, created_at, reverted_at)
         VALUES (?, ?, ?, ?, ?, ?, NULL)`
      ).run(
        id,
        params.key,
        params.oldValue === undefined ? null : JSON.stringify(params.oldValue),
        params.newValue === undefined ? null : JSON.stringify(params.newValue),
        params.source,
        now
      )
      // 只保留最近 N 条：按 created_at 倒序取第 N 条之后的全删
      db.prepare(
        `DELETE FROM setting_revisions WHERE id NOT IN (
           SELECT id FROM setting_revisions ORDER BY created_at DESC LIMIT ?
         )`
      ).run(SETTING_REVISION_KEEP)
      log.debug('记录设置变更', { key: params.key, source: params.source })
      return toRevision(
        db
          .prepare('SELECT * FROM setting_revisions WHERE id = ?')
          .get(id) as unknown as SettingRevisionRow
      )
    },

    listSettingRevisions(limit = SETTING_REVISION_KEEP): SettingRevision[] {
      const rows = db
        .prepare('SELECT * FROM setting_revisions ORDER BY created_at DESC LIMIT ?')
        .all(limit) as unknown as SettingRevisionRow[]
      return rows.map(toRevision)
    },

    getSettingRevision(id: string): SettingRevision | undefined {
      const row = db.prepare('SELECT * FROM setting_revisions WHERE id = ?').get(id) as unknown as
        | SettingRevisionRow
        | undefined
      return row ? toRevision(row) : undefined
    },

    markSettingRevisionReverted(id: string): void {
      db.prepare('UPDATE setting_revisions SET reverted_at = ? WHERE id = ?').run(Date.now(), id)
    }
  }
}
