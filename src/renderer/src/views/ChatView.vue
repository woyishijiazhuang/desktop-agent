<script setup lang="ts">
import { ipcErrorMessage } from '@renderer/utils/error-message'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useMessage, NButton, NAlert, NIcon, NSpin } from 'naive-ui'
import { RefreshOutline, PencilOutline, SettingsOutline } from '@vicons/ionicons5'
import logoUrl from '@renderer/assets/sparkle.svg'
import { LayoutSidebar } from '@vicons/tabler'
import MessageList from '@renderer/components/chat/MessageList.vue'
import ChatInput from '@renderer/components/chat/ChatInput.vue'
import SessionSidebar from '@renderer/components/sidebar/SessionSidebar.vue'
import PanelSplitter from '@renderer/components/layout/PanelSplitter.vue'
import { useCollapsiblePanel, useResizablePanel } from '@renderer/composables/useResizablePanel'
import InteractionBar from '@renderer/components/flow/InteractionBar.vue'
import PlanProgressBar from '@renderer/components/flow/PlanProgressBar.vue'
import FilePreviewPanel from '@renderer/components/preview/FilePreviewPanel.vue'
import { useSessionStore } from '@renderer/store/useSessionStore'
import { useChatStore, type ComposerAttachment } from '@renderer/store/useChatStore'
import type { SessionPermissionMode } from '@shared/permission-mode'
import { useSettingsStore } from '@renderer/store/useSettingsStore'
import { useModelConfigsStore } from '@renderer/store/useModelConfigsStore'
import { usePreviewStore } from '@renderer/store/usePreviewStore'
import { mainClient } from '@renderer/utils/main-client'
import { SIDEBAR_MIN_WIDTH, sidebarMaxWidthFor } from '@renderer/utils/layout'

const sessionStore = useSessionStore()
const chatStore = useChatStore()
const settingsStore = useSettingsStore()
const modelConfigs = useModelConfigsStore()
const previewStore = usePreviewStore()
const message = useMessage()

/** 首屏数据是否就绪（避免无模型引导在加载完成前闪烁）。 */
const initialized = ref(false)

/**
 * 左侧会话栏：可拖 200–400，折叠到 0。
 * 上限按「窗口宽 − 聊天主区保底 − 分隔条 − 预览占位」实时算；
 * 漏掉预览占位时，1024px 窗口开预览会把主区压到 200px 以下、工具条被盖住。
 */
function sidebarMaxWidth(): number {
  return sidebarMaxWidthFor(window.innerWidth, previewStore.panelWidth, previewStore.visible)
}

const {
  width: sidebarWidth,
  widthPx: sidebarWidthPx,
  resizing: sidebarResizing,
  onPointerDown: onSidebarDragStart,
  onKeydown: onSidebarKeydown,
  reset: resetSidebarWidth,
  maxWidth: sidebarMaxWidthApi,
  enforceWidth: enforceSidebarWidth
} = useResizablePanel({
  storageKey: 'ui.sidebarWidth',
  defaultWidth: 260,
  min: SIDEBAR_MIN_WIDTH,
  max: sidebarMaxWidth
})
const { collapsed: sidebarCollapsed, toggle: toggleSidebar } =
  useCollapsiblePanel('ui.sidebarCollapsed')

// 预览面板开关或拖宽会改变主区可用空间：侧栏上限要立刻重算并夹回渲染宽度
watch([() => previewStore.visible, () => previewStore.panelWidth], () => enforceSidebarWidth())

/** 是否可回收：末条消息是 user 时才允许「编辑」回填（工具调用中途失败时不可回收）。 */
const canRecall = computed(() => {
  const list = chatStore.messages
  return list.length > 0 && list[list.length - 1].role === 'user'
})

// 错误统一用全局 message 提示（替代原内联 error banner）
watch(
  () => chatStore.error,
  (err) => {
    if (err) {
      message.error(friendlyError(err))
      chatStore.clearError()
    }
  }
)

/** 将底层错误信息映射为用户友好的提示。 */
function friendlyError(msg: string): string {
  const lower = msg.toLowerCase()
  if (
    lower.includes('401') ||
    lower.includes('unauthorized') ||
    lower.includes('invalid api key')
  ) {
    return 'API Key 无效或已过期，请在「设置」中编辑模型重新配置。'
  }
  if (lower.includes('429') || lower.includes('rate limit') || lower.includes('quota')) {
    return '请求过于频繁或额度不足，请稍后再试。'
  }
  if (lower.includes('fetch') || lower.includes('network') || lower.includes('econn')) {
    return '网络连接失败，请检查网络后重试。'
  }
  if (lower.includes('aborted')) {
    return '已中止生成。'
  }
  return ipcErrorMessage(msg)
}

