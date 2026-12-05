<script setup lang="ts">
import { ipcErrorMessage } from '@renderer/utils/error-message'
import { computed, reactive, ref, watch } from 'vue'
import {
  NModal,
  NRadioGroup,
  NRadioButton,
  NSelect,
  NInput,
  NButton,
  NSpace,
  NAlert,
  useMessage
} from 'naive-ui'
import { useModelConfigsStore } from '@renderer/store/useModelConfigsStore'
import { mainClient } from '@renderer/utils/main-client'
import type {
  ApiFormat,
  CreateModelProviderInput,
  ModelConfigSource,
  ModelProviderSummary,
  UpdateModelProviderInput
} from '@main/agent/types'

/**
 * 新建 / 编辑服务商。
 * 连接配置（Key / 地址 / 协议）在这一层统一维护，模型只保留自身参数；
 * 创建成功后由父组件直接打开「添加模型」。
 */
const props = defineProps<{ show: boolean; editing?: ModelProviderSummary | null }>()
const emit = defineEmits<{
  'update:show': [value: boolean]
  saved: [provider: ModelProviderSummary, created: boolean]
}>()

const store = useModelConfigsStore()
const message = useMessage()

const isEdit = computed(() => !!props.editing)
const saving = ref(false)

interface FormState {
  mode: ModelConfigSource
  presetProvider: string
  name: string
  apiFormat: ApiFormat
  baseUrl: string
  apiKey: string
}

const form = reactive<FormState>({
  mode: 'preset',
  presetProvider: '',
  name: '',
  apiFormat: 'openai-completions',
  baseUrl: '',
  apiKey: ''
})

const providerOptions = computed(() =>
  store.presetProviders.map((p) => ({ label: p.name, value: p.id }))
)
const currentPreset = computed(() =>
  store.presetProviders.find((p) => p.id === form.presetProvider)
)

/** 预置服务商的默认协议：取目录中第一个模型的 api（Anthropic / OpenAI 兼容）。 */
async function syncPresetApiFormat(providerId: string): Promise<void> {
  if (!providerId) return
  const models = await mainClient.modelConfig.listPresetModels(providerId)
  if (models[0]?.api) form.apiFormat = models[0].api
}

function initForm(): void {
  const e = props.editing
  if (e) {
    form.mode = e.source
    form.presetProvider = e.presetProvider ?? ''
    form.name = e.name
    form.apiFormat = e.apiFormat
    form.baseUrl = e.baseUrl ?? ''
    form.apiKey = ''
    return
  }
  form.mode = 'preset'
  form.presetProvider = ''
  form.name = ''
  form.apiFormat = 'openai-completions'
  form.baseUrl = ''
  form.apiKey = ''
}

watch(
  () => props.show,
  async (show) => {
    if (!show) return
    if (store.presetProviders.length === 0) await store.loadPresetProviders()
    initForm()
  }
)

// 选预置服务商：自动带出名称与协议（名称可改；用户改过就不再覆盖）
watch(
  () => form.presetProvider,
  async (id, oldId) => {
    if (isEdit.value || !id) return
    const preset = store.presetProviders.find((p) => p.id === id)
    const oldName = store.presetProviders.find((p) => p.id === oldId)?.name
    if (preset && (!form.name || form.name === oldName)) form.name = preset.name
    await syncPresetApiFormat(id)
  }
)

const canSave = computed(() => {
  if (saving.value) return false
  if (!form.name.trim()) return false
  if (form.mode === 'preset' && !form.presetProvider) return false
  if (form.mode === 'custom' && !form.baseUrl.trim()) return false
  // 新建必须填 Key（本地端点确实不需要时填任意占位符即可，避免运行时取 Key 失败）
  if (!isEdit.value && !form.apiKey.trim()) return false
  return true
})

