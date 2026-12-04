<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { NCard, NTag, NButton, NSpace, useMessage } from 'naive-ui'
import { useSettingsStore } from '@renderer/store/useSettingsStore'
import { mainClient } from '@renderer/utils/main-client'
import {
  RUNTIME_KINDS,
  RUNTIME_LABELS,
  RUNTIME_DOWNLOAD_URLS,
  runtimeInstallHint,
  type RuntimeKind
} from '@shared/runtime-env'

const settings = useSettingsStore()
const message = useMessage()
const checking = ref(false)

const runtimes = computed(() =>
  settings.runtimeEnv ? RUNTIME_KINDS.map((kind) => settings.runtimeEnv!.runtimes[kind]) : []
)

/** 缺依赖的技能（含已停用的，停用只是不参与对话，不影响「装了但跑不起来」的事实）。 */
const blockedSkills = computed(() =>
  (settings.runtimeEnv?.skills ?? []).filter((s) => s.missing.length > 0)
)

const allOk = computed(() => runtimes.value.length > 0 && runtimes.value.every((r) => r.found))

function versionText(kind: RuntimeKind): string {
  const info = settings.runtimeEnv?.runtimes[kind]
  if (!info) return '检测中…'
  return info.found && info.version ? `v${info.version}` : (info.error ?? '未检测到')
}

async function onRecheck(): Promise<void> {
  checking.value = true
  try {
    await settings.loadRuntimeEnv(true)
    const node = settings.runtimeEnv?.runtimes.node.found
    const py = settings.runtimeEnv?.runtimes.python.found
    message.success(`已重新检测：Node ${node ? '可用' : '缺失'} · Python ${py ? '可用' : '缺失'}`)
  } finally {
    checking.value = false
  }
}

async function onDownload(kind: RuntimeKind): Promise<void> {
  await mainClient.app.openExternal(RUNTIME_DOWNLOAD_URLS[kind])
}

onMounted(() => {
  if (!settings.runtimeEnv) void settings.loadRuntimeEnv()
})
</script>

<template>
  <NCard size="small" class="settings-card">
    <template #header>
      <span>运行环境</span>
    </template>
    <template #header-extra>
      <NSpace :size="8" align="center">
        <NTag v-if="settings.runtimeEnv" :type="allOk ? 'success' : 'warning'" size="small" round>
          {{ allOk ? '齐备' : '有缺失' }}
        </NTag>
        <NButton size="small" :loading="checking" @click="onRecheck">重新检测</NButton>
      </NSpace>
    </template>

    <p class="settings-card__desc">
      文档产物（Word / Excel / PPT /
      图表）由技能广场的技能脚本生成，不做原生实现：这类脚本需要本机已安装 Node.js 或
      Python。检测到缺失时技能仍可安装与阅读说明，但执行脚本会失败 ——
      此时先把安装方式告知用户，装完点「重新检测」即可，无需重启应用。
    </p>

    <div class="runtime-list">
      <div v-for="kind in RUNTIME_KINDS" :key="kind" class="runtime-row">
        <div class="runtime-row__main">
          <div class="runtime-row__head">
            <span class="runtime-row__name">{{ RUNTIME_LABELS[kind] }}</span>
            <NTag
              :type="settings.runtimeEnv?.runtimes[kind].found ? 'success' : 'warning'"
              size="tiny"
              round
            >
              {{ settings.runtimeEnv?.runtimes[kind].found ? '可用' : '缺失' }}
            </NTag>
            <span class="runtime-row__version">{{ versionText(kind) }}</span>
          </div>
          <span v-if="!settings.runtimeEnv?.runtimes[kind].found" class="runtime-row__hint">
            安装：<code>{{ runtimeInstallHint(kind, 'darwin') }}</code
            >（macOS） / <code>{{ runtimeInstallHint(kind, 'win32') }}</code
            >（Windows）
          </span>
        </div>
        <NButton
          v-if="!settings.runtimeEnv?.runtimes[kind].found"
          size="small"
          tertiary
          @click="onDownload(kind)"
        >
          下载页
        </NButton>
      </div>
    </div>

    <p v-if="blockedSkills.length > 0" class="runtime-blocked">
      以下 {{ blockedSkills.length }} 个技能因缺少运行时暂时无法执行脚本：{{
        blockedSkills
          .map((s) => `${s.name}（缺 ${s.missing.map((k) => RUNTIME_LABELS[k]).join('、')}）`)
          .join('、')
      }}
    </p>
  </NCard>
</template>

<style scoped>
.settings-card__desc {
  margin: 0 0 12px;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-3);
}

.runtime-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.runtime-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-soft);
}
.runtime-row__main {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}
.runtime-row__head {
  display: flex;
  align-items: center;
  gap: 6px;
}
.runtime-row__name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-1);
}
.runtime-row__version {
  font-size: 12px;
  color: var(--text-3);
  font-family: 'SF Mono', 'Fira Code', ui-monospace, monospace;
}
.runtime-row__hint {
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-3);
}
.runtime-row__hint code {
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--bg-1);
  font-size: 11px;
}
.runtime-blocked {
  margin: 12px 0 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--warning, #f0a020);
}
</style>
