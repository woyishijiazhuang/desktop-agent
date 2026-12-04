<script setup lang="ts">
import { ref, reactive, computed, watch } from 'vue'
import {
  NModal,
  NInput,
  NInputNumber,
  NSelect,
  NSwitch,
  NButton,
  NTimePicker,
  NCollapse,
  NCollapseItem,
  NAlert,
  NSpace,
  useMessage
} from 'naive-ui'
import { useModelConfigsStore } from '@renderer/store/useModelConfigsStore'
import type { ModelConfigSummary, ModelPricing, UpdateModelConfigInput } from '@main/agent/types'

/**
 * 编辑单个模型的「自身参数」。
 *
 * 连接配置（Key / 地址 / 协议）属于服务商，不在这里改——模型行只保留模型相关的
 * 展示名、上下文窗口、输出上限、能力标记与自定义定价。
 * 模型 ID 只读：它是会话 / 用量 / 历史消息里 ModelKey 的一部分，改动会让既有会话指向空。
 */
const props = defineProps<{
  show: boolean
  editing: ModelConfigSummary | null
  providerName?: string
}>()
const emit = defineEmits<{ 'update:show': [value: boolean] }>()

const store = useModelConfigsStore()
const message = useMessage()

const saving = ref(false)
const testing = ref(false)
const testResult = ref<{ ok: boolean; error?: string } | null>(null)

interface PeakPeriodForm {
  /** 时段起始（NTimePicker 值：当日秒级时间戳，仅取 HH:mm） */
  start: number
  /** 时段结束 */
  end: number
  /** 高峰倍率 */
  multiplier: number
}

interface FormState {
  displayName: string
  contextWindow: number
  maxTokens: number
  multimodal: boolean
  reasoning: boolean
  pricingEnabled: boolean
  inputPrice: number
  outputPrice: number
  cacheReadPrice: number
  cacheWritePrice: number
  peakPricing: boolean
  peakPeriods: PeakPeriodForm[]
}

/** 本地时间分钟 → NTimePicker 值（当日秒级时间戳）。 */
function minutesToTime(minutes: number): number {
  const d = new Date()
  d.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0)
  return Math.floor(d.getTime() / 1000)
}

/** NTimePicker 值（秒级时间戳）→ 本地时间分钟。 */
function timeToMinutes(sec: number): number {
  const d = new Date(sec * 1000)
  return d.getHours() * 60 + d.getMinutes()
}

/**
 * 默认值：上下文窗口 128K、非推理模型输出 8K。
 * 上下文过小会被 pi-ai 按「窗口 - 输入 - 4K 余量」钳制输出预算，表现为回复只有一两个字；
 * 推理模型的思考 tokens 计入输出上限，默认给足预算避免被 max_tokens 截断。
 */
const DEFAULT_CONTEXT_WINDOW = 131072
const DEFAULT_MAX_TOKENS = 8192
const REASONING_MAX_TOKENS = 32768

const form = reactive<FormState>({
  displayName: '',
  contextWindow: DEFAULT_CONTEXT_WINDOW,
  maxTokens: DEFAULT_MAX_TOKENS,
  multimodal: false,
  reasoning: false,
  pricingEnabled: false,
  inputPrice: 0,
  outputPrice: 0,
  cacheReadPrice: 0,
  cacheWritePrice: 0,
  peakPricing: false,
  peakPeriods: []
})

/* ===== 上下文窗口 / 输出上限：档位选择 + 自定义 ===== */
const CONTEXT_TIERS = [32768, 65536, 131072, 262144, 524288, 1048576, 2097152]
const MAX_TOKEN_TIERS = [4096, 8192, 16384, 32768, 65536, 131072]
/** 「自定义」哨兵值：选中时展开数字输入框。 */
const TIER_CUSTOM = -1

/** 档位标签：32768→32K、1048576→1M。 */
function tierLabel(v: number): string {
  return v >= 1_048_576 ? `${v / 1_048_576}M` : `${v / 1024}K`
}

const contextTierOptions = [
  ...CONTEXT_TIERS.map((v) => ({ label: tierLabel(v), value: v })),
  { label: '自定义', value: TIER_CUSTOM }
]
const maxTokenTierOptions = [
  ...MAX_TOKEN_TIERS.map((v) => ({ label: tierLabel(v), value: v })),
  { label: '自定义', value: TIER_CUSTOM }
]

/** 「自定义」输入模式标记：点选「自定义」后置位，输入框常驻直到重新选档位。 */
const contextCustom = ref(false)
const maxTokensCustom = ref(false)

const contextWindowSelect = computed<number>({
  get: () =>
    !contextCustom.value && CONTEXT_TIERS.includes(form.contextWindow)
      ? form.contextWindow
      : TIER_CUSTOM,
  set: (v) => {
    if (v === TIER_CUSTOM) {
      contextCustom.value = true
    } else {
      contextCustom.value = false
      form.contextWindow = v
    }
  }
})
const maxTokensSelect = computed<number>({
  get: () =>
    !maxTokensCustom.value && MAX_TOKEN_TIERS.includes(form.maxTokens)
      ? form.maxTokens
      : TIER_CUSTOM,
  set: (v) => {
    if (v === TIER_CUSTOM) {
      maxTokensCustom.value = true
    } else {
      maxTokensCustom.value = false
      form.maxTokens = v
    }
  }
})

