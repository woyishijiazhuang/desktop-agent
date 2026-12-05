<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NButton, NIcon, NInput, NTag } from 'naive-ui'
import {
  HelpCircleOutline,
  TimerOutline,
  DocumentTextOutline,
  ShieldCheckmarkOutline
} from '@vicons/ionicons5'
import { useInteractionStore } from '@renderer/store/useInteractionStore'
import { useChatStore } from '@renderer/store/useChatStore'
import { useTextareaAutoSize } from '@renderer/composables/useTextareaAutoSize'
import type {
  AskUserRequest,
  InteractionRequest,
  PlanApprovalRequest,
  SandboxEscalationRequest,
  ToolPermissionRequest
} from '@main/agent/types'

/**
 * 统一「人工介入」条（危险工具确认 / 沙箱提权 / 计划审批 / 澄清提问 四合一，取代原
 * PermissionBar / PlanApprovalBar / AskUserBar 三个独立组件）：
 * - 全部请求走同一条队列（useInteractionStore），同一外观、同一倒计时口径；
 * - 超时源统一：main 按 permission.timeoutSec 处理，请求携带 expiresAt（0=一直等待），
 *   本组件据此显示剩余秒数，到点由 store 清理（权限卡翻转为拒绝态）。
 * scope 收敛为 once/session/always：破坏性命令只给「允许/拒绝」，不给会话/总是放行；
 * 沙箱提权只给 once/session（提权不落持久白名单）。
 */
const interactionStore = useInteractionStore()
const chatStore = useChatStore()

const sessionId = computed(() => chatStore.currentSessionId)
const pending = computed(() => interactionStore.pendingForSession(sessionId.value))
const current = computed(() => pending.value[0] ?? null)
const queueLen = computed(() => pending.value.length)

/* ===== 当前交互 ===== */
function isPermission(r: InteractionRequest | null): r is ToolPermissionRequest {
  return r?.kind === 'tool_permission'
}
function isEscalation(r: InteractionRequest | null): r is SandboxEscalationRequest {
  return r?.kind === 'sandbox_escalation'
}
function isPlan(r: InteractionRequest | null): r is PlanApprovalRequest {
  return r?.kind === 'plan_approval'
}
function isAsk(r: InteractionRequest | null): r is AskUserRequest {
  return r?.kind === 'ask_question'
}

/* 权限操作可选项（作用域收敛为 3 种） */
const permissionCurrent = computed<ToolPermissionRequest | null>(() =>
  isPermission(current.value) ? current.value : null
)
/** 强制单独确认（破坏性命令 / 配置类工具）：不给会话/总是放行。 */
const denyHit = computed(() => permissionCurrent.value?.denyHit ?? false)
/** 当前待确认请求的工具名（决定 hardAsk 的措辞）。 */
const currentToolName = computed(() => permissionCurrent.value?.toolName ?? '')
/** 总是允许：仅 bash 且未命中破坏性（持久白名单只支持 bash 非破坏性命令）。 */
const canAlwaysAllow = computed(() => {
  const c = permissionCurrent.value
  return !!c && !c.denyHit && c.toolName === 'bash'
})

function respondPermission(approved: boolean, scope: 'once' | 'session' | 'always' = 'once'): void {
  const c = permissionCurrent.value
  if (!c || !sessionId.value) return
  interactionStore.respondPermission(c, approved, scope)
}

/** 队列异常堆积（多批串行前的极端情况）时的一次性兜底：全部放行/拒绝。 */
function respondAllPermission(approved: boolean): void {
  for (const r of pending.value) {
    if (isPermission(r)) interactionStore.respondPermission(r, approved, 'once')
  }
}

/* ===== 沙箱提权 ===== */
const escalationCurrent = computed<SandboxEscalationRequest | null>(() =>
  isEscalation(current.value) ? current.value : null
)

/** 沙箱提权只回传 once / session 两档：提权永不落持久白名单（不提供 always）。 */
function respondEscalation(approved: boolean, scope: 'once' | 'session' = 'once'): void {
  const c = escalationCurrent.value
  if (!c || !sessionId.value) return
  interactionStore.respondEscalation(c, approved, scope)
}

