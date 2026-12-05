<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { NCard, NTag, NButton, NIcon, NPopconfirm, NSpace, NAlert, useMessage } from 'naive-ui'
import { ChevronBackOutline, AddOutline } from '@vicons/ionicons5'
import ProviderDialog from '../components/ProviderDialog.vue'
import AddModelsDialog from '../components/AddModelsDialog.vue'
import ModelParamsDialog from '../components/ModelParamsDialog.vue'
import SystemPromptEditor from '../components/SystemPromptEditor.vue'
import UsagePanel from '../components/UsagePanel.vue'
import { useModelConfigsStore } from '@renderer/store/useModelConfigsStore'
import { useSettingsStore } from '@renderer/store/useSettingsStore'
import { formatContextWindow } from '@renderer/utils/format'
import type { ModelConfigSummary, ModelProviderSummary } from '@main/agent/types'

/**
 * 模型设置：服务商（Key / 地址 / 协议）→ 模型（参数）两层。
 *
 * 第一层列服务商卡片（模型数 / Key 状态），点进去是服务商详情；
 * 第二层维护连接配置、测试连通性、批量添加模型、逐个调模型参数。
 * 未归属服务商的旧模型单独成组，保证改造前添加的配置仍然可见可删。
 */
const modelConfigs = useModelConfigsStore()
const settings = useSettingsStore()
const message = useMessage()

/** 未归属服务商的模型（历史数据兜底）虚拟分组 id。 */
const ORPHAN_GROUP = '__orphan__'

/** 当前进入的服务商 id；null = 服务商列表层。 */
const selectedId = ref<string | null>(null)

const activeProvider = computed<ModelProviderSummary | null>(
  () => modelConfigs.providers.find((p) => p.id === selectedId.value) ?? null
)
const isOrphanGroup = computed(() => selectedId.value === ORPHAN_GROUP)
const orphanConfigs = computed(() => modelConfigs.configs.filter((c) => !c.providerId))

/** 详情页展示的模型集合。 */
const activeModels = computed<ModelConfigSummary[]>(() => {
  if (isOrphanGroup.value) return orphanConfigs.value
  if (!selectedId.value) return []
  return modelConfigs.configsOfProvider(selectedId.value)
})

const detailTitle = computed(() =>
  isOrphanGroup.value ? '未归属服务商的模型' : (activeProvider.value?.name ?? '')
)

function enter(id: string): void {
  selectedId.value = id
}

function back(): void {
  selectedId.value = null
}

/** 删除服务商后若正停在其详情页则退回列表。 */
async function onRemoveProvider(p: ModelProviderSummary): Promise<void> {
  try {
    await modelConfigs.removeProvider(p.id)
    message.success(`已删除服务商：${p.name}（含 ${p.modelCount} 个模型）`)
    if (selectedId.value === p.id) selectedId.value = null
  } catch (err) {
    message.error(err instanceof Error ? err.message : String(err))
  }
}

async function onRemoveModel(c: ModelConfigSummary): Promise<void> {
  try {
    await modelConfigs.remove(c.id)
    message.success(`已删除模型：${c.displayName}`)
  } catch (err) {
    message.error(err instanceof Error ? err.message : String(err))
  }
}

/** 连接配置摘要（详情页只读展示）。 */
function connectionRows(p: ModelProviderSummary): { label: string; value: string }[] {
  const presetName =
    p.source === 'preset'
      ? (modelConfigs.presetProviders.find((x) => x.id === p.presetProvider)?.name ??
        p.presetProvider ??
        '预置')
      : '自定义端点'
  return [
    { label: '来源', value: presetName },
    { label: 'API 地址', value: p.baseUrl ?? '使用服务商官方地址' },
    {
      label: '接口格式',
      value: p.apiFormat === 'anthropic-messages' ? 'Anthropic Messages' : 'OpenAI Chat Completions'
    },
    { label: 'API 密钥', value: p.hasApiKey ? '已加密保存在本机' : '未配置' }
  ]
}

