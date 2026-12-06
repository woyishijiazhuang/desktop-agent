import type { DatabaseSync } from 'node:sqlite'

/**
 * 建表 + 索引。注意：CREATE TABLE IF NOT EXISTS 不会更新已存在表的 schema。
 * 单机单版本部署：schema 变更直接改建表语句、删除旧 data.db 重建，不写迁移。
 * 所有时间列统一 unix 毫秒（INTEGER），与 messages.timestamp 同格式，避免跨表比较/排序需转换。
 */
export function initSchema(db: DatabaseSync): void {
  // 老库 sessions 无 workdir 列时先补列：后续 CREATE INDEX 引用该列，必须在建索引前完成。
  // 新库由下方 CREATE TABLE IF NOT EXISTS 直接含该列，此检查为幂等空操作。
  // 放在 DDL 之前而非文末的轻量列补齐处，否则老库在建索引时即崩溃（no such column）。
  const hasSessionsTable = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sessions'")
    .get()
  if (hasSessionsTable) {
    const earlySessionCols = (
      db.prepare('PRAGMA table_info(sessions)').all() as unknown as { name: string }[]
    ).map((c) => c.name)
    if (!earlySessionCols.includes('workdir')) {
      db.exec("ALTER TABLE sessions ADD COLUMN workdir TEXT NOT NULL DEFAULT ''")
    }
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '新会话',
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'ended')),
      model TEXT,
      thinking_level TEXT,
      system_prompt TEXT,
      -- 所属工作区（workdir 绝对路径）：会话按工作区隔离，空串表示未迁移/默认归属。
      workdir TEXT NOT NULL DEFAULT '',
      -- 最终组装后的系统提示词快照：会话首次创建 Agent 时固化（时间/记忆等一次固定），
      -- 重建 Agent 直接复用，保证 systemPrompt 前缀跨重建稳定、命中 LLM 前缀缓存。
      -- 失效时机：自定义提示词变更（updateSession 自动清空）、全局默认提示词变更（clearResolvedSystemPrompts）。
      resolved_system_prompt TEXT,
      parent_session_id TEXT,
      compress_summary TEXT,
      compress_last_index INTEGER,
      compress_version INTEGER NOT NULL DEFAULT 0,
      deleted_at INTEGER,
      pinned INTEGER NOT NULL DEFAULT 0,
      archived INTEGER NOT NULL DEFAULT 0,
      -- 当前计划（exit_plan_mode 批准后写入，供审阅/回看/跨会话复用；null = 无计划）。
      plan TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
      last_active_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
      FOREIGN KEY (parent_session_id) REFERENCES sessions(id) ON DELETE SET NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      tool_call_id TEXT,
      tool_name TEXT,
      model TEXT,
      provider TEXT,
      finish_reason TEXT,
      timestamp INTEGER NOT NULL,
      metadata TEXT,
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    ) STRICT;

    CREATE TABLE IF NOT EXISTS model_providers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      source TEXT NOT NULL CHECK(source IN ('preset','custom')),
      preset_provider TEXT,
      api_format TEXT NOT NULL CHECK(api_format IN ('openai-completions','anthropic-messages')),
      base_url TEXT,
      api_key_encrypted BLOB,
      created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
    ) STRICT;

    -- settings 变更审计（谁改的 / 旧值 → 新值 / 可撤回）：AI 自配置的追溯与后悔药
    CREATE TABLE IF NOT EXISTS setting_revisions (
      id TEXT PRIMARY KEY,
      key TEXT NOT NULL,
      old_value TEXT,
      new_value TEXT,
      source TEXT NOT NULL CHECK(source IN ('user','agent')),
      created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
      reverted_at INTEGER
    ) STRICT;
    CREATE INDEX IF NOT EXISTS idx_setting_revisions_created
      ON setting_revisions(created_at DESC);

    CREATE TABLE IF NOT EXISTS model_configs (
      id TEXT PRIMARY KEY,
      provider_id TEXT,
      display_name TEXT NOT NULL,
      source TEXT NOT NULL CHECK(source IN ('preset','custom')),
      preset_provider TEXT,
      api_format TEXT NOT NULL CHECK(api_format IN ('openai-completions','anthropic-messages')),
      base_url TEXT,
      model_id TEXT NOT NULL,
      context_window INTEGER NOT NULL,
      max_tokens INTEGER NOT NULL,
      multimodal INTEGER NOT NULL DEFAULT 0,
      reasoning INTEGER NOT NULL DEFAULT 0,
      pricing TEXT,
      api_key_encrypted BLOB,
      created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
    ) STRICT;

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    ) STRICT;

    CREATE TABLE IF NOT EXISTS mcp_servers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      transport TEXT NOT NULL CHECK(transport IN ('stdio','http')),
      command TEXT,
      args TEXT,
      env TEXT,
      url TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      -- 1 = 随包内置预设播种的配置（默认关闭），0 = 用户自己添加。仅标识来源，行为等同普通配置。
      builtin INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
    ) STRICT;

    -- 旧的 provider 级凭证表已由 model_configs 取代，直接删除。
    DROP TABLE IF EXISTS credentials;

    -- 全文搜索索引：FTS5 表（rowid 与 messages.id 一一对应）。
    -- text 存「提取后的可搜索文本」（2-gram 化，见 toFtsIndexText）。
    -- 不用 content=''（contentless）：该模式不支持 DELETE/UPDATE，而索引需随消息增删改同步。
    -- 索引由消息增删改事务手动同步（FTS5 不跟随 messages 变化，也无级联）。
    CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
      text,
      tokenize='unicode61'
    );

    -- 长期记忆（跨会话全局单层）。source 区分手动/自动，自动抽取永不改动手动条目。
    CREATE TABLE IF NOT EXISTS memories (
      id TEXT PRIMARY KEY,
      content TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'general' CHECK(category IN ('general','preference','fact','project')),
      source TEXT NOT NULL DEFAULT 'manual' CHECK(source IN ('manual','auto')),
      created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
    ) STRICT;

    -- 用量日志：每次 LLM 调用（对话/标题生成/压缩摘要）记录一条，token 统计的唯一数据源。
    -- 不挂在 messages 上：辅助调用（标题/压缩）不产生消息，但同样消耗 token。
    -- 不级联删除：会话删除后保留用量记录，确保统计图表不受影响。
    -- 物理删除会话时由调用方手动清理 usage_logs（避免统计孤儿数据无限增长）。
    CREATE TABLE IF NOT EXISTS usage_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK(kind IN ('chat','title','compress','welcome','review')),
      provider TEXT,
      model TEXT,
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      -- 提供方上报的前缀缓存命中/写入 tokens（pi-ai Usage.cacheRead/cacheWrite 归一化）：
      -- 命中量骤降是「前缀失效」的直接信号，用于区分 TTL 到期（正常）与提示词/工具集被改（异常）。
      cache_read INTEGER NOT NULL DEFAULT 0,
      cache_write INTEGER NOT NULL DEFAULT 0,
      cost REAL NOT NULL DEFAULT 0,
      timestamp INTEGER NOT NULL,
      FOREIGN KEY (session_id) REFERENCES sessions(id)
    ) STRICT;

    -- 记忆全文搜索索引：rowid 为 memories.id 的 FNV-1a 哈希（见 memory.ts rowidKey）。
    CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
      text,
      tokenize='unicode61'
    );

    -- 知识库文档（每行 = 一个导入的文档，源文件存 {userData}/knowledge/original/）。
    CREATE TABLE IF NOT EXISTS kb_documents (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      file_name TEXT NOT NULL,
      file_hash TEXT NOT NULL,
      stored_path TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'indexing' CHECK(status IN ('indexing','ready','error')),
      error TEXT,
      chunk_count INTEGER NOT NULL DEFAULT 0,
      embedding_model TEXT,
      created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
      updated_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
    ) STRICT;

    -- 知识块（切片单元，检索与向量载体）。embedding 为 Float32Array 序列化。
    CREATE TABLE IF NOT EXISTS kb_chunks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      doc_id TEXT NOT NULL,
      seq INTEGER NOT NULL,
      title TEXT,
      content TEXT NOT NULL,
      start_pos INTEGER NOT NULL DEFAULT 0,
      embedding BLOB,
      embedding_model TEXT,
      FOREIGN KEY (doc_id) REFERENCES kb_documents(id) ON DELETE CASCADE
    ) STRICT;

    -- 知识块全文索引：rowid 与 kb_chunks.id 一一对应（2-gram，复用 fts.ts）。
    CREATE VIRTUAL TABLE IF NOT EXISTS kb_chunks_fts USING fts5(
      text,
      tokenize='unicode61'
    );

    -- 嵌入调用成本日志（embedding 无会话归属，不入 usage_logs，供知识库卡片价格监测）。
    CREATE TABLE IF NOT EXISTS kb_embedding_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      config_id TEXT NOT NULL,
      model TEXT NOT NULL,
      tokens INTEGER NOT NULL DEFAULT 0,
      cost REAL NOT NULL DEFAULT 0,
      timestamp INTEGER NOT NULL
    ) STRICT;

    -- 工作区：一个 workdir 绝对路径对应一个工作区（专属窗口 + 会话集合 + agent.md）。
    CREATE TABLE IF NOT EXISTS workspaces (
      workdir TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      -- 窗口位置/尺寸记忆（JSON 字符串；null = 未记录）。
      bounds TEXT,
      -- 自定义主题色（ThemeColorKey；null = 跟随全局默认，见 settings 的 appearance.themeColor）。
      theme_color TEXT,
      last_opened_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
    ) STRICT;

    -- 语音工具提示语 TTS 缓存：固定短语预生成多个语气变体存库随机播放，首个音节零合成等待。
    -- 缓存键 = (phrase, voice, style)：音色/风格指令变更即自然失效，重建时不残留旧键数据。
    CREATE TABLE IF NOT EXISTS voice_tts_cache (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      phrase TEXT NOT NULL,
      voice TEXT NOT NULL,
      style TEXT NOT NULL,
      variant INTEGER NOT NULL,
      audio TEXT NOT NULL,
      created_at INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
    ) STRICT;

    -- 文件变更历史（write_file / edit_file 每次成功落盘一条，供用户撤销，见 docs/file-undo-design.md）。
    -- before_hash 为 null = 本次为新建文件（撤销 = 删文件）；after_hash 用于撤销前乐观锁校验。
    -- 原内容以 sha256 内容寻址存 {userData}/file-history/blobs/（infra/file-history.ts）。
    -- status: applied=可撤销 / undone=已撤销 / superseded=整批回退时连带作废 /
    --         skipped=未记录快照（二进制/超限/读取失败，undo_error 存原因）/ failed=预留。
    -- 会话物理删除（purgeTrash/到期清理/工作区删除）经 FK 级联清掉记录，孤儿快照由 blob GC 回收；
    -- 软删除（回收站）保留记录（会话可恢复）。
    CREATE TABLE IF NOT EXISTS file_change_log (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id    TEXT NOT NULL,
      tool_call_id  TEXT,
      tool_name     TEXT NOT NULL,
      path          TEXT NOT NULL,
      before_hash   TEXT,
      after_hash    TEXT NOT NULL,
      bytes         INTEGER NOT NULL DEFAULT 0,
      status        TEXT NOT NULL DEFAULT 'applied'
                    CHECK(status IN ('applied','undone','superseded','failed','skipped')),
      undo_error    TEXT,
      created_at    INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
      FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
    ) STRICT;

    -- 定时任务：主进程调度器按 next_run_at 触发一次 agent run（见 infra/scheduler.ts）。
    -- schedule 为 JSON（shared/schedule.ts 的 TaskSchedule）：once / interval / daily / weekly。
    -- session_id 非空表示复用同一会话追加（否则每次新建会话）；next_run_at 由主进程计算，
    -- 渲染层只读，避免两套时间漂移。last_status 的 running 在启动时会被复位为 aborted。
    CREATE TABLE IF NOT EXISTS scheduled_tasks (
      id              TEXT PRIMARY KEY,
      title           TEXT NOT NULL,
      prompt          TEXT NOT NULL,
      workdir         TEXT NOT NULL DEFAULT '',
      schedule        TEXT NOT NULL,
      enabled         INTEGER NOT NULL DEFAULT 1,
      session_id      TEXT,
      auto_approve    INTEGER NOT NULL DEFAULT 1,
      next_run_at     INTEGER,
      last_run_at     INTEGER,
      last_status     TEXT,
      last_error      TEXT,
      last_session_id TEXT,
      run_count       INTEGER NOT NULL DEFAULT 0,
      created_at      INTEGER NOT NULL DEFAULT (unixepoch() * 1000),
      updated_at      INTEGER NOT NULL DEFAULT (unixepoch() * 1000)
    ) STRICT;

    -- 单用户应用，无 user_id 概念。
    CREATE INDEX IF NOT EXISTS idx_sessions_active ON sessions(last_active_at);    CREATE INDEX IF NOT EXISTS idx_sessions_parent ON sessions(parent_session_id);
    -- 会话按工作区隔离：列表/回收站按 (workdir, last_active_at) 过滤。
    CREATE INDEX IF NOT EXISTS idx_sessions_workdir_active ON sessions(workdir, last_active_at);
    CREATE INDEX IF NOT EXISTS idx_messages_session_id ON messages(session_id, id);
    -- 用量统计按 timestamp 范围过滤（聚合查询），单列索引避免全表扫描。
    CREATE INDEX IF NOT EXISTS idx_messages_timestamp ON messages(timestamp);
    CREATE INDEX IF NOT EXISTS idx_model_configs_updated ON model_configs(updated_at);
    -- 记忆注入/管理按最近更新排序。
    CREATE INDEX IF NOT EXISTS idx_memories_updated ON memories(updated_at);
    -- 用量统计按时间/会话过滤。
    CREATE INDEX IF NOT EXISTS idx_usage_logs_timestamp ON usage_logs(timestamp);
    CREATE INDEX IF NOT EXISTS idx_usage_logs_session ON usage_logs(session_id);
    -- 知识库：按文档查切片 / 按嵌入模型筛选可参与余弦检索的切片 / 嵌入成本按时间聚合。
    CREATE INDEX IF NOT EXISTS idx_kb_chunks_doc ON kb_chunks(doc_id, seq);
    CREATE INDEX IF NOT EXISTS idx_kb_chunks_emb ON kb_chunks(embedding_model);
    CREATE INDEX IF NOT EXISTS idx_kb_embedding_logs_ts ON kb_embedding_logs(timestamp);
    -- 语音 TTS 缓存唯一键（含变体序号），供 upsert 与按 key 查询。
    CREATE UNIQUE INDEX IF NOT EXISTS idx_voice_tts_cache_key ON voice_tts_cache(phrase, voice, style, variant);
    -- 文件变更历史：按会话列出 / 同路径 superseded 检查 / 按时间清理。
    CREATE INDEX IF NOT EXISTS idx_fcl_session ON file_change_log(session_id, id);
    CREATE INDEX IF NOT EXISTS idx_fcl_path ON file_change_log(path, id);
    CREATE INDEX IF NOT EXISTS idx_fcl_created ON file_change_log(created_at);
    -- 调度器每轮只取「启用 + 到点」的任务，复合索引避免全表扫描。
    CREATE INDEX IF NOT EXISTS idx_sched_due ON scheduled_tasks(enabled, next_run_at);
  `)

  // 轻量列清理：token 统计已由 usage_logs 取代，物理移除 messages 的 token 用量列与
  // usage_logs 遗留的 source_message_id（仅旧库存在，新建库建表时已不含这些列）。
  const tableCols = (table: string): string[] =>
    (db.prepare(`PRAGMA table_info(${table})`).all() as unknown as { name: string }[]).map(
      (c) => c.name
    )
  for (const col of ['prompt_tokens', 'completion_tokens', 'cost']) {
    if (tableCols('messages').includes(col)) db.exec(`ALTER TABLE messages DROP COLUMN ${col}`)
  }
  db.exec('DROP INDEX IF EXISTS idx_usage_logs_source')
  if (tableCols('usage_logs').includes('source_message_id')) {
    db.exec('ALTER TABLE usage_logs DROP COLUMN source_message_id')
  }

  // 轻量列补齐：老库 model_configs 无 pricing 列时直接补列，保留既有数据
  //（仅新增可空列，不改旧结构；不引入完整迁移体系）。
  const configCols = (
    db.prepare('PRAGMA table_info(model_configs)').all() as unknown as { name: string }[]
  ).map((c) => c.name)
  if (!configCols.includes('pricing')) {
    db.exec('ALTER TABLE model_configs ADD COLUMN pricing TEXT')
  }
  // 轻量列补齐：服务商父表上线后，老库 model_configs 补 provider_id（数据回填见 database/index.ts）。
  if (!configCols.includes('provider_id')) {
    db.exec('ALTER TABLE model_configs ADD COLUMN provider_id TEXT')
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_model_configs_provider ON model_configs(provider_id)')

  // 轻量列补齐：老库 sessions 无 resolved_system_prompt 列时补列（可空列，保留既有会话）。
  const sessionCols = (
    db.prepare('PRAGMA table_info(sessions)').all() as unknown as { name: string }[]
  ).map((c) => c.name)
  if (!sessionCols.includes('resolved_system_prompt')) {
    db.exec('ALTER TABLE sessions ADD COLUMN resolved_system_prompt TEXT')
  }
  // 轻量列补齐：老库 sessions 无 plan 列时补列（可空列，保留既有会话）。
  if (!sessionCols.includes('plan')) {
    db.exec('ALTER TABLE sessions ADD COLUMN plan TEXT')
  }
  // 轻量列补齐：老库 sessions 无 workdir 列时补列（默认空串，由迁移逻辑回填，见 database/index.ts）。
  if (!sessionCols.includes('workdir')) {
    db.exec("ALTER TABLE sessions ADD COLUMN workdir TEXT NOT NULL DEFAULT ''")
  }
  // 轻量列补齐：老库 workspaces 无 theme_color 列时补列（可空列，null = 跟随全局默认主题色）。
  const workspaceCols = (
    db.prepare('PRAGMA table_info(workspaces)').all() as unknown as { name: string }[]
  ).map((c) => c.name)
  if (!workspaceCols.includes('theme_color')) {
    db.exec('ALTER TABLE workspaces ADD COLUMN theme_color TEXT')
  }
  // 轻量列补齐：老库 mcp_servers 无 builtin 列时补列（0 = 用户添加，1 = 随包内置，见建表处注释）。
  const mcpCols = (
    db.prepare('PRAGMA table_info(mcp_servers)').all() as unknown as { name: string }[]
  ).map((c) => c.name)
  if (!mcpCols.includes('builtin')) {
    db.exec('ALTER TABLE mcp_servers ADD COLUMN builtin INTEGER NOT NULL DEFAULT 0')
  }

  // 老库 usage_logs 重建：补 cache_read/cache_write 缓存观测列，同时修正 kind CHECK
  //（旧 CHECK 漏了 'review'，AI 审核用量一直被拒插入；SQLite 不支持 ALTER CHECK，只能整表重建）。
  // 仅缺列时才触发（新库建表已含两列 + 新 CHECK，幂等跳过）；数据全量拷贝，索引随表重建。
  //
  // 两条防御性要求（少了就是「应用起不来」或「用量静默丢失」）：
  // 1) 整段进事务：SQLite 的 DDL 可事务，中途失败（磁盘满 / 进程被杀）整体回滚，
  //    不会留下「旧表已 DROP、新表没改名」的半成品。
  // 2) 先 DROP IF EXISTS 重建表：上一次若崩在 CREATE 与 RENAME 之间，残留的
  //    usage_logs_rebuild 会让 CREATE 直接抛 "already exists"，而 initSchema 在
  //    database/index.ts 顶层调用、没有 try/catch —— 主进程启动即失败，窗口都出不来。
  const usageCols = tableCols('usage_logs')
  if (!usageCols.includes('cache_read')) {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(`
        DROP TABLE IF EXISTS usage_logs_rebuild;
        CREATE TABLE usage_logs_rebuild (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          session_id TEXT NOT NULL,
          kind TEXT NOT NULL CHECK(kind IN ('chat','title','compress','welcome','review')),
          provider TEXT,
          model TEXT,
          prompt_tokens INTEGER NOT NULL DEFAULT 0,
          completion_tokens INTEGER NOT NULL DEFAULT 0,
          cache_read INTEGER NOT NULL DEFAULT 0,
          cache_write INTEGER NOT NULL DEFAULT 0,
          cost REAL NOT NULL DEFAULT 0,
          timestamp INTEGER NOT NULL,
          FOREIGN KEY (session_id) REFERENCES sessions(id)
        ) STRICT;
        INSERT INTO usage_logs_rebuild
          (id, session_id, kind, provider, model, prompt_tokens, completion_tokens, cost, timestamp)
        SELECT id, session_id, kind, provider, model, prompt_tokens, completion_tokens, cost, timestamp
        FROM usage_logs;
        DROP TABLE usage_logs;
        ALTER TABLE usage_logs_rebuild RENAME TO usage_logs;
      `)
      // DROP TABLE 会连带删掉原索引，重建后补齐（与建表段的 CREATE INDEX 语句一致）。
      db.exec('CREATE INDEX IF NOT EXISTS idx_usage_logs_timestamp ON usage_logs(timestamp)')
      db.exec('CREATE INDEX IF NOT EXISTS idx_usage_logs_session ON usage_logs(session_id)')
      db.exec('COMMIT')
    } catch (err) {
      db.exec('ROLLBACK')
      throw err
    }
  }
}
