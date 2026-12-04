<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  NModal,
  NInput,
  NButton,
  NCheckbox,
  NCheckboxGroup,
  NScrollbar,
  NTag,
  NAlert,
  NSpin,
  NSpace,
  useMessage
} from 'naive-ui'
import { useModelConfigsStore } from '@renderer/store/useModelConfigsStore'
import type { ModelProviderSummary, PresetModelInfo, ProviderModelInput } from '@main/agent/types'

/**
 * 批量往服务商里加模型：
 * 先用服务商已存的 Key 拉取 /models → 搜索 + 多选 → 一键加入；
 * 列表里没有的模型 ID 可手填（部分兼容端点不提供 /models）。
 * 上下文 / 输出按默认值补齐，加入后可在模型行的「编辑」里单独调整。
 */
const props = defineProps<{ show: boolean; provider: ModelProviderSummary | null }>()
const emit = defineEmits<{ 'update:show': [value: boolean] }>()

const store = useModelConfigsStore()
const message = useMessage()

const loading = ref(false)
const saving = ref(false)
const error = ref<string | null>(null)
const models = ref<PresetModelInfo[]>([])
const selected = ref<string[]>([])
const query = ref('')
const manualId = ref('')

const DEFAULT_CONTEXT_WINDOW = 131072
const DEFAULT_MAX_TOKENS = 8192
const REASONING_MAX_TOKENS = 32768

/** 已在该服务商下的模型 id（列表里置灰，避免重复添加）。 */
const existingIds = computed(() => {
  if (!props.provider) return new Set<string>()
  return new Set(store.configsOfProvider(props.provider.id).map((c) => c.modelId))
})

const visibleModels = computed(() => {
  const q = query.value.trim().toLowerCase()
  const list = models.value.filter((m) => !existingIds.value.has(m.id))
  if (!q) return list
  return list.filter((m) => m.id.toLowerCase().includes(q) || m.name.toLowerCase().includes(q))
})

const selectableIds = computed(() => visibleModels.value.map((m) => m.id))

const allSelected = computed(
  () => selectableIds.value.length > 0 && selected.value.length === selectableIds.value.length
)

function toggleAll(): void {
  selected.value = allSelected.value ? [] : [...selectableIds.value]
}

/** 点整行切换选中（点复选框本身由 NCheckboxGroup 处理，已 stop 防止双触发）。 */
function toggle(id: string): void {
  selected.value = selected.value.includes(id)
    ? selected.value.filter((x) => x !== id)
    : [...selected.value, id]
}

async function load(): Promise<void> {
  const provider = props.provider
  if (!provider) return
  loading.value = true
  error.value = null
  models.value = []
  selected.value = []
  query.value = ''
  manualId.value = ''
  try {
    models.value = await store.fetchProviderModels(provider.id)
    if (models.value.length === 0) error.value = '服务商没有返回任何模型，可在下方手动填写模型 ID。'
  } catch (err) {
    error.value = err instanceof Error ? err.message : String(err)
  } finally {
    loading.value = false
  }
}

watch(
  () => [props.show, props.provider?.id] as const,
  ([show]) => {
    if (show) void load()
  }
)

/** 选中项 + 手填 ID → 服务商模型输入（连接配置由服务商提供）。 */
function buildInputs(): ProviderModelInput[] {
  const byId = new Map(models.value.map((m) => [m.id, m]))
  const out: ProviderModelInput[] = []
  const seen = new Set<string>()
  for (const id of selected.value) {
    const m = byId.get(id)
    if (!m || existingIds.value.has(id) || seen.has(id)) continue
    seen.add(id)
    out.push({
      modelId: m.id,
      displayName: m.name || m.id,
      contextWindow: m.contextWindow > 0 ? m.contextWindow : DEFAULT_CONTEXT_WINDOW,
      maxTokens: m.reasoning ? REASONING_MAX_TOKENS : DEFAULT_MAX_TOKENS,
      multimodal: m.multimodal,
      reasoning: m.reasoning,
      pricing: null
    })
  }
  const manual = manualId.value.trim()
  if (manual && !seen.has(manual) && !existingIds.value.has(manual)) {
    out.push({
      modelId: manual,
      displayName: manual,
      contextWindow: DEFAULT_CONTEXT_WINDOW,
      maxTokens: DEFAULT_MAX_TOKENS,
      multimodal: false,
      reasoning: false,
      pricing: null
    })
  }
  return out
}