/** 预置服务商目录（把 presetProvider id 显示成人名，如 xiaomi → 小米）。 */
onMounted(() => {
  if (modelConfigs.presetProviders.length === 0) void modelConfigs.loadPresetProviders()
})

/* ==================== 服务商对话框 ==================== */

const providerDialogShow = ref(false)
const editingProvider = ref<ModelProviderSummary | null>(null)

function onCreateProvider(): void {
  editingProvider.value = null
  providerDialogShow.value = true
}

function onEditProvider(p: ModelProviderSummary): void {
  editingProvider.value = p
  providerDialogShow.value = true
}

/** 新建服务商成功后直接进详情页并弹出「添加模型」——新服务商还没有模型，下一步就是选模型。 */
async function onProviderSaved(p: ModelProviderSummary, created: boolean): Promise<void> {
  selectedId.value = p.id
  if (created) addModelsDialogProviderId.value = p.id
}

/* ==================== 添加模型对话框 ==================== */

const addModelsDialogProviderId = ref<string | null>(null)
const addModelsShow = computed({
  get: () => addModelsDialogProviderId.value !== null,
  set: (v: boolean) => {
    if (!v) addModelsDialogProviderId.value = null
  }
})
/** 对话框需要 provider summary 对象；按 id 从 store 取（新增后 count 会刷新）。 */
const addModelsProvider = computed<ModelProviderSummary | null>(
  () => modelConfigs.providers.find((p) => p.id === addModelsDialogProviderId.value) ?? null
)

function onAddModels(): void {
  if (!selectedId.value) return
  addModelsDialogProviderId.value = selectedId.value
}

/* ==================== 模型参数对话框 ==================== */

const paramsShow = ref(false)
const editingModel = ref<ModelConfigSummary | null>(null)

/** 编辑中的模型所属服务商名称（未归属时明确提示）。 */
const editingModelProviderName = computed<string | undefined>(() => {
  const c = editingModel.value
  if (!c) return undefined
  return c.providerId ? modelConfigs.providerName(c.providerId) : '未归属服务商'
})

function onEditModel(c: ModelConfigSummary): void {
  editingModel.value = c
  paramsShow.value = true
}

/* ==================== 连通性测试 ==================== */

const testing = ref(false)
const testSummary = ref<{
  ok: boolean
  results: { modelId: string; ok: boolean; error?: string }[]
} | null>(null)

async function onTestProvider(): Promise<void> {
  const p = activeProvider.value
  if (!p) return
  testing.value = true
  testSummary.value = null
  try {
    testSummary.value = await modelConfigs.testProvider(p.id)
  } catch (err) {
    message.error(err instanceof Error ? err.message : String(err))
  } finally {
    testing.value = false
  }
}

/* ==================== 默认系统提示 ==================== */

const promptSaving = ref(false)
const applyingPrompt = ref(false)

async function onPromptSave(value: string): Promise<void> {
  promptSaving.value = true
  try {
    await settings.saveDefaultSystemPrompt(value)
    message.success('已保存为默认，仅对新建会话生效')
  } finally {
    promptSaving.value = false
  }
}

/** 显式把当前默认提示应用到全部现有会话（会重建既有会话提示词前缀，缓存随之失效一次）。 */
async function onApplyPromptToAll(): Promise<void> {
  applyingPrompt.value = true
  try {
    await settings.applyDefaultSystemPromptToAll()
    message.success('已应用到全部会话，下一轮生效')
  } finally {
    applyingPrompt.value = false
  }
}
</script>