function applyPricingToForm(pricing: ModelPricing | null): void {
  form.pricingEnabled = !!pricing
  form.inputPrice = pricing?.input ?? 0
  form.outputPrice = pricing?.output ?? 0
  form.cacheReadPrice = pricing?.cacheRead ?? 0
  form.cacheWritePrice = pricing?.cacheWrite ?? 0
  form.peakPricing = !!pricing?.peakPeriods?.length
  form.peakPeriods = (pricing?.peakPeriods ?? []).map((p) => ({
    start: minutesToTime(p.startMinutes),
    end: minutesToTime(p.endMinutes),
    multiplier: p.multiplier
  }))
}

function initForm(c: ModelConfigSummary): void {
  testResult.value = null
  contextCustom.value = false
  maxTokensCustom.value = false
  form.displayName = c.displayName
  form.contextWindow = c.contextWindow
  form.maxTokens = c.maxTokens
  form.multimodal = c.multimodal
  form.reasoning = c.reasoning
  applyPricingToForm(c.pricing)
}

watch(
  () => [props.show, props.editing?.id] as const,
  ([show]) => {
    if (show && props.editing) initForm(props.editing)
  }
)

/** 打开「推理」时若输出预算仍是默认值则放大：思考 tokens 计入输出上限，避免长思考被截断。 */
watch(
  () => form.reasoning,
  (reasoning) => {
    if (reasoning && form.maxTokens <= DEFAULT_MAX_TOKENS) {
      form.maxTokens = REASONING_MAX_TOKENS
      maxTokensCustom.value = false
    }
  }
)

/** 新建模型走「添加模型」批量流程，本对话框只在编辑态打开。 */
const canSave = computed(
  () => !saving.value && !!props.editing && form.displayName.trim().length > 0
)

function buildPricing(): ModelPricing | null {
  if (!form.pricingEnabled) return null
  return {
    input: form.inputPrice,
    output: form.outputPrice,
    cacheRead: form.cacheReadPrice,
    cacheWrite: form.cacheWritePrice,
    peakPeriods: form.peakPricing
      ? form.peakPeriods.map((p) => ({
          startMinutes: timeToMinutes(p.start),
          endMinutes: timeToMinutes(p.end),
          multiplier: p.multiplier
        }))
      : []
  }
}

function addPeakPeriod(): void {
  form.peakPeriods.push({
    start: minutesToTime(18 * 60),
    end: minutesToTime(22 * 60),
    multiplier: 2
  })
}

function removePeakPeriod(index: number): void {
  form.peakPeriods.splice(index, 1)
}

/** 去掉 ipcRenderer.invoke 追加的英文前缀，只留可读信息。 */
function errorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  return raw.replace(/^Error invoking remote method '[^']*':\s*(?:Error:\s*)?/, '')
}

async function onSave(): Promise<void> {
  if (!props.editing || !canSave.value) return
  saving.value = true
  try {
    const patch: UpdateModelConfigInput = {
      displayName: form.displayName.trim(),
      contextWindow: form.contextWindow,
      maxTokens: form.maxTokens,
      multimodal: form.multimodal,
      reasoning: form.reasoning,
      pricing: buildPricing()
    }
    await store.update(props.editing.id, patch)
    message.success('模型已更新')
    emit('update:show', false)
  } catch (err) {
    message.error(errorMessage(err))
  } finally {
    saving.value = false
  }
}

async function onTest(): Promise<void> {
  if (!props.editing) return
  testing.value = true
  testResult.value = null
  try {
    testResult.value = await store.test(props.editing.id)
  } catch (err) {
    testResult.value = { ok: false, error: errorMessage(err) }
  } finally {
    testing.value = false
  }
}
</script>