const canSave = computed(() => !saving.value && buildInputs().length > 0)

async function onSave(): Promise<void> {
  if (!props.provider || !canSave.value) return
  saving.value = true
  try {
    const created = await store.addModels(props.provider.id, buildInputs())
    const skipped = buildInputs().length - created.length
    message.success(
      skipped > 0
        ? `已加入 ${created.length} 个模型（${skipped} 个已存在，跳过）`
        : `已加入 ${created.length} 个模型`
    )
    emit('update:show', false)
  } catch (err) {
    message.error(err instanceof Error ? err.message : String(err))
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="provider ? `添加模型 · ${provider.name}` : '添加模型'"
    :style="{ width: '600px', maxWidth: 'calc(100vw - 48px)' }"
    :mask-closable="false"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <NAlert v-if="error" type="warning" :bordered="false" class="add-models__alert">
      {{ error }}
    </NAlert>

    <div class="add-models__bar">
      <NInput v-model:value="query" size="small" clearable placeholder="搜索模型 ID 或名称" />
      <NButton size="small" tertiary :disabled="selectableIds.length === 0" @click="toggleAll">
        {{ allSelected ? '取消全选' : '全选' }}
      </NButton>
    </div>

    <div class="add-models__list">
      <div v-if="loading" class="add-models__state">
        <NSpin size="small" />
        <span>正在从服务商拉取模型列表…</span>
      </div>
      <NScrollbar v-else-if="visibleModels.length > 0" class="add-models__scroll">
        <NCheckboxGroup v-model:value="selected">
          <div
            v-for="m in visibleModels"
            :key="m.id"
            class="add-models__item"
            @click="toggle(m.id)"
          >
            <NCheckbox :value="m.id" @click.stop />
            <span class="add-models__name">{{ m.name || m.id }}</span>
            <span class="add-models__id">{{ m.id }}</span>
            <NTag v-if="m.multimodal" size="tiny" round type="info">多模态</NTag>
            <NTag v-if="m.reasoning" size="tiny" round type="info">推理</NTag>
          </div>
        </NCheckboxGroup>
      </NScrollbar>
      <div v-else-if="!error" class="add-models__state">
        没有可添加的模型（列表中的模型都已加入）。
      </div>
    </div>

    <div class="add-models__manual">
      <label class="add-models__label">列表里没有？手动填模型 ID</label>
      <NInput
        v-model:value="manualId"
        size="small"
        placeholder="如 gpt-4o-mini / claude-sonnet-4-5"
        autocomplete="off"
        spellcheck="false"
      />
    </div>

    <template #footer>
      <NSpace justify="space-between" align="center">
        <span class="add-models__count">已选 {{ buildInputs().length }} 个</span>
        <NSpace>
          <NButton @click="emit('update:show', false)">取消</NButton>
          <NButton type="primary" :disabled="!canSave" :loading="saving" @click="onSave">
            加入
          </NButton>
        </NSpace>
      </NSpace>
    </template>
  </NModal>
</template>

<style scoped>
.add-models__alert {
  margin-bottom: 10px;
}
.add-models__bar {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}
.add-models__bar > :first-child {
  flex: 1;
}
.add-models__list {
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-soft);
  min-height: 180px;
  max-height: 320px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.add-models__scroll {
  max-height: 320px;
}
.add-models__state {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  font-size: 13px;
  color: var(--text-3);
  padding: 24px;
}
.add-models__item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 7px 12px;
  cursor: pointer;
  border-bottom: 1px solid var(--border-soft);
}
.add-models__item:last-child {
  border-bottom: none;
}
.add-models__item:hover {
  background: var(--hover-bg);
}
.add-models__name {
  font-size: 13px;
  color: var(--text-1);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.add-models__id {
  font-size: 11px;
  font-family: var(--font-mono, monospace);
  color: var(--text-3);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1;
}
.add-models__manual {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 12px;
}
.add-models__label {
  font-size: 12px;
  color: var(--text-2);
}
.add-models__count {
  font-size: 12px;
  color: var(--text-3);
}
</style>