<template>
  <div>
    <!-- ==================== 第一层：服务商列表 ==================== -->
    <template v-if="!selectedId">
      <NCard size="small" class="settings-card">
        <template #header>
          <span>模型服务商</span>
        </template>
        <template #header-extra>
          <NTag :type="modelConfigs.hasModel ? 'success' : 'warning'" size="small" round>
            {{
              modelConfigs.providers.length > 0
                ? `${modelConfigs.providers.length} 个服务商 · ${modelConfigs.configs.length} 个模型`
                : '未配置'
            }}
          </NTag>
        </template>
        <p class="settings-card__desc">
          一个服务商配置一次密钥与地址，其下可添加多个模型，模型只维护自身参数（上下文窗口、输出上限等）。
          密钥经系统安全存储加密后保存在本机，不会离开这台设备。
        </p>

        <div v-if="modelConfigs.providers.length === 0" class="provider-empty">
          <p class="provider-empty__text">
            还没有服务商。先添加一个（如 DeepSeek、OpenAI 兼容端点、本地 Ollama），再从中挑选模型。
          </p>
        </div>

        <div v-else class="provider-grid">
          <div
            v-for="p in modelConfigs.providers"
            :key="p.id"
            class="provider-card"
            role="button"
            tabindex="0"
            @click="enter(p.id)"
            @keydown.enter.prevent="enter(p.id)"
          >
            <div class="provider-card__head">
              <span class="provider-card__name">{{ p.name }}</span>
              <NTag size="tiny" round>{{ p.source === 'preset' ? '预置' : '自定义' }}</NTag>
            </div>
            <div class="provider-card__meta">
              <span>{{ p.modelCount }} 个模型</span>
              <NTag :type="p.hasApiKey ? 'success' : 'warning'" size="tiny" round>
                {{ p.hasApiKey ? '已配置密钥' : '未配置密钥' }}
              </NTag>
            </div>
            <div class="provider-card__foot" @click.stop>
              <NButton size="tiny" tertiary @click="enter(p.id)">管理模型</NButton>
              <NButton size="tiny" quaternary @click="onEditProvider(p)">编辑</NButton>
              <NPopconfirm @positive-click="onRemoveProvider(p)">
                <template #trigger>
                  <NButton size="tiny" quaternary type="error">删除</NButton>
                </template>
                删除「{{ p.name }}」会连同其下 {{ p.modelCount }} 个模型一起删除；
                使用这些模型的会话将无法继续对话。确定吗？
              </NPopconfirm>
            </div>
          </div>
        </div>

        <!-- 历史遗留：没有服务商归属的模型 -->
        <button
          v-if="orphanConfigs.length > 0"
          type="button"
          class="orphan-row"
          @click="enter(ORPHAN_GROUP)"
        >
          <span class="orphan-row__text">
            未归属服务商的旧模型
            {{ orphanConfigs.length }} 个（可查看或删除，连接配置随模型自身保存）
          </span>
          <NTag size="tiny" round type="warning">历史数据</NTag>
        </button>

        <div class="provider-add">
          <NButton type="primary" @click="onCreateProvider">
            <template #icon>
              <NIcon><AddOutline /></NIcon>
            </template>
            添加服务商
          </NButton>
        </div>
      </NCard>

      <NCard size="small" class="settings-card" data-setting-key="defaultSystemPrompt">
        <template #header>
          <span>默认系统提示</span>
        </template>
        <p class="settings-card__desc">
          定义 Agent 的角色与行为。留空则使用内置默认提示词。保存后仅对新建会话生效
          （不影响进行中的会话与缓存）；要让全部现有会话也改用，请点下方「应用到全部会话」。
        </p>
        <SystemPromptEditor
          :model-value="settings.defaultSystemPrompt"
          :saving="promptSaving"
          @save="onPromptSave"
        />
        <NPopconfirm @positive-click="onApplyPromptToAll">
          <template #trigger>
            <NButton size="small" tertiary :loading="applyingPrompt" style="margin-top: 10px">
              应用到全部会话…
            </NButton>
          </template>
          将清空全部会话的提示词快照并使其下一轮以新默认重建（当前对话不中断），确定吗？
        </NPopconfirm>
      </NCard>
    </template>

    <!-- ==================== 第二层：服务商详情 ==================== -->
    <template v-else>
      <div class="detail-head">
        <NButton text class="detail-head__back" @click="back">
          <template #icon>
            <NIcon><ChevronBackOutline /></NIcon>
          </template>
          服务商
        </NButton>
        <span class="detail-head__title">{{ detailTitle }}</span>
        <NTag v-if="activeProvider" size="small" round>
          {{ activeProvider.source === 'preset' ? '预置' : '自定义' }}
        </NTag>
      </div>

      <NCard v-if="activeProvider" size="small" class="settings-card">
        <template #header>
          <span>连接配置</span>
        </template>
        <template #header-extra>
          <NSpace :size="8">
            <NButton
              size="small"
              tertiary
              :loading="testing"
              :disabled="activeModels.length === 0"
              @click="onTestProvider"
            >
              测试连接
            </NButton>
            <NButton size="small" tertiary @click="onEditProvider(activeProvider)">修改</NButton>
          </NSpace>
        </template>
        <div class="conn-table">
          <div
            v-for="row in connectionRows(activeProvider)"
            :key="row.label"
            class="conn-table__row"
          >
            <span class="conn-table__label">{{ row.label }}</span>
            <span class="conn-table__value">{{ row.value }}</span>
          </div>
        </div>

        <NAlert
          v-if="testSummary"
          :type="testSummary.ok ? 'success' : 'error'"
          :bordered="false"
          class="detail__alert"
        >
          <template v-if="testSummary.results.length === 0"
            >该服务商下还没有模型，先添加模型再测试。</template
          >
          <template v-else-if="testSummary.ok"
            >全部 {{ testSummary.results.length }} 个模型连接正常。</template
          >
          <template v-else>
            以下模型连接失败：
            {{
              testSummary.results
                .filter((r) => !r.ok)
                .map((r) => r.modelId)
                .join('、')
            }}
          </template>
        </NAlert>
      </NCard>

      <NAlert v-if="isOrphanGroup" type="info" :bordered="false" class="settings-card">
        这些模型是在「服务商」分层的改造前添加的，连接配置仍跟着模型自己保存，可以正常使用；
        建议删除后通过服务商重新添加，换密钥时只改一处。
      </NAlert>

      <NCard size="small" class="settings-card">
        <template #header>
          <span>模型</span>
        </template>
        <template #header-extra>
          <NTag size="small" round type="success">{{ activeModels.length }} 个</NTag>
        </template>

        <div v-if="activeModels.length === 0" class="model-empty">
          <p class="model-empty__text">
            这个服务商下还没有模型，点下方「添加模型」从服务商列表里挑选。
          </p>
        </div>

        <div v-else class="model-list">
          <div v-for="c in activeModels" :key="c.id" class="model-row">
            <div class="model-row__main">
              <div class="model-row__title">
                <span class="model-row__name">{{ c.displayName }}</span>
                <NTag v-if="c.multimodal" size="tiny" round type="info">多模态</NTag>
                <NTag v-if="c.reasoning" size="tiny" round type="info">推理</NTag>
              </div>
              <div class="model-row__meta">
                <span class="model-row__id">{{ c.modelId }}</span>
                <span>· {{ formatContextWindow(c.contextWindow) }} 上下文</span>
                <span>· {{ formatContextWindow(c.maxTokens) }} 输出</span>
              </div>
            </div>
            <NSpace :size="4" align="center" class="model-row__actions">
              <NButton size="tiny" tertiary @click="onEditModel(c)">编辑</NButton>
              <NPopconfirm @positive-click="onRemoveModel(c)">
                <template #trigger>
                  <NButton size="tiny" quaternary type="error">删除</NButton>
                </template>
                删除「{{ c.displayName }}」后，使用它的会话需要重新选择模型。确定吗？
              </NPopconfirm>
            </NSpace>
          </div>
        </div>

        <div v-if="activeProvider" class="provider-add">
          <NButton type="primary" @click="onAddModels">添加模型</NButton>
        </div>
      </NCard>
    </template>

    <!-- 服务商新建 / 编辑 -->
    <ProviderDialog
      v-model:show="providerDialogShow"
      :editing="editingProvider"
      @saved="onProviderSaved"
    />
    <!-- 用量统计：按模型的调用与花费，与模型配置同页（原为独立 tab，颗粒度太小） -->
    <NCard size="small" class="settings-card">
      <template #header>
        <span>用量统计</span>
      </template>
      <UsagePanel :active="true" />
    </NCard>

    <!-- 批量添加模型 -->
    <AddModelsDialog v-model:show="addModelsShow" :provider="addModelsProvider" />
    <!-- 单模型参数 -->
    <ModelParamsDialog
      v-model:show="paramsShow"
      :editing="editingModel"
      :provider-name="editingModelProviderName"
    />
  </div>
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

