import { app } from 'electron'
import { DatabaseSync } from 'node:sqlite'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { mkdirSync } from 'node:fs'
import { createLogger } from '../utils/log'
import { SYSTEM_PROMPT_REVISION } from '../agent/types'
import { initSchema } from './schema'
import { createSessionsApi } from './sessions'
import { createMessagesApi } from './messages'
import { createMemoriesApi } from './memory'
import { createModelConfigsApi } from './model-configs'
import { createModelProvidersApi } from './model-providers'
import { createMcpServersApi } from './mcp-servers'
import { createUsageApi } from './usage'
import { createSettingsApi } from './settings'
import { createKnowledgeApi } from './knowledge'
import { createWorkspacesApi } from './workspaces'
import { createVoiceTtsCacheApi } from './voice-tts-cache'
import { createFileHistoryApi } from './file-history'
import { createSettingRevisionsApi } from './setting-revisions'
import { createScheduledTasksApi } from './scheduled-tasks'

// 重新导出类型，保持既有 import 路径（如 '../database'）不变。
export * from './types'

// ==================== 数据库核心 ====================

/** 回收站保留期（天）：删除的会话超过该天数后，在应用启动时被物理清除。 */
export const DELETED_SESSION_RETENTION_DAYS = 30

const log = createLogger('db')

// 启动打点：db 打开发生在主进程模块图 import 阶段（早于 app ready），
// 在此记录自身耗时，配合 window-manager/index 的加载完成日志还原完整启动链路。
const dbStartT0 = performance.now()

const dbPath = path.join(app.getPath('userData'), 'data.db')
const raw = new DatabaseSync(dbPath, {
  enableForeignKeyConstraints: true,
  timeout: 5000
})
// WAL 模式：读写并发不互锁（agent 落库与 UI 读取并行），并减少 fsync 次数。
raw.exec('PRAGMA journal_mode = WAL')
initSchema(raw)

// ==================== 工作区迁移 ====================
// 存量会话此前无 workdir 概念：读取旧全局设置 agent.workdir（无则 userData/work）回填全部空串会话，
// 并确保至少存在一个工作区行（默认工作区，供启动时开窗）。幂等：仅回填空串行、仅空表时建默认行。
// 旧设置项在 P3 替换解析链路时移除（见 agent/workdir.ts 的 resolveSessionWorkdir）。
function resolveDefaultWorkdir(): string {
  const row = raw.prepare("SELECT value FROM settings WHERE key = 'agent.workdir'").get() as
    | { value: string }
    | undefined
  const dir = row ? (JSON.parse(row.value) as string) : path.join(app.getPath('userData'), 'work')
  mkdirSync(dir, { recursive: true })
  return dir
}

function defaultWorkspaceName(workdir: string): string {
  const parts = workdir.replace(/[\\/]+$/, '').split(/[\\/]/)
  const last = parts[parts.length - 1]
  return last || workdir
}

/** 缺省工作区目录（createSession 未指定 workdir 时回退；迁移期读旧全局设置）。 */
export { resolveDefaultWorkdir }

{
  const legacyWorkdir = resolveDefaultWorkdir()
  const backfilled = raw
    .prepare("UPDATE sessions SET workdir = ? WHERE workdir = ''")
    .run(legacyWorkdir)
  const hasWorkspace = raw.prepare('SELECT 1 FROM workspaces LIMIT 1').get()
  if (!hasWorkspace) {
    raw
      .prepare(
        'INSERT INTO workspaces (workdir, name, last_opened_at, created_at) VALUES (?, ?, ?, ?)'
      )
      .run(legacyWorkdir, defaultWorkspaceName(legacyWorkdir), Date.now(), Date.now())
  }
  // 旧全局设置已由 workspaces 表 + sessions.workdir 取代，直接移除（不保留兼容代码）
  raw.prepare("DELETE FROM settings WHERE key = 'agent.workdir'").run()
  if (backfilled.changes > 0 || !hasWorkspace) {
    log.info('工作区迁移完成', {
      workdir: legacyWorkdir,
      backfilledSessions: backfilled.changes
    })
  }
}