/* ===== 计划审批 ===== */
const planFeedback = ref('')
const planFeedbackWrap = ref<HTMLElement | null>(null)
// 1~3 行自适应：自己算高度（naive 的 autosize 会在 RO 回调里同步写宽度，宽度变化时报循环告警）
const { sync: syncPlanFeedbackHeight } = useTextareaAutoSize(planFeedbackWrap, {
  minRows: 1,
  maxRows: 3
})
watch(planFeedback, () => syncPlanFeedbackHeight(), { flush: 'post' })
function onPlanApprove(): void {
  const c = current.value
  if (!isPlan(c) || !sessionId.value) return
  interactionStore.respondPlan(c, true, '')
}
function onPlanReject(): void {
  const c = current.value
  if (!isPlan(c) || !sessionId.value) return
  interactionStore.respondPlan(c, false, planFeedback.value.trim())
  planFeedback.value = ''
}

/* ===== 澄清提问 ===== */
const askCustom = ref('')
const askCustomWrap = ref<HTMLElement | null>(null)
const { sync: syncAskCustomHeight } = useTextareaAutoSize(askCustomWrap, {
  minRows: 1,
  maxRows: 3
})
watch(askCustom, () => syncAskCustomHeight(), { flush: 'post' })
const askSelected = ref<string | null>(null)
const askSelectedMulti = ref<string[]>([])
function toggleOption(value: string): void {
  const c = current.value
  if (!isAsk(c)) return
  if (c.multiSelect) {
    const i = askSelectedMulti.value.indexOf(value)
    if (i >= 0) askSelectedMulti.value.splice(i, 1)
    else askSelectedMulti.value.push(value)
  } else {
    askSelected.value = askSelected.value === value ? null : value
  }
}
function onAskSubmit(): void {
  const c = current.value
  if (!isAsk(c) || !sessionId.value) return
  if (c.multiSelect) {
    interactionStore.respondAskUser(
      c,
      askSelectedMulti.value.length > 0
        ? [...askSelectedMulti.value]
        : askCustom.value.trim() || null
    )
  } else {
    interactionStore.respondAskUser(c, askSelected.value ?? (askCustom.value.trim() || null))
  }
}
function onAskSkip(): void {
  const c = current.value
  if (!isAsk(c) || !sessionId.value) return
  interactionStore.respondAskUser(c, null)
}
const askCanSubmit = computed(() => {
  const c = current.value
  if (!isAsk(c)) return true
  return !(
    c.required &&
    !askCustom.value.trim() &&
    askSelected.value === null &&
    askSelectedMulti.value.length === 0
  )
})

/* ===== 统一倒计时（0=一直等待时不显示） ===== */
const now = ref(Date.now())
let tickTimer: number | undefined
watch(
  () => pending.value.length,
  (n) => {
    if (n > 0 && tickTimer === undefined) {
      tickTimer = window.setInterval(() => (now.value = Date.now()), 1000)
    } else if (n === 0 && tickTimer !== undefined) {
      window.clearInterval(tickTimer)
      tickTimer = undefined
    }
  }
)
watch(current, () => {
  planFeedback.value = ''
  askCustom.value = ''
  askSelected.value = null
  askSelectedMulti.value = []
})
/** hardAsk 的成因文案：配置类工具与破坏性命令都走 hardAsk，但措辞要分开说。 */
function hardAskReason(toolName: string): string {
  return toolName === 'app_settings'
    ? '修改应用配置，强制单独确认'
    : '命中破坏性命令规则，强制单独确认'
}

/** hardAsk 标记文案（同一行右侧的小红字）。 */
function hardAskTag(toolName: string): string {
  return toolName === 'app_settings' ? '配置变更' : '破坏性'
}

const remainingSec = computed<number | null>(() => {
  const expiresAt = current.value?.expiresAt ?? 0
  if (expiresAt <= 0) return null
  return Math.max(0, Math.ceil((expiresAt - now.value) / 1000))
})
</script>