/* 服务商卡片栅格 */
.provider-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
  gap: 10px;
}
.provider-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 12px;
  text-align: left;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-soft);
  cursor: pointer;
  transition:
    border-color 0.15s ease,
    background 0.15s ease;
  font: inherit;
  color: inherit;
}
.provider-card:hover {
  border-color: var(--accent, #3b82f6);
  background: var(--hover-bg);
}
.provider-card__head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.provider-card__name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.provider-card__meta {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-3);
}
.provider-card__foot {
  display: flex;
  align-items: center;
  gap: 2px;
  margin-top: 2px;
  cursor: default;
}

.provider-empty {
  padding: 22px 12px;
  text-align: center;
  border: 1px dashed var(--border);
  border-radius: var(--radius);
  background: var(--bg-soft);
}
.provider-empty__text {
  margin: 0;
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-3);
}

.orphan-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  width: 100%;
  margin-top: 10px;
  padding: 9px 12px;
  text-align: left;
  font: inherit;
  font-size: 12px;
  color: var(--text-3);
  border: 1px dashed var(--border);
  border-radius: var(--radius);
  background: transparent;
  cursor: pointer;
}
.orphan-row:hover {
  background: var(--hover-bg);
}
.orphan-row__text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.provider-add {
  margin-top: 12px;
}

