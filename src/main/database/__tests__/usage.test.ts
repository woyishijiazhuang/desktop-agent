import { beforeEach, describe, expect, it } from 'vitest'
import { DatabaseSync } from 'node:sqlite'
import { initSchema } from '../schema'
import { createUsageApi, type UsageApi } from '../usage'

/**
 * usage_logs 缓存观测列（cache_read/cache_write）的落库、聚合与老库重建迁移。
 * 迁移路径是本次变更风险最高的部分：老库整表重建既要补列，又要保住既有数据、
 * 索引与修正后的 kind CHECK（旧 CHECK 漏 'review'，AI 审核用量曾被拒插入）。
 */

/** 老库形状：无 cache 列 + 旧 CHECK（不含 'review'）。 */
const OLD_DDL = `
  CREATE TABLE usage_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('chat','title','compress','welcome')),
    provider TEXT,
    model TEXT,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    cost REAL NOT NULL DEFAULT 0,
    timestamp INTEGER NOT NULL,
    FOREIGN KEY (session_id) REFERENCES sessions(id)
  ) STRICT
`

let db: DatabaseSync
let api: UsageApi

beforeEach(() => {
  db = new DatabaseSync(':memory:')
  api = createUsageApi(db)
})

function record(over: Partial<Parameters<UsageApi['recordUsage']>[0]> = {}): void {
  api.recordUsage({
    sessionId: 's1',
    kind: 'chat',
    provider: 'deepseek',
    model: 'deepseek-chat',
    promptTokens: 100,
    completionTokens: 50,
    cost: 0.001,
    timestamp: 1000,
    ...over
  })
}

describe('recordUsage 缓存字段', () => {
  beforeEach(() => {
    initSchema(db)
    db.prepare("INSERT INTO sessions (id, title, workdir) VALUES ('s1', '测试', '/tmp')").run()
  })

  it('缺省时缓存列落 0，显式传入时原样保存', () => {
    record()
    record({ cacheRead: 800, cacheWrite: 1200 })
    const rows = db
      .prepare('SELECT cache_read, cache_write FROM usage_logs ORDER BY id')
      .all() as unknown as { cache_read: number; cache_write: number }[]
    expect(rows).toEqual([
      { cache_read: 0, cache_write: 0 },
      { cache_read: 800, cache_write: 1200 }
    ])
  })

  it('AI 审核用量（kind=review）可正常插入', () => {
    expect(() => record({ kind: 'review' })).not.toThrow()
    const row = db.prepare("SELECT kind FROM usage_logs WHERE kind = 'review'").get()
    expect(row).toBeTruthy()
  })

  it('getUsageStats 汇总 cache_read/cache_write', () => {
    record({ cacheRead: 800, cacheWrite: 1200 })
    record({ cacheRead: 200, cacheWrite: 0, timestamp: 2000 })
    const stats = api.getUsageStats(null)
    expect(stats.cacheRead).toBe(1000)
    expect(stats.cacheWrite).toBe(1200)
    expect(stats.promptTokens).toBe(200)
  })
})

describe('老库 usage_logs 重建迁移', () => {
  beforeEach(() => {
    // 模拟存量库：先建全套新表，再把 usage_logs 换回老形状（无 cache 列 + 旧 CHECK）并灌数，
    // 第二次 initSchema 检测到缺列 → 触发整表重建迁移。
    initSchema(db)
    db.exec('DROP TABLE usage_logs')
    db.exec(OLD_DDL)
    db.prepare("INSERT INTO sessions (id, title, workdir) VALUES ('s1', '测试', '/tmp')").run()
    db.prepare(
      `INSERT INTO usage_logs (session_id, kind, provider, model, prompt_tokens, completion_tokens, cost, timestamp)
       VALUES ('s1', 'chat', 'deepseek', 'deepseek-chat', 100, 50, 0.001, 1000)`
    ).run()
    initSchema(db)
  })

  it('补出缓存列且既有数据完好', () => {
    const rows = db
      .prepare('SELECT id, kind, prompt_tokens, cache_read, cache_write FROM usage_logs')
      .all() as unknown as {
      id: number
      kind: string
      prompt_tokens: number
      cache_read: number
      cache_write: number
    }[]
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      kind: 'chat',
      prompt_tokens: 100,
      cache_read: 0,
      cache_write: 0
    })
    // AUTOINCREMENT 序列随数据延续：新插入的 id 不与旧行冲突
    const nextId = (
      db
        .prepare(
          `INSERT INTO usage_logs (session_id, kind, prompt_tokens, completion_tokens, cost, timestamp)
           VALUES ('s1', 'chat', 1, 1, 0, 3000) RETURNING id`
        )
        .get() as { id: number }
    ).id
    expect(nextId).toBeGreaterThan(rows[0].id)
  })

  it('重建后索引仍在', () => {
    const idx = db
      .prepare(
        `SELECT name FROM sqlite_master WHERE type='index'
         AND name IN ('idx_usage_logs_timestamp', 'idx_usage_logs_session')`
      )
      .all() as { name: string }[]
    expect(idx.map((i) => i.name).sort()).toEqual([
      'idx_usage_logs_session',
      'idx_usage_logs_timestamp'
    ])
  })

  it('重建后的 CHECK 接受 review，且迁移幂等（二次 initSchema 不动表）', () => {
    expect(() => record({ kind: 'review' })).not.toThrow()
    const before = db.prepare('SELECT COUNT(*) AS c FROM usage_logs').get() as { c: number }
    initSchema(db) // 第二次：缺列条件不成立，应跳过重建
    const after = db.prepare('SELECT COUNT(*) AS c FROM usage_logs').get() as { c: number }
    expect(after.c).toBe(before.c)
  })
})