<template>
  <Transition name="interaction-bar">
    <div v-if="current" class="interaction-bar">
      <!-- ============ 1. 危险工具确认 ============ -->
      <div v-if="isPermission(current)" class="interaction-panel">
        <div class="interaction-panel__head">
          <span class="interaction-panel__title">
            <NIcon :size="14" class="interaction-panel__icon--warn"><HelpCircleOutline /></NIcon>
            AI 请求执行以下操作
          </span>
          <span v-if="denyHit" class="interaction-panel__hint">{{
            hardAskReason(currentToolName)
          }}</span>
          <span
            v-if="remainingSec !== null"
            class="interaction-panel__countdown"
            title="到点未确认将自动拒绝"
          >
            <NIcon :size="13"><TimerOutline /></NIcon>
            {{ remainingSec }}s 后自动拒绝
          </span>
        </div>

        <div class="interaction-panel__list">
          <div
            v-for="item in pending"
            :key="item.requestId"
            class="interaction-panel__row"
            :class="{ 'interaction-panel__row--deny': isPermission(item) && item.denyHit }"
          >
            <template v-if="isPermission(item)">
              <NTag size="tiny" :type="item.denyHit ? 'error' : 'default'" :bordered="false">
                {{ item.toolName }}
              </NTag>
              <code class="interaction-panel__cmd" :title="item.summary">{{
                item.summary || '（无参数）'
              }}</code>
              <span v-if="item.denyHit" class="interaction-panel__deny">{{
                hardAskTag(item.toolName)
              }}</span>
            </template>
          </div>
          <span v-if="queueLen > 1" class="interaction-panel__queued">
            另有 {{ queueLen - 1 }} 项排队，将依次确认
          </span>
        </div>

        <!-- AI 辅助审核：判 ask 时把理由带到卡片上，用户不用猜「AI 为什么不敢放」 -->
        <p
          v-if="permissionCurrent?.reviewNote"
          class="interaction-panel__reason interaction-panel__review"
        >
          <span class="interaction-panel__label">AI 审核意见</span>
          {{ permissionCurrent.reviewNote }}
        </p>

        <div class="interaction-panel__actions">
          <template v-if="queueLen === 1">
            <NButton size="small" type="success" @click="respondPermission(true)">允许</NButton>
            <NButton size="small" @click="respondPermission(false)">拒绝</NButton>
            <NButton
              v-if="!denyHit"
              size="small"
              secondary
              @click="respondPermission(true, 'session')"
            >
              本次会话允许
            </NButton>
            <NButton
              v-if="canAlwaysAllow"
              size="small"
              secondary
              type="warning"
              @click="respondPermission(true, 'always')"
            >
              总是允许
            </NButton>
          </template>
          <template v-else>
            <NButton size="small" type="success" @click="respondAllPermission(true)"
              >全部允许</NButton
            >
            <NButton size="small" @click="respondAllPermission(false)">全部拒绝</NButton>
          </template>
        </div>
      </div>

      <!-- ============ 2. 沙箱提权申请 ============ -->
      <div v-else-if="escalationCurrent" class="interaction-panel">
        <div class="interaction-panel__head">
          <span class="interaction-panel__title">
            <NIcon :size="14" class="interaction-panel__icon--warn"
              ><ShieldCheckmarkOutline
            /></NIcon>
            沙箱权限申请：需要写入沙箱外目录
          </span>
          <NTag size="tiny" type="warning" :bordered="false">{{ escalationCurrent.toolName }}</NTag>
          <span
            v-if="remainingSec !== null"
            class="interaction-panel__countdown"
            title="到点未确认将自动拒绝"
          >
            <NIcon :size="13"><TimerOutline /></NIcon>
            {{ remainingSec }}s 后自动拒绝
          </span>
        </div>

        <p v-if="escalationCurrent.reason" class="interaction-panel__reason">
          {{ escalationCurrent.reason }}
        </p>

        <div class="interaction-panel__list">
          <span class="interaction-panel__label">申请追加的可写目录</span>
          <div
            v-for="root in escalationCurrent.requestedRoots"
            :key="root"
            class="interaction-panel__row"
          >
            <code class="interaction-panel__cmd" :title="root">{{ root }}</code>
          </div>
          <template v-if="escalationCurrent.deniedPaths.length > 0">
            <span class="interaction-panel__label">沙箱实际拒绝的路径</span>
            <div
              v-for="p in escalationCurrent.deniedPaths"
              :key="p"
              class="interaction-panel__row interaction-panel__row--deny"
            >
              <code class="interaction-panel__cmd" :title="p">{{ p }}</code>
            </div>
          </template>
        </div>

        <div v-if="escalationCurrent.command" class="interaction-panel__list">
          <span class="interaction-panel__label">命令原文</span>
          <code class="interaction-panel__cmd" :title="escalationCurrent.command">{{
            escalationCurrent.command
          }}</code>
        </div>

        <div class="interaction-panel__notice">
          <span class="interaction-panel__notice--main">
            批准后该操作仍在沙箱内重跑，并追加上述目录为本次可写；网络白名单与禁读目录限制继续生效。
          </span>
          <span class="interaction-panel__notice--sub">
            授权不写入持久白名单；一次性或重建后的会话不会继承原有 shell 函数、别名与未导出变量。
          </span>
        </div>

        <div class="interaction-panel__actions">
          <NButton size="small" type="success" @click="respondEscalation(true, 'once')">
            仅本次允许
          </NButton>
          <NButton
            size="small"
            type="warning"
            secondary
            @click="respondEscalation(true, 'session')"
          >
            本会话允许
          </NButton>
          <NButton size="small" @click="respondEscalation(false, 'once')">拒绝</NButton>
        </div>
      </div>

      <!-- ============ 3. 计划审批 ============ -->
      <div v-else-if="isPlan(current)" class="interaction-panel">
        <div class="interaction-panel__head">
          <span class="interaction-panel__title">
            <NIcon :size="14" class="interaction-panel__icon--warn"><DocumentTextOutline /></NIcon>
            AI 提交了计划：{{ current.title }}
          </span>
          <NTag size="tiny" type="warning" :bordered="false">待审批</NTag>
          <span
            v-if="remainingSec !== null"
            class="interaction-panel__countdown"
            title="到点未审批将自动拒绝"
          >
            <NIcon :size="13"><TimerOutline /></NIcon>
            {{ remainingSec }}s 后自动拒绝
          </span>
        </div>

        <pre class="interaction-panel__plan">{{ current.plan }}</pre>

        <div ref="planFeedbackWrap" class="interaction-panel__feedback">
          <NInput
            v-model:value="planFeedback"
            type="textarea"
            :rows="1"
            :resizable="false"
            placeholder="拒绝时可填写反馈，AI 将据此调整计划（批准无需填写）"
            size="small"
          />
        </div>

        <div class="interaction-panel__actions">
          <NButton
            size="small"
            type="success"
            title="批准计划，AI 开始执行（本轮危险操作自动放行）"
            @click="onPlanApprove"
          >
            批准
          </NButton>
          <NButton size="small" title="拒绝计划，AI 根据反馈调整后重新提交" @click="onPlanReject">
            拒绝
          </NButton>
        </div>
      </div>

      <!-- ============ 4. 澄清提问 ============ -->
      <div v-else-if="isAsk(current)" class="interaction-panel">
        <div class="interaction-panel__head">
          <span class="interaction-panel__title">
            <NIcon :size="14" class="interaction-panel__icon"><HelpCircleOutline /></NIcon>
            AI 想确认：{{ current.question }}
          </span>
          <NTag size="tiny" type="info" :bordered="false">
            {{ current.multiSelect ? '可多选' : '单选' }}{{ current.required ? ' · 必答' : '' }}
          </NTag>
          <span
            v-if="remainingSec !== null"
            class="interaction-panel__countdown"
            title="到点未作答将自动跳过"
          >
            <NIcon :size="13"><TimerOutline /></NIcon>
            {{ remainingSec }}s 后自动跳过
          </span>
        </div>

        <div v-if="current.options.length > 0" class="interaction-panel__options">
          <button
            v-for="opt in current.options"
            :key="opt.value"
            type="button"
            class="interaction-panel__option"
            :class="{
              'interaction-panel__option--active': current.multiSelect
                ? askSelectedMulti.includes(opt.value)
                : askSelected === opt.value
            }"
            @click="toggleOption(opt.value)"
          >
            {{ opt.label }}
          </button>
        </div>

        <div ref="askCustomWrap" class="interaction-panel__custom">
          <NInput
            v-model:value="askCustom"
            type="textarea"
            :rows="1"
            :resizable="false"
            :placeholder="
              current.options.length > 0 ? '或在此自由输入其他答案…' : '在此输入你的答案…'
            "
            size="small"
            @keydown.enter.exact.prevent="onAskSubmit"
          />
        </div>

        <div class="interaction-panel__actions">
          <NButton size="small" type="primary" :disabled="!askCanSubmit" @click="onAskSubmit">
            提交
          </NButton>
          <NButton
            v-if="!current.required"
            size="small"
            title="跳过此题，AI 基于已有信息继续"
            @click="onAskSkip"
          >
            跳过
          </NButton>
        </div>
      </div>
    </div>
  </Transition>