/* 详情头 */
.detail-head {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 12px;
}
.detail-head__back {
  font-size: 12px;
  color: var(--text-3);
}
.detail-head__title {
  font-size: 14px;
  font-weight: 600;
  color: var(--text-1);
}

/* 连接配置表 */
.conn-table {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.conn-table__row {
  display: flex;
  align-items: baseline;
  gap: 10px;
  font-size: 12px;
}
.conn-table__label {
  flex: 0 0 84px;
  color: var(--text-3);
}
.conn-table__value {
  flex: 1;
  min-width: 0;
  color: var(--text-2);
  word-break: break-all;
  font-family: var(--font-mono, monospace);
}
.detail__alert {
  margin-top: 10px;
}

/* 模型行 */
.model-empty {
  padding: 20px 12px;
  text-align: center;
  border: 1px dashed var(--border);
  border-radius: var(--radius);
  background: var(--bg-soft);
}
.model-empty__text {
  margin: 0;
  font-size: 13px;
  color: var(--text-3);
}
.model-list {
  display: flex;
  flex-direction: column;
}
.model-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 2px;
  border-bottom: 1px solid var(--border-soft);
}
.model-row:last-child {
  border-bottom: none;
}
.model-row__main {
  min-width: 0;
}
.model-row__title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.model-row__name {
  font-size: 13px;
  color: var(--text-1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.model-row__meta {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: 11px;
  color: var(--text-3);
  flex-wrap: wrap;
}
.model-row__id {
  font-family: var(--font-mono, monospace);
}
.model-row__actions {
  flex: 0 0 auto;
}
</style>
