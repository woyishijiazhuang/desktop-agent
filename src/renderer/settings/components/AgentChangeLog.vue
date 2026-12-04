<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { NCard, NTag, NButton, NPopconfirm, NEmpty, useMessage } from 'naive-ui'
import { mainClient } from '@renderer/utils/main-client'
import { settingLabel } from '@shared/setting-labels'
import type { SettingRevision } from '@main/database'

/**
 * 「AI 修改记录」：Agent 通过 app_settings 工具改过的设置，逐条可撤回。
 *
 * 数据来自 setting_revisions（main 侧保留最近 100 条）。这里只展示 source=agent 的记录：
 * 用户在设置页自己改的值不需要回家后悔药，混在一起反而看不清 AI 动了什么。
 * 撤回走 main 的统一写入路径（主题等特殊键同样真正生效），撤回后该条标记为已撤回。
 */
const message = useMessage()
const revisions = ref<SettingRevision[]>([])
const loading = ref(false)
const revertingId = ref<string | null>(null)

const agentRevisions = computed(() => revisions.value.filter((r) => r.source === 'agent'))

async function load(): Promise<void> {
  loading.value = true
  try {
    revisions.value = await mainClient.db.listSettingRevisions(100)
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  void load()
})

async function onRevert(r: SettingRevision): Promise<void> {
  revertingId.value = r.id
  try {
    await mainClient.db.revertSettingRevision(r.id)
    message.success(`已撤回：${settingLabel(r.key)}`)
    await load()
  } catch (err) {
    message.error(err instanceof Error ? err.message : String(err))
  } finally {
    revertingId.value = null
  }
}

/** 值的紧凑展示（与聊天里工具卡片的说法一致）。 */
function preview(value: unknown): string {
  if (value === undefined) return '未设置'
  if (typeof value === 'string') {
    const one = value.replace(/\s+/g, ' ').trim()
    return one.length > 40 ? `${one.slice(0, 40)}…` : one || '（空）'
  }
  if (typeof value === 'boolean') return value ? '开' : '关'
  if (typeof value === 'number') return String(value)
  if (Array.isArray(value)) {
    if (value.length === 0) return '（空）'
    const shown = value
      .slice(0, 3)
      .map((v) => preview(v))
      .join('、')
    return value.length > 3 ? `${shown} 等 ${value.length} 项` : shown
  }
  try {
    const json = JSON.stringify(value)
    return json.length > 40 ? `${json.slice(0, 40)}…` : json
  } catch {
    return String(value)
  }
}

/** 时间：今天只显示时分，其余显示月-日。 */
function when(ts: number): string {
  const d = new Date(ts)
  const now = new Date()
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate()
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  return sameDay ? hm : `${d.getMonth() + 1}-${d.getDate()} ${hm}`
}
</script>

<template>
  <NCard size="small" class="settings-card">
    <template #header>
      <span>AI 修改记录</span>
    </template>
    <template #header-extra>
      <NTag v-if="agentRevisions.length > 0" size="small" round
        >{{ agentRevisions.length }} 条</NTag
      >
    </template>
    <p class="settings-card__desc">
      助手通过对话帮你调整过的设置（主题、思考级别、工具开关等）都记在这里，
      点「撤回」即可恢复到改动前的值。你自己在设置页改的内容不会出现在这里。
    </p>

    <div v-if="loading" class="changes__empty">正在读取…</div>
    <NEmpty
      v-else-if="agentRevisions.length === 0"
      size="small"
      description="还没有 AI 修改过设置"
    />
    <div v-else class="changes">
      <div v-for="r in agentRevisions" :key="r.id" class="changes__row">
        <div class="changes__main">
          <div class="changes__title">
            <span class="changes__label">{{ settingLabel(r.key) }}</span>
            <NTag v-if="r.revertedAt !== null" size="tiny" round type="default">已撤回</NTag>
            <span class="changes__time">{{ when(r.createdAt) }}</span>
          </div>
          <div class="changes__diff">
            <span class="changes__old">{{ preview(r.oldValue) }}</span>
            <span class="changes__arrow">→</span>
            <span class="changes__new">{{ preview(r.newValue) }}</span>
          </div>
        </div>
        <NPopconfirm @positive-click="onRevert(r)">
          <template #trigger>
            <NButton
              size="tiny"
              tertiary
              :loading="revertingId === r.id"
              :disabled="r.revertedAt !== null"
            >
              撤回
            </NButton>
          </template>
          将「{{ settingLabel(r.key) }}」恢复为改动前的值，确定吗？
        </NPopconfirm>
      </div>
    </div>
  </NCard>
</template>

<style scoped>
.settings-card {
  margin-bottom: 16px;
}
.settings-card__desc {
  margin: 0 0 12px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-3);
}
.changes {
  display: flex;
  flex-direction: column;
}
.changes__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 2px;
  border-bottom: 1px solid var(--border-soft);
}
.changes__row:last-child {
  border-bottom: none;
}
.changes__main {
  min-width: 0;
}
.changes__title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.changes__label {
  font-size: 13px;
  color: var(--text-1);
}
.changes__time {
  font-size: 11px;
  color: var(--text-3);
}
.changes__diff {
  display: flex;
  align-items: baseline;
  gap: 6px;
  font-size: 11px;
  color: var(--text-3);
  flex-wrap: wrap;
}
.changes__old {
  text-decoration: line-through;
  opacity: 0.75;
}
.changes__new {
  color: var(--text-2);
}
.changes__arrow {
  color: var(--text-3);
}
.changes__empty {
  font-size: 13px;
  color: var(--text-3);
  padding: 8px 0;
}
</style>