// ==================== 服务商分层迁移 ====================
// 旧模型配置一行 = 一个 endpoint + 一个模型（Key 每行一份）。新增 model_providers 后，
// 把「同 source / 同预置服务商 / 同 baseUrl / 同协议」的旧行归到同一个服务商，Key 上收。
// 只回填 provider_id，不改行 id —— ModelKey / sessions.model / usage_logs.provider 全部保持不变。
// 幂等：只处理 provider_id IS NULL 的行；行内旧 Key 保留作读取兜底（getDecryptedApiKey 先父后子）。
{
  const pending = raw
    .prepare(
      `SELECT id, display_name, source, preset_provider, api_format, base_url,
              api_key_encrypted, created_at
       FROM model_configs WHERE provider_id IS NULL ORDER BY created_at ASC`
    )
    .all() as unknown as {
    id: string
    display_name: string
    source: string
    preset_provider: string | null
    api_format: string
    base_url: string | null
    api_key_encrypted: Uint8Array | null
    created_at: number
  }[]

  if (pending.length > 0) {
    const groupKey = (c: {
      source: string
      preset_provider: string | null
      base_url: string | null
      api_format: string
    }): string => `${c.source}|${c.preset_provider ?? ''}|${c.base_url ?? ''}|${c.api_format}`

    const existing = raw
      .prepare(
        `SELECT id, source, preset_provider, api_format, base_url, api_key_encrypted
         FROM model_providers`
      )
      .all() as unknown as {
      id: string
      source: string
      preset_provider: string | null
      api_format: string
      base_url: string | null
      api_key_encrypted: Uint8Array | null
    }[]
    const byGroup = new Map(existing.map((p) => [groupKey(p), p]))

    const insertProvider = raw.prepare(
      `INSERT INTO model_providers
        (id, name, source, preset_provider, api_format, base_url, api_key_encrypted, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    const setKey = raw.prepare(
      'UPDATE model_providers SET api_key_encrypted = ?, updated_at = ? WHERE id = ?'
    )
    const bindConfig = raw.prepare('UPDATE model_configs SET provider_id = ? WHERE id = ?')

    for (const c of pending) {
      const group = groupKey(c)
      let provider = byGroup.get(group)
      if (!provider) {
        const id = crypto.randomUUID()
        insertProvider.run(
          id,
          c.display_name,
          c.source,
          c.preset_provider,
          c.api_format,
          c.base_url,
          c.api_key_encrypted,
          c.created_at,
          c.created_at
        )
        provider = {
          id,
          source: c.source,
          preset_provider: c.preset_provider,
          api_format: c.api_format,
          base_url: c.base_url,
          api_key_encrypted: c.api_key_encrypted
        }
        byGroup.set(group, provider)
      } else if (!provider.api_key_encrypted && c.api_key_encrypted) {
        // 同组里只有部分行存了 Key：把第一份补到服务商上
        setKey.run(c.api_key_encrypted, Date.now(), provider.id)
        provider.api_key_encrypted = c.api_key_encrypted
      }
      bindConfig.run(provider.id, c.id)
    }

    log.info('模型配置已迁移到服务商分层', {
      configs: pending.length,
      providers: byGroup.size
    })
  }
}

// ==================== 内置提示词版本 ====================
// 内置系统提示的固定段落由代码拼装，但会话会把首次拼装结果固化成快照（保前缀缓存）。
// 段落变更后老会话不会自动感知，因此用版本号触发一次性失效：版本不一致就清空快照，
// 下次 Agent 创建时按新代码重建。幂等：只在不一致时执行一次。
{
  const row = raw.prepare("SELECT value FROM settings WHERE key = 'prompt.revision'").get() as
    | { value: string }
    | undefined
  const applied = row ? Number(JSON.parse(row.value)) : 0
  if (applied !== SYSTEM_PROMPT_REVISION) {
    const cleared = raw.prepare('UPDATE sessions SET resolved_system_prompt = NULL').run()
    raw
      .prepare(
        "INSERT INTO settings (key, value) VALUES ('prompt.revision', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
      )
      .run(JSON.stringify(SYSTEM_PROMPT_REVISION))
    log.info('内置提示词版本变更，会话提示快照已失效', {
      from: applied,
      to: SYSTEM_PROMPT_REVISION,
      sessions: cleared.changes
    })
  }
}

const messages = createMessagesApi(raw)
const sessions = createSessionsApi(raw, {
  getMessage: messages.getMessage,
  listMessagesBySession: messages.listMessagesBySession,
  resolveDefaultWorkdir
})

// 方案 B 兜底：应用启动时物理清理超过保留期（30 天）的回收站数据。
const purged = sessions.purgeExpiredDeletedSessions(DELETED_SESSION_RETENTION_DAYS)
log.info('数据库已打开', {
  path: dbPath,
  purgedExpiredSessions: purged,
  openMs: Math.round(performance.now() - dbStartT0)
})

/** 数据库单例（按领域分组的 API 门面）。 */
export const db = {
  ...sessions,
  ...messages,
  ...createMemoriesApi(raw),
  ...createModelConfigsApi(raw),
  ...createModelProvidersApi(raw),
  ...createMcpServersApi(raw),
  ...createUsageApi(raw),
  ...createSettingsApi(raw),
  ...createKnowledgeApi(raw),
  ...createWorkspacesApi(raw),
  ...createVoiceTtsCacheApi(raw),
  ...createFileHistoryApi(raw),
  ...createSettingRevisionsApi(raw),
  ...createScheduledTasksApi(raw),

  getDbPath(): string {
    return raw.location() ?? ''
  },

  close(): void {
    raw.close()
  }
}