describe('迁移中断后的自愈', () => {
  /** 模拟「上次迁移崩在 CREATE 之后 / RENAME 之前」：老表仍在，且残留重建表。 */
  beforeEach(() => {
    initSchema(db)
    db.exec('DROP TABLE usage_logs')
    db.exec(OLD_DDL)
    db.prepare("INSERT INTO sessions (id, title, workdir) VALUES ('s1', '测试', '/tmp')").run()
    db.exec(`INSERT INTO usage_logs (session_id, kind, prompt_tokens, completion_tokens, cost, timestamp)
             VALUES ('s1', 'chat', 100, 50, 0.001, 1000)`)
    // 残留半成品：只有表壳、没有数据（正是崩溃点的形态）
    db.exec('CREATE TABLE usage_logs_rebuild (id INTEGER PRIMARY KEY, junk TEXT)')
  })

  it('残留 usage_logs_rebuild 不再让初始化抛错，且旧数据完整迁入', () => {
    expect(() => initSchema(db)).not.toThrow()
    const rows = db
      .prepare('SELECT kind, prompt_tokens, cache_read FROM usage_logs')
      .all() as unknown as { kind: string; prompt_tokens: number; cache_read: number }[]
    expect(rows).toEqual([{ kind: 'chat', prompt_tokens: 100, cache_read: 0 }])
    // 半成品表被清理，不会遗留在库里
    const leftover = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='usage_logs_rebuild'")
      .get()
    expect(leftover).toBeUndefined()
  })

  it('迁移失败整体回滚：旧表与数据原样保留，不留半成品', () => {
    // 先清掉 beforeEach 造的上一次残留表：本用例要验证的是「本次失败不产生新半成品」
    //（回滚会把调用前的状态原样恢复，所以基线要干净）
    db.exec('DROP TABLE usage_logs_rebuild')
    // 让 INSERT 失败：换成「更早期版本」的无 CHECK 老表，塞一条 kind 不合法的行
    //（新表 STRICT + CHECK 会拒收，正是迁移中途失败的形态）
    db.exec('DROP TABLE usage_logs')
    db.exec(`
      CREATE TABLE usage_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        provider TEXT,
        model TEXT,
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        cost REAL NOT NULL DEFAULT 0,
        timestamp INTEGER NOT NULL,
        FOREIGN KEY (session_id) REFERENCES sessions(id)
      ) STRICT
    `)
    db.exec(`INSERT INTO usage_logs (session_id, kind, prompt_tokens, completion_tokens, cost, timestamp)
             VALUES ('s1', 'legacy-unknown', 100, 50, 0.001, 1000)`)
    expect(() => initSchema(db)).toThrow()
    const cols = (
      db.prepare('PRAGMA table_info(usage_logs)').all() as unknown as { name: string }[]
    ).map((c) => c.name)
    expect(cols).not.toContain('cache_read') // 回滚后仍是老结构
    const left = db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='usage_logs_rebuild'")
      .get()
    expect(left).toBeUndefined() // 半成品被回滚掉
    const kept = db.prepare('SELECT kind FROM usage_logs').get() as { kind: string }
    expect(kept.kind).toBe('legacy-unknown')
  })
})