async function onSave(): Promise<void> {
  if (!canSave.value) return
  saving.value = true
  try {
    if (props.editing) {
      const patch: UpdateModelProviderInput = {
        name: form.name.trim(),
        source: form.mode,
        presetProvider: form.mode === 'preset' ? form.presetProvider : null,
        apiFormat: form.apiFormat,
        baseUrl: form.baseUrl.trim() || null
      }
      if (form.apiKey.trim()) patch.apiKey = form.apiKey.trim()
      const saved = await store.updateProvider(props.editing.id, patch)
      message.success('服务商已更新')
      emit('saved', saved, false)
    } else {
      const input: CreateModelProviderInput = {
        name: form.name.trim(),
        source: form.mode,
        presetProvider: form.mode === 'preset' ? form.presetProvider : null,
        apiFormat: form.apiFormat,
        baseUrl: form.baseUrl.trim() || null
      }
      const saved = await store.createProvider(input, form.apiKey.trim())
      message.success('服务商已创建')
      emit('saved', saved, true)
    }
    emit('update:show', false)
  } catch (err) {
    message.error(ipcErrorMessage(err))
  } finally {
    saving.value = false
  }
}

async function openGetKey(): Promise<void> {
  const url = currentPreset.value?.getKeyUrl
  if (url) await mainClient.app.openExternal(url)
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    :title="isEdit ? '编辑服务商' : '添加服务商'"
    :style="{ width: '520px', maxWidth: 'calc(100vw - 48px)' }"
    :mask-closable="false"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <NAlert v-if="isEdit" type="info" :bordered="false" class="provider__tip">
      修改地址或协议会重建该服务商下全部模型（会话不中断，下一轮生效）；Key 留空表示不变。
    </NAlert>

    <NRadioGroup v-model:value="form.mode" :disabled="isEdit" class="provider__mode">
      <NRadioButton value="preset">预置服务商</NRadioButton>
      <NRadioButton value="custom">自定义端点</NRadioButton>
    </NRadioGroup>

    <div v-if="form.mode === 'preset'" class="provider__field">
      <label class="provider__label">服务商</label>
      <NSelect
        v-model:value="form.presetProvider"
        :options="providerOptions"
        filterable
        :disabled="isEdit"
        placeholder="选择服务商"
      />
    </div>

    <div class="provider__field">
      <label class="provider__label">显示名称</label>
      <NInput
        v-model:value="form.name"
        placeholder="如 DeepSeek / 本地 Ollama"
        autocomplete="off"
        spellcheck="false"
      />
    </div>

    <div class="provider__field">
      <label class="provider__label">API 密钥</label>
      <NInput
        v-model:value="form.apiKey"
        type="password"
        show-password-on="click"
        :placeholder="isEdit ? '已配置（留空不变）' : 'sk-...（本地无鉴权端点填任意占位符）'"
        autocomplete="off"
        spellcheck="false"
      />
      <NButton v-if="currentPreset?.getKeyUrl" text type="primary" size="small" @click="openGetKey">
        前往 {{ currentPreset?.name }} 获取 API Key →
      </NButton>
    </div>

    <div class="provider__field">
      <label class="provider__label">API 地址</label>
      <NInput
        v-model:value="form.baseUrl"
        :placeholder="
          form.mode === 'custom'
            ? '必填，如 https://api.example.com/v1'
            : '留空使用官方地址（可选覆盖）'
        "
        autocomplete="off"
        spellcheck="false"
      />
    </div>

    <div v-if="form.mode === 'custom'" class="provider__field">
      <label class="provider__label">接口格式</label>
      <NSelect
        v-model:value="form.apiFormat"
        :options="[
          { label: 'OpenAI Chat Completions（兼容端点）', value: 'openai-completions' },
          { label: 'Anthropic Messages', value: 'anthropic-messages' }
        ]"
      />
    </div>

    <template #footer>
      <NSpace justify="end">
        <NButton @click="emit('update:show', false)">取消</NButton>
        <NButton type="primary" :disabled="!canSave" :loading="saving" @click="onSave">
          {{ isEdit ? '保存' : '创建并选择模型' }}
        </NButton>
      </NSpace>
    </template>
  </NModal>
</template>

<style scoped>
.provider__tip {
  margin-bottom: 12px;
}
.provider__mode {
  margin-bottom: 14px;
}
.provider__field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 12px;
}
.provider__label {
  font-size: 12px;
  color: var(--text-2);
}
</style>