<template>
  <NModal
    :show="show"
    preset="card"
    title="编辑模型"
    :style="{ width: '520px', maxWidth: 'calc(100vw - 48px)' }"
    :mask-closable="false"
    @update:show="(v: boolean) => emit('update:show', v)"
  >
    <div class="params__field">
      <label class="params__label">所属服务商</label>
      <div class="params__readonly">{{ providerName ?? '未归属服务商' }}</div>
    </div>

    <div class="params__row">
      <div class="params__field params__field--half">
        <label class="params__label">展示名称</label>
        <NInput
          v-model:value="form.displayName"
          :placeholder="editing?.modelId ?? '显示名称'"
          autocomplete="off"
          spellcheck="false"
        />
      </div>
      <div class="params__field params__field--half">
        <label class="params__label">模型 ID</label>
        <NInput :value="editing?.modelId ?? ''" disabled />
        <span class="params__hint">模型 ID 关联历史会话与用量，不可修改；换模型请另行添加。</span>
      </div>
    </div>

    <div class="params__row">
      <div class="params__field params__field--half">
        <label class="params__label">上下文窗口</label>
        <NSelect v-model:value="contextWindowSelect" :options="contextTierOptions" />
        <NInputNumber
          v-if="contextWindowSelect === TIER_CUSTOM"
          v-model:value="form.contextWindow"
          :min="1024"
          :step="1024"
          size="small"
          placeholder="填 token 数"
        />
        <span class="params__hint">对话 + 系统提示 + 工具定义共享的输入空间；过小会挤压输出。</span>
      </div>
      <div class="params__field params__field--half">
        <label class="params__label">最大输出 Tokens</label>
        <NSelect v-model:value="maxTokensSelect" :options="maxTokenTierOptions" />
        <NInputNumber
          v-if="maxTokensSelect === TIER_CUSTOM"
          v-model:value="form.maxTokens"
          :min="1"
          :step="256"
          size="small"
          placeholder="填 token 数"
        />
      </div>
    </div>

    <div class="params__row">
      <div class="params__field params__field--half">
        <label class="params__label">多模态（图片输入）</label>
        <NSwitch v-model:value="form.multimodal" />
      </div>
      <div class="params__field params__field--half">
        <label class="params__label">推理（reasoning）</label>
        <NSwitch v-model:value="form.reasoning" />
      </div>
    </div>

    <NCollapse>
      <NCollapseItem title="自定义定价（¥/M tokens）" name="pricing">
        <div class="params__switch-row">
          <span class="params__hint">
            关闭时预置模型用服务商内置价、自定义模型计 0；开启后按下方单价计算用量成本。
          </span>
          <NSwitch v-model:value="form.pricingEnabled" size="small" />
        </div>
        <template v-if="form.pricingEnabled">
          <div class="params__row">
            <div class="params__field params__field--half">
              <label class="params__label">输入价</label>
              <NInputNumber
                v-model:value="form.inputPrice"
                :min="0"
                :step="0.01"
                :precision="4"
                size="small"
              />
            </div>
            <div class="params__field params__field--half">
              <label class="params__label">输出价</label>
              <NInputNumber
                v-model:value="form.outputPrice"
                :min="0"
                :step="0.01"
                :precision="4"
                size="small"
              />
            </div>
          </div>
          <div class="params__row">
            <div class="params__field params__field--half">
              <label class="params__label">缓存命中价</label>
              <NInputNumber
                v-model:value="form.cacheReadPrice"
                :min="0"
                :step="0.001"
                :precision="6"
                size="small"
              />
            </div>
            <div class="params__field params__field--half">
              <label class="params__label">缓存写入价</label>
              <NInputNumber
                v-model:value="form.cacheWritePrice"
                :min="0"
                :step="0.001"
                :precision="6"
                size="small"
              />
            </div>
          </div>
          <div class="params__switch-row">
            <span class="params__label">分时段定价（高峰倍率）</span>
            <NSwitch v-model:value="form.peakPricing" size="small" />
          </div>
          <template v-if="form.peakPricing">
            <div v-for="(p, i) in form.peakPeriods" :key="i" class="params__period">
              <NTimePicker v-model:value="p.start" format="HH:mm" size="small" />
              <span class="params__sep">—</span>
              <NTimePicker v-model:value="p.end" format="HH:mm" size="small" />
              <NInputNumber
                v-model:value="p.multiplier"
                :min="1"
                :step="0.5"
                size="small"
                style="width: 72px"
              />
              <span class="params__sep">倍</span>
              <NButton size="tiny" quaternary type="error" @click="removePeakPeriod(i)"
                >删除</NButton
              >
            </div>
            <NButton size="tiny" dashed @click="addPeakPeriod">+ 添加高峰时段</NButton>
          </template>
        </template>
      </NCollapseItem>
    </NCollapse>

    <NAlert v-if="testResult" :type="testResult.ok ? 'success' : 'error'" class="params__alert">
      {{ testResult.ok ? '连接成功' : `连接失败：${testResult.error ?? '未知错误'}` }}
    </NAlert>

    <template #footer>
      <NSpace justify="space-between" align="center">
        <NButton :loading="testing" @click="onTest">测试连接</NButton>
        <NSpace>
          <NButton @click="emit('update:show', false)">取消</NButton>
          <NButton type="primary" :loading="saving" :disabled="!canSave" @click="onSave"
            >保存</NButton
          >
        </NSpace>
      </NSpace>
    </template>
  </NModal>
</template>

<style scoped>
.params__field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 14px;
}
.params__field--half {
  flex: 1;
  margin-bottom: 0;
  min-width: 0;
}
.params__row {
  display: flex;
  gap: 12px;
  margin-bottom: 14px;
}
.params__label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-2);
}
.params__readonly {
  font-size: 13px;
  color: var(--text-2);
  padding: 5px 10px;
  border-radius: var(--radius);
  background: var(--bg-soft);
  border: 1px solid var(--border-soft);
}
.params__hint {
  font-size: 11px;
  line-height: 1.5;
  color: var(--text-3);
}
.params__switch-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
}
.params__period {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 8px;
}
.params__sep {
  font-size: 12px;
  color: var(--text-3);
}
.params__alert {
  margin-top: 8px;
}
</style>