onMounted(async () => {
  // 全局快捷键先注册：首屏加载任一失败也不能让 Cmd/Ctrl+N 永久失效
  window.addEventListener('keydown', onGlobalKeydown)

  // 启动时加载模型配置 + 设置 + 会话列表，并行执行以加快首屏。
  await Promise.all([
    modelConfigs.load(),
    modelConfigs.loadLastUsed(),
    settingsStore.loadSettings(),
    sessionStore.load()
  ])
  // 首次启动初始化当前会话：有会话则回到最近一条，无会话则进入临时空对话（不写库）。
  // remount（/settings↔/chat 往返）时 hasInitialized 已 true，跳过以保留用户当前状态
  //（包括用户主动进入的临时空对话）。
  if (!sessionStore.hasInitialized) {
    sessionStore.hasInitialized = true
    const recent = sessionStore.sessions[0]
    if (recent) {
      await sessionStore.select(recent.id)
    } else {
      await sessionStore.startNewChat()
    }
  }
  initialized.value = true
})

onUnmounted(() => {
  window.removeEventListener('keydown', onGlobalKeydown)
})

function onGlobalKeydown(e: KeyboardEvent): void {
  // Cmd/Ctrl+N：新建会话（避开浏览器默认行为）
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'n') {
    e.preventDefault()
    void sessionStore.startNewChat()
    return
  }
  // Cmd/Ctrl+B：收起 / 展开左侧会话栏（与 VS Code 一致）
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'b') {
    e.preventDefault()
    toggleSidebar()
  }
}

function onSend(
  text: string,
  attachments?: ComposerAttachment[],
  skills?: string[],
  permissionMode?: SessionPermissionMode
): void {
  void chatStore.send(text, attachments, skills, permissionMode ? { permissionMode } : undefined)
}

function onAbort(): void {
  chatStore.abort()
}

/** 运行中插队引导（Enter）：消息排队，当前轮结束后注入并继续。 */
function onSteer(text: string): void {
  void chatStore.steer(text)
}

/** 运行中立即中止并发送（Cmd/Ctrl+Enter）。 */
function onInterruptSend(text: string): void {
  void chatStore.interruptAndSend(text)
}

/** 重试上一轮失败的对话（main 侧清理 + 重跑，事件流自动回传）。 */
function onRetry(): void {
  void chatStore.retry()
}

/** 重新生成最后一条 assistant 回复（main 侧删除末条 assistant + 重跑）。 */
function onRegenerate(): void {
  void chatStore.regenerate()
}

/** 回收失败的用户消息到输入框，供编辑后重发。 */
function onRecall(): void {
  void chatStore.recallLastMessage()
}

/** 引导：打开设置独立窗口并**直接落在「模型」分类**（少一次手动点击）。 */
function goToSettings(): void {
  void mainClient.window.openSettingsTab('models')
}
</script>

<template>
  <div class="chat-view" :class="{ 'chat-view--resizing': sidebarResizing }">
    <!-- 左侧会话侧栏：外层负责宽度动画，内层固定宽度避免折叠时内容被挤扁 -->
    <div class="chat-view__sidebar" :style="{ width: sidebarCollapsed ? '0px' : sidebarWidthPx }">
      <div class="chat-view__sidebar-inner" :style="{ width: sidebarWidthPx }">
        <SessionSidebar @collapse="toggleSidebar" />
      </div>
    </div>

    <PanelSplitter
      v-if="!sidebarCollapsed"
      :value="sidebarWidth"
      :min="200"
      :max="sidebarMaxWidthApi()"
      label="调整会话侧栏宽度"
      :active="sidebarResizing"
      @pointerdown="onSidebarDragStart"
      @dblclick="resetSidebarWidth"
      @keydown="onSidebarKeydown"
    />

    <!-- 折叠态：左边缘浮出展开把手 -->
    <button
      v-if="sidebarCollapsed"
      class="chat-view__expand"
      type="button"
      title="展开侧栏（Cmd/Ctrl+B）"
      @click="toggleSidebar"
    >
      <NIcon :size="14" class="icon--match-ionicons"><LayoutSidebar /></NIcon>
    </button>

    <!-- 右侧聊天主区 -->
    <div class="chat-view__main">
      <!-- 未添加任何模型时的引导：不展示聊天区，仅引导去设置添加 -->
      <div v-if="initialized && !modelConfigs.hasModel" class="chat-view__setup">
        <img class="chat-view__setup-logo" :src="logoUrl" alt="" />
        <p class="chat-view__setup-title">需要添加模型</p>
        <p class="chat-view__setup-desc">
          支持预置服务商（DeepSeek / Anthropic / OpenAI / Groq 等）或完全自定义（本地地址 / OpenAI
          兼容端点）。添加一个服务商、配置一次 API Key，就能在其下选用多个模型开始对话； Key
          经系统安全存储在加密保存于本机。
        </p>

        <button class="chat-view__setup-btn" @click="goToSettings">
          <NIcon :size="16"><SettingsOutline /></NIcon>
          前往设置添加模型
        </button>
      </div>

      <template v-else-if="initialized">
        <MessageList
          :messages="chatStore.messages"
          :is-busy="chatStore.isBusy"
          :session-id="chatStore.currentSessionId"
          :compress-last-index="chatStore.compressLastIndex"
          :compress-summary="chatStore.compressSummary"
          @send="onSend"
          @regenerate="onRegenerate"
        />
        <!-- 失败操作条：上一轮真实失败且当前空闲时显示，可重试或回填编辑 -->
        <NAlert
          v-if="!chatStore.isBusy && chatStore.lastTurnFailed"
          class="chat-view__failure"
          type="error"
          :bordered="false"
        >
          <div class="chat-view__failure-inner">
            <span>发送失败，可重试或编辑后重发</span>
            <div class="chat-view__failure-actions">
              <NButton size="small" type="primary" @click="onRetry">
                <template #icon>
                  <NIcon><RefreshOutline /></NIcon>
                </template>
                重试
              </NButton>
              <NButton v-if="canRecall" size="small" tertiary @click="onRecall">
                <template #icon>
                  <NIcon><PencilOutline /></NIcon>
                </template>
                编辑
              </NButton>
            </div>
          </div>
        </NAlert>
        <!-- 统一人工介入条：危险工具确认 / 计划审批 / 澄清提问 -->
        <InteractionBar />
        <!-- 计划执行进度条：批准后展示，report_step 驱动当前步骤 -->
        <PlanProgressBar />
        <div class="chat-view__composer">
          <ChatInput
            :is-busy="chatStore.isBusy"
            @send="onSend"
            @abort="onAbort"
            @steer="onSteer"
            @interrupt-send="onInterruptSend"
          />
        </div>
      </template>

      <!-- 首屏加载占位 -->
      <div v-else class="chat-view__loading">
        <NSpin size="small" />
        <span>加载中…</span>
      </div>
    </div>

    <!-- 右侧文件预览抽屉（点击消息里的 file:// 链接打开） -->
    <FilePreviewPanel />
  </div>