</template>

<style scoped>
.interaction-bar {
  margin-top: 8px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.interaction-panel {
  padding: 10px 12px;
  border: 1px solid var(--border-soft);
  border-radius: var(--radius);
  background: var(--bg-soft);
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.interaction-panel__head {
  display: flex;
  align-items: center;
  gap: 12px;
  flex-wrap: wrap;
}
.interaction-panel__title {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--text-1);
  min-width: 0;
}
.interaction-panel__icon,
.interaction-panel__icon--warn {
  flex-shrink: 0;
}
.interaction-panel__icon {
  color: var(--primary);
}
.interaction-panel__icon--warn {
  color: var(--warning);
}
.interaction-panel__hint {
  font-size: 12px;
  color: var(--warning);
}
.interaction-panel__countdown {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-left: auto;
  flex-shrink: 0;
  font-size: 12px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}
.interaction-panel__list {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.interaction-panel__row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  padding: 3px 6px;
  border-radius: 6px;
}
.interaction-panel__row--deny {
  background: var(--error-soft);
}
.interaction-panel__cmd {
  font-family: 'SF Mono', 'Fira Code', ui-monospace, monospace;
  font-size: 12px;
  color: var(--text-1);
  background: var(--bg-mute);
  border-radius: 4px;
  padding: 2px 6px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  min-width: 0;
}
.interaction-panel__deny {
  flex-shrink: 0;
  font-size: 11px;
  font-weight: 600;
  color: var(--error);
}
.interaction-panel__queued {
  font-size: 12px;
  color: var(--text-3);
}
.interaction-panel__label {
  font-size: 12px;
  color: var(--text-3);
}
.interaction-panel__reason {
  margin: 0;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-2);
}
/* AI 审核意见：与「拒绝理由」同档的灰字说明，不参与操作按钮的主次 */
.interaction-panel__review {
  display: flex;
  gap: 6px;
  align-items: baseline;
  padding: 6px 8px;
  border-left: 2px solid var(--border-soft);
  background: var(--bg-soft);
  border-radius: 0 4px 4px 0;
}
.interaction-panel__notice {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.interaction-panel__notice--main {
  font-size: 12px;
  font-weight: 600;
  color: var(--warning);
}
.interaction-panel__notice--sub {
  font-size: 11px;
  line-height: 1.6;
  color: var(--text-3);
}
.interaction-panel__plan {
  margin: 0;
  max-height: 200px;
  overflow: auto;
  padding: 8px 10px;
  border-radius: 6px;
  background: var(--code-bg);
  font-family: 'SF Mono', 'Fira Code', ui-monospace, monospace;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-2);
  white-space: pre-wrap;
  word-break: break-word;
}
.interaction-panel__options {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.interaction-panel__option {
  border: 1px solid var(--border-soft);
  border-radius: 999px;
  padding: 3px 12px;
  font-size: 12px;
  color: var(--text-2);
  background: transparent;
  cursor: pointer;
  transition:
    background 0.15s ease,
    border-color 0.15s ease,
    color 0.15s ease;
}
.interaction-panel__option:hover:not(.interaction-panel__option--active) {
  border-color: var(--primary);
  color: var(--primary);
}
.interaction-panel__option--active:hover {
  /* 选中项已是「主题色底 + 白字」，hover 不得覆盖为同色文字（否则字会隐形） */
  color: #fff;
}
.interaction-panel__option--active {
  background: var(--primary);
  border-color: var(--primary);
  color: #fff;
}
.interaction-panel__actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
}
.interaction-panel__feedback,
.interaction-panel__custom {
  display: flex;
}
/* 出现/消失淡入淡出 */
.interaction-bar-enter-active,
.interaction-bar-leave-active {
  transition:
    opacity 0.18s ease,
    transform 0.18s ease;
}
.interaction-bar-enter-from,
.interaction-bar-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}
</style>