</template>

<style scoped>
.chat-view {
  position: relative;
  display: flex;
  flex: 1;
  height: 100%;
  min-width: 0;
}
/* 左侧栏容器：宽度过渡只在折叠/展开时生效，拖拽时关闭（由 --resizing 覆盖） */
.chat-view__sidebar {
  flex: 0 0 auto;
  height: 100%;
  overflow: hidden;
  transition: width 0.18s ease;
}
.chat-view--resizing .chat-view__sidebar {
  transition: none;
}
.chat-view__sidebar-inner {
  height: 100%;
}
/* 折叠后的展开把手：贴左边缘的小舌片，不遮挡内容可点区域 */
.chat-view__expand {
  position: absolute;
  left: 0;
  top: 50%;
  transform: translateY(-50%);
  z-index: 6;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 52px;
  padding: 0;
  border: 1px solid var(--border);
  border-left: none;
  border-radius: 0 8px 8px 0;
  background: var(--bg-soft);
  color: var(--text-3);
  cursor: pointer;
  transition:
    background 0.12s ease,
    color 0.12s ease;
}
.chat-view__expand:hover {
  background: var(--primary-soft);
  color: var(--primary-pressed);
}
.chat-view__main {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
  /* 960 → 992：消息区内容加了左右 16px 对称内边距（为滚动条轨道让位），
   * 加宽抵消内边距，消息有效宽度基本不变 */
  max-width: 992px;
  margin: 0 auto;
  padding: 0 24px 16px;
  width: 100%;
  /* 预览面板拖宽后聊天区会变窄：让输入框按「自身可用宽度」响应，而不是按窗口宽度 */
  container-type: inline-size;
  container-name: chat-main;
}
.chat-view__setup {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  text-align: center;
  color: var(--text-2);
  padding: 24px;
}
.chat-view__setup-logo {
  display: block;
  width: 64px;
  height: 64px;
  border-radius: var(--radius-xl);
  box-shadow: 0 10px 28px color-mix(in srgb, var(--primary) 22%, transparent);
  margin-bottom: 8px;
}
.chat-view__setup-title {
  margin: 0;
  font-size: var(--text-2xl);
  font-weight: 600;
  letter-spacing: -0.01em;
  color: var(--text-1);
}
.chat-view__setup-desc {
  margin: 0 0 12px;
  font-size: var(--text-md);
  line-height: 1.7;
  color: var(--text-3);
  max-width: 420px;
}
.chat-view__setup-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 9px 18px;
  border: none;
  border-radius: var(--radius);
  background: var(--primary);
  color: #fff;
  font-size: var(--text-md);
  cursor: pointer;
  transition: background var(--dur-fast) var(--ease-standard);
}
.chat-view__setup-btn:hover {
  background: var(--primary-hover);
}
.chat-view__loading {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  font-size: var(--text-md);
  color: var(--text-3);
}
.chat-view__failure {
  margin: 8px 0 0;
}
.chat-view__failure-inner {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-size: 13px;
}
.chat-view__failure-actions {
  display: flex;
  gap: 8px;
  flex-shrink: 0;
}
.chat-view__composer {
  padding-top: 12px;
}
</style>
