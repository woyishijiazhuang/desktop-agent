<script setup lang="ts">
import { ref, computed, watch, nextTick, h, onMounted, onUnmounted } from 'vue'
import type { Component, VNode } from 'vue'
import {
  NScrollbar,
  NButton,
  NIcon,
  NInput,
  NModal,
  NDropdown,
  useDialog,
  useMessage,
  type DropdownOption
} from 'naive-ui'
import {
  AddOutline,
  ChatbubbleEllipsesOutline,
  SettingsOutline,
  SearchOutline,
  SunnyOutline,
  MoonOutline,
  ChevronDownOutline,
  ChevronForwardOutline,
  FolderOpenOutline,
  CopyOutline,
  DownloadOutline
} from '@vicons/ionicons5'
// ionicons 没有「面板 / 侧栏」语义的图标（只有箭头类），侧栏开关用 tabler 的 layout-sidebar：
// 圆角面板 + 左分隔线，是「一块区域」而不是「返回」
import { LayoutSidebar } from '@vicons/tabler'
import { formatContextWindow, formatTokens } from '@renderer/utils/format'
import { useSessionStore } from '@renderer/store/useSessionStore'
import { useChatStore } from '@renderer/store/useChatStore'
import { useThemeStore } from '@renderer/store/useThemeStore'
import { useWindowStore } from '@renderer/store/useWindowStore'
import { useInteractionStore } from '@renderer/store/useInteractionStore'
import { useFileHistoryStore } from '@renderer/store/useFileHistoryStore'
import { mainClient } from '@renderer/utils/main-client'
import SessionItem from './SessionItem.vue'
import BackgroundSessionsPanel from './BackgroundSessionsPanel.vue'
import ContextRingButton from './ContextRingButton.vue'
import type { Session, MessageSearchHit, SessionExportFormat } from '@main/services/db-service'

/**
 * 左侧会话侧栏：新建 / 切换 / 重命名 / 删除会话 + 压缩当前会话历史。
 * - 顶部工作区标识：展示当前窗口所属工作区（名称 + 路径），点击打开设置窗口管理
 * - 「新建对话」进入临时空对话（不写库），首条消息发送时才落库
 * - 会话项 hover 显示 ⋯ 菜单：重命名（弹窗）/ 删除（确认）
 * - 按日期分组（今天/昨天/7天内/30天内/更早）+ 顶部搜索框
 * - 底部入口：收起侧栏 / 主题切换 / 压缩历史 / 设置（独立窗口；关于在设置页末 tab）
 */
const emit = defineEmits<{ collapse: [] }>()

const sessionStore = useSessionStore()
const chatStore = useChatStore()
const fileHistoryStore = useFileHistoryStore()
const themeStore = useThemeStore()
const windowStore = useWindowStore()
const message = useMessage()
const dialog = useDialog()

/** 压缩进行中（禁用按钮，避免重复触发）。 */
const compressing = ref(false)
/** 搜索关键词。 */
const query = ref('')

/** 重命名弹窗状态。 */
const renameShow = ref(false)
const renameId = ref<string | null>(null)
const renameValue = ref('')
const renameInputRef = ref<InstanceType<typeof NInput> | null>(null)

/** 按最后用户活动时间（last_active_at）倒序的会话列表。后台流式/自动标题不更新，
 *  仅发消息等对话活动置顶（切换会话不 touch，列表在连续点击时保持稳定不跳动）。
 *  注意：不能直接使用 sessionStore.sessions 原始数组——main 推送 touch 更新时
 *  仅原地替换数组项，需在此重排才能让「发消息/重命名置顶」即时生效。 */
const sortedSessions = computed(() =>
  [...sessionStore.sessions].sort((a, b) => b.lastActiveAt - a.lastActiveAt)
)

const isSearching = computed(() => query.value.trim().length > 0)

/** 会话列表（搜索模式用后端 SQL 结果——分页模式下前端只有部分数据，纯前端 filter 无法搜到未加载部分）。 */
const filteredSessions = computed(() => {
  if (!isSearching.value) return sortedSessions.value
  return sessionStore.searchResults
})

/** 全文搜索消息命中列表（防抖查询，仅搜索模式使用）。 */
const messageHits = ref<MessageSearchHit[]>([])
let searchTimer: ReturnType<typeof setTimeout> | undefined

// 搜索词变化时防抖调用主进程：会话标题走后端 LIKE（分页模式下前端只有部分数据），消息内容走全文搜索
watch(query, (q) => {
  clearTimeout(searchTimer)
  const trimmed = q.trim()
  if (!trimmed) {
    messageHits.value = []
    void sessionStore.searchSessions('')
    return
  }
  searchTimer = setTimeout(async () => {
    await sessionStore.searchSessions(trimmed)
    try {
      messageHits.value = await mainClient.db.searchMessages(trimmed)
    } catch {
      messageHits.value = []
    }
  }, 250)
})

/** 分页哨兵：滚动到底部自动加载下一页。常驻渲染（搜索模式下仅不触发加载）。 */
const sentinelRef = ref<HTMLElement | null>(null)
let sentinelObserver: IntersectionObserver | null = null

onMounted(() => {
  const sentinel = sentinelRef.value
  if (!sentinel) return
  // root 用 viewport：IntersectionObserver 会按祖先 overflow 容器裁剪，
  // 哨兵滚出 NScrollbar 可视区时自然不再相交，无需依赖组件内部 DOM 结构。
  sentinelObserver = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting) && !isSearching.value) {
        void sessionStore.loadMore()
      }
    },
    { root: null, rootMargin: '200px 0px 0px 0px' }
  )
  sentinelObserver.observe(sentinel)
})

onUnmounted(() => {
  sentinelObserver?.disconnect()
  clearTimeout(searchTimer)
})

interface SessionGroup {
  label: string
  items: Session[]
}

/** 将会话按更新时间分桶：今天/昨天/7天内/30天内/更早。 */
function groupByDate(sessions: Session[]): SessionGroup[] {
  const now = new Date()
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const day = 86_400_000
  const buckets: SessionGroup[] = [
    { label: '今天', items: [] },
    { label: '昨天', items: [] },
    { label: '7 天内', items: [] },
    { label: '30 天内', items: [] },
    { label: '更早', items: [] }
  ]
  for (const s of sessions) {
    const ts = s.lastActiveAt
    if (ts >= startOfToday) buckets[0].items.push(s)
    else if (ts >= startOfToday - day) buckets[1].items.push(s)
    else if (ts >= startOfToday - 7 * day) buckets[2].items.push(s)
    else if (ts >= startOfToday - 30 * day) buckets[3].items.push(s)
    else buckets[4].items.push(s)
  }
  return buckets.filter((g) => g.items.length > 0)
}

/**
 * 渲染用分组：
 * - 搜索时：仅「会话」组（标题匹配），消息命中单独渲染（见模板 message-hits 区）。
 * - 非搜索：置顶组（置顶且未归档）→ 日期组（常规）→ 已归档组（归档会话）。
 */
const groupedSessions = computed<SessionGroup[]>(() => {
  if (isSearching.value) {
    return filteredSessions.value.length > 0
      ? [{ label: '会话', items: filteredSessions.value }]
      : []
  }
  const sorted = sortedSessions.value
  const groups: SessionGroup[] = []
  const pinned = sorted.filter((s) => s.pinned && !s.archived)
  const normal = sorted.filter((s) => !s.pinned && !s.archived)
  const archived = sorted.filter((s) => s.archived)
  if (pinned.length > 0) groups.push({ label: '置顶', items: pinned })
  groups.push(...groupByDate(normal))
  if (archived.length > 0) groups.push({ label: '已归档', items: archived })
  return groups
})

/** 是否无任何搜索命中（会话 + 消息均无）。 */
const noSearchResult = computed(
  () => filteredSessions.value.length === 0 && messageHits.value.length === 0
)

/** 分组折叠状态：label → 是否收起。默认全部展开，用户手动点击分组头切换。 */
const collapsedGroups = ref<Set<string>>(new Set())

function isGroupCollapsed(label: string): boolean {
  return collapsedGroups.value.has(label)
}

function toggleGroup(label: string): void {
  const next = new Set(collapsedGroups.value)
  if (next.has(label)) next.delete(label)
  else next.add(label)
  collapsedGroups.value = next
}

/** 当前会话是否可压缩：存在当前会话且不在压缩中（对话进行中仅静默忽略点击，不改外观）。 */
/** 可压缩：有会话、没在压缩、且本会话没在生成（生成中压缩会被静默忽略，按钮就不该可点）。 */
const canCompress = computed(
  () => !!sessionStore.currentSessionId && !compressing.value && !chatStore.isBusy
)

/** 消息角色展示名。 */
function roleLabel(role: string): string {
  if (role === 'user') return '用户'
  if (role === 'assistant') return '助手'
  if (role === 'toolResult') return '工具'
  return role
}

async function onNew(): Promise<void> {
  await sessionStore.startNewChat()
}

/** 导入会话 JSON（主进程弹选择框、解析并写入新会话，导入后自动进入该会话）。 */
const importing = ref(false)
async function onImport(): Promise<void> {
  if (importing.value) return
  importing.value = true
  try {
    const result = await mainClient.db.importSessionFromJsonFile()
    if (!result) return
    await sessionStore.upsertSession(result.session)
    await sessionStore.select(result.session.id)
    const detail = result.warnings.length > 0 ? `；${result.warnings.join('；')}` : ''
    message.success(`已导入「${result.session.title}」，共 ${result.messageCount} 条消息${detail}`)
  } catch (err) {
    message.error(err instanceof Error ? err.message : String(err))
  } finally {
    importing.value = false
  }
}

async function onSelect(session: Session): Promise<void> {
  // 点击已归档会话：先取消归档再进入（主流产品惯例，归档会话不该停留在已归档组）
  if (session.archived) {
    await sessionStore.setArchived(session.id, false)
  }
  await sessionStore.select(session.id)
}

/**
 * 点击消息搜索结果：切换到所属会话，并加载包含命中消息的窗口、滚动定位 + 高亮。
 * 目标消息就在当前会话当前窗口时，jumpToMessage 仅发定位信号（不重载、不打断流）。
 */
async function onSelectHit(hit: MessageSearchHit): Promise<void> {
  const session = sessionStore.sessions.find((s) => s.id === hit.sessionId)
  if (session) {
    await onSelect(session)
  } else {
    await sessionStore.select(hit.sessionId)
  }
  await chatStore.jumpToMessage(hit.sessionId, hit.messageId)
}

function onMenu(key: string, session: Session): void {
  if (key === 'pin') void sessionStore.setPinned(session.id, !session.pinned)
  else if (key === 'archive') void sessionStore.setArchived(session.id, !session.archived)
  else if (key === 'export-md') void onExport(session, 'markdown')
  else if (key === 'export-json') void onExport(session, 'json')
  else if (key === 'export-html') void onExport(session, 'html')
  else if (key === 'rename') openRename(session)
  else if (key === 'delete') confirmDelete(session)
  else if (key === 'undo-files') confirmUndoFiles(session)
}

/** 导出会话为 Markdown / JSON（主进程弹保存对话框并写文件）。 */
async function onExport(session: Session, format: SessionExportFormat): Promise<void> {
  try {
    const path = await mainClient.db.exportSession(session.id, format)
    if (path) message.success(`已导出到 ${path}`)
  } catch (err) {
    message.error(err instanceof Error ? err.message : String(err))
  }
}

function openRename(session: Session): void {
  renameId.value = session.id
  renameValue.value = session.title
  renameShow.value = true
}

/** 确认重命名：空标题不关闭；返回 false 阻止 NDialog 自动关闭，由 renameShow 手动控制。 */
async function onRenameConfirm(): Promise<boolean> {
  const id = renameId.value
  const title = renameValue.value.trim()
  if (!id || !title) return false
  renameShow.value = false
  await sessionStore.renameSession(id, title)
  return false
}

function confirmDelete(session: Session): void {
  dialog.warning({
    title: '删除会话',
    content: `「${session.title}」删除后不可恢复，确认删除？`,
    positiveText: '删除',
    negativeText: '取消',
    onPositiveClick: async () => {
      await sessionStore.deleteSession(session.id)
    }
  })
}

/**
 * 撤销本会话全部文件改动（会话级 oops）：回退 write_file / edit_file 到会话首次改动前。
 * 生成中的会话拒绝（避免与在途写入竞争）；被外部修改过的文件自动跳过并逐个报告。
 */
function confirmUndoFiles(session: Session): void {
  if (isSessionBusy(session.id)) {
    message.warning('该会话正在生成，请等待完成后再撤销文件改动')
    return
  }
  dialog.warning({
    title: '撤销文件改动',
    content: `将「${session.title}」中 AI 对文件的全部改动回退到会话开始前的内容？已手动修改过的文件会自动跳过。`,
    positiveText: '撤销',
    negativeText: '取消',
    onPositiveClick: async () => {
      try {
        const res = await fileHistoryStore.undoSession(session.id)
        if (res.count > 0) message.success(`已回退 ${res.count} 个文件的改动`)
        else if (res.failures.length === 0) message.info('该会话没有可撤销的文件改动')
        for (const f of res.failures) message.warning(`已跳过 ${f.path}：${f.error}`)
      } catch (err) {
        message.error(err instanceof Error ? err.message : String(err))
      }
    }
  })
}

// 弹窗打开后聚焦输入框并全选，便于直接覆盖原标题
watch(renameShow, async (show) => {
  if (show) {
    await nextTick()
    renameInputRef.value?.focus()
    renameInputRef.value?.select()
  }
})

function goToSettings(): void {
  // 设置页只在独立设置窗口中展示（多工作区窗口共用同一设置窗口，避免各窗口设置分叉）
  void mainClient.window.openSettingsWindow()
}

// ==================== 工作区标识卡片菜单 ====================

/** 菜单图标统一约束尺寸（≈ 文字大小），避免图标远大于文字。 */
function menuIcon(icon: Component): () => VNode {
  return () => h(NIcon, { size: 14 }, { default: () => h(icon) })
}

/**
 * 点击工作区标识弹出的操作菜单：打开文件夹 / 管理工作区 / 复制路径 / 导入会话。
 * 导入会话属低频维护操作，收进菜单而非常驻顶部按钮（避免与「新建对话」争夺视线）。
 */
const wsMenuOptions: DropdownOption[] = [
  { key: 'open-folder', label: '打开文件夹', icon: menuIcon(FolderOpenOutline) },
  { key: 'manage', label: '管理工作区', icon: menuIcon(SettingsOutline) },
  { key: 'copy-path', label: '复制路径', icon: menuIcon(CopyOutline) },
  { key: 'divider-import', type: 'divider' },
  { key: 'import-session', label: '导入会话（JSON）…', icon: menuIcon(DownloadOutline) }
]
/** 菜单弹出的目标工作区（卡片点击时记录；select 时据此执行）。 */
const wsMenuWorkdir = ref<string | null>(null)

/** 记录目标工作区并允许菜单弹出。 */
function onWsMenuShow(show: boolean, workdir: string): void {
  if (show) wsMenuWorkdir.value = workdir
}

async function onWsMenuSelect(key: string): Promise<void> {
  const workdir = wsMenuWorkdir.value
  if (!workdir) return
  if (key === 'open-folder') {
    await mainClient.workspace.openFolder(workdir)
  } else if (key === 'manage') {
    // 打开设置窗口并导航到「工作区」tab（跨窗口经 ui.settingsTab 推送）
    await mainClient.window.openSettingsTab('workspace')
  } else if (key === 'copy-path') {
    await navigator.clipboard.writeText(workdir)
    message.success('路径已复制')
  } else if (key === 'import-session') {
    await onImport()
  }
}

/** 当前会话上下文占用（手动压缩确认弹窗展示用）。 */
interface SessionContextUsage {
  contextWindow: number
  threshold: number
  summaryTokens: number
  activeTokens: number
}

/**
 * 压缩当前会话历史：先查询当前上下文占用，在确认弹窗中展示后由用户确认，
 * 确认后调用主进程压缩，完成后重新加载消息列表。
 */
async function onCompress(): Promise<void> {
  const sessionId = sessionStore.currentSessionId
  // 对话进行中不压缩（按钮外观不变，仅静默忽略点击）
  if (!sessionId || compressing.value || chatStore.isBusy) return
  let usage: SessionContextUsage
  try {
    usage = await mainClient.agent.getSessionContextUsage(sessionId)
  } catch (err) {
    message.error(err instanceof Error ? err.message : String(err))
    return
  }
  const { contextWindow, threshold, summaryTokens, activeTokens } = usage
  const total = summaryTokens + activeTokens
  // 占用百分比：大窗口下占比很小，四舍五入会显示成 0%，<10% 时保留小数
  const pct = contextWindow > 0 ? (total / contextWindow) * 100 : null
  const percentText =
    pct === null
      ? null
      : pct >= 10
        ? `${Math.round(pct)}%`
        : pct >= 1
          ? `${Math.round(pct * 10) / 10}%`
          : `${Math.round(pct * 100) / 100}%`
  dialog.warning({
    title: '压缩会话历史',
    content: () =>
      h(
        'div',
        { style: 'line-height: 1.8' },
        [
          percentText === null
            ? '当前模型未配置上下文窗口，无法估算占用。'
            : `当前上下文已占用约 ${percentText}（自动压缩阈值 ${threshold}%，超过即自动压缩）`,
          `摘要 ${formatTokens(summaryTokens)} tokens · 活跃消息 ${formatTokens(activeTokens)} tokens` +
            (contextWindow > 0 ? `（模型窗口 ${formatContextWindow(contextWindow)}）` : ''),
          '压缩后较早历史将合并为摘要，仅保留最近若干条消息，不可恢复。'
        ].map((line) => h('div', null, line))
      ),
    positiveText: '压缩',
    negativeText: '取消',
    onPositiveClick: () => {
      // 同步返回，弹窗随即关闭；压缩在后台进行，结果用 toast 反馈。
      // 之前 await 在 onPositiveClick 里会让弹窗长时间挂起且无 loading，用户重复点击
      // 导致同一会话被并发压缩，后写入方乐观锁报「版本号不匹配」。
      void runCompress(sessionId)
    }
  })
}

/**
 * 后台执行压缩：结果用 toast 反馈，完成后重新加载消息列表。
 * compressing.value 防重入：压缩进行中再次点「压缩」按钮会被 onCompress 忽略。
 */
async function runCompress(sessionId: string): Promise<void> {
  if (compressing.value) return
  compressing.value = true
  try {
    const result = await mainClient.agent.compressSession(sessionId)
    if (!result.compressed) {
      // 无新增可压缩内容：非错误，普通提示即可
      message.info(result.reason ?? '暂无需要压缩的内容')
      return
    }
    // 压缩后 main 会驱逐 Agent 实例；重新加载会话消息以反映压缩后的列表
    await chatStore.loadSession(sessionId)
    message.success('已压缩历史')
  } catch (err) {
    message.error(err instanceof Error ? err.message : String(err))
  } finally {
    compressing.value = false
  }
}

/** 会话是否正在后台生成（侧边栏状态指示）。 */
function isSessionBusy(id: string): boolean {
  return !!chatStore.sessionState(id)?.isBusy
}

/** 会话上一轮是否失败（非生成中，侧边栏红点指示）。 */
function isSessionFailed(id: string): boolean {
  const st = chatStore.sessionState(id)
  return !!st && !st.isBusy && st.lastTurnFailed
}

/**
 * 会话是否有待用户处理的操作（危险工具确认 / 计划审批 / 澄清问题）。
 * 后台会话触发这类交互时 Agent 会阻塞等待，侧边栏用闪烁点提示，提醒切过去处理。
 * 统一走 useInteractionStore 队列（计划进度属展示用途，不计入等待）。
 */
function isSessionWaiting(id: string): boolean {
  return useInteractionStore().pendingForSession(id).length > 0
}
</script>

<template>
  <aside class="sidebar">
    <!-- 工作区标识：区分当前窗口所属工作区（会话按工作区隔离）；点击弹操作菜单 -->
    <NDropdown
      :options="wsMenuOptions"
      trigger="click"
      placement="bottom-start"
      @select="onWsMenuSelect"
      @update:show="(show: boolean) => onWsMenuShow(show, windowStore.state.workdir ?? '')"
    >
      <div
        class="sidebar__workspace"
        :title="`${windowStore.state.workspaceName ?? ''}\n${windowStore.state.workdir ?? ''}`"
      >
        <NIcon :size="15" class="sidebar__workspace-icon"><FolderOpenOutline /></NIcon>
        <div class="sidebar__workspace-info">
          <span class="sidebar__workspace-name">{{
            windowStore.state.workspaceName ?? '工作区'
          }}</span>
          <span class="sidebar__workspace-path">{{ windowStore.state.workdir }}</span>
        </div>
        <NIcon :size="12" class="sidebar__workspace-arrow"><ChevronDownOutline /></NIcon>
      </div>
    </NDropdown>

    <!-- 顶部：搜索 + 新建对话 -->
    <div class="sidebar__top">
      <NInput
        v-model:value="query"
        class="sidebar__search"
        size="small"
        placeholder="搜索会话或消息"
        :input-props="{ autocomplete: 'off' }"
        clearable
      >
        <template #prefix>
          <NIcon :size="14" class="sidebar__search-icon"><SearchOutline /></NIcon>
        </template>
      </NInput>
      <NButton class="sidebar__new" type="primary" secondary size="small" @click="onNew">
        <template #icon>
          <NIcon><AddOutline /></NIcon>
        </template>
        新建对话
      </NButton>
    </div>

    <NScrollbar class="sidebar__list" :content-style="{ padding: '4px 8px 10px' }">
      <!-- 搜索模式：消息全文命中 -->
      <div v-if="isSearching && messageHits.length > 0" class="sidebar__group">
        <div class="sidebar__group-label">消息</div>
        <div
          v-for="hit in messageHits"
          :key="hit.messageId"
          class="search-hit"
          @click="onSelectHit(hit)"
        >
          <div class="search-hit__title">
            <NIcon :size="13" class="search-hit__icon"><ChatbubbleEllipsesOutline /></NIcon>
            <span class="search-hit__name">{{ hit.sessionTitle }}</span>
            <span class="search-hit__role">{{ roleLabel(hit.role) }}</span>
          </div>
          <div class="search-hit__snippet">{{ hit.snippet }}</div>
        </div>
      </div>

      <div v-for="group in groupedSessions" :key="group.label" class="sidebar__group">
        <div
          class="sidebar__group-label sidebar__group-label--toggle"
          :title="isGroupCollapsed(group.label) ? '展开' : '收起'"
          @click="toggleGroup(group.label)"
        >
          <NIcon :size="12" class="sidebar__group-chevron">
            <ChevronDownOutline v-if="!isGroupCollapsed(group.label)" />
            <ChevronForwardOutline v-else />
          </NIcon>
          <span>{{ group.label }}</span>
        </div>
        <template v-if="!isGroupCollapsed(group.label)">
          <SessionItem
            v-for="session in group.items"
            :key="session.id"
            :session="session"
            :active="session.id === sessionStore.currentSessionId"
            :busy="isSessionBusy(session.id)"
            :failed="isSessionFailed(session.id)"
            :waiting="isSessionWaiting(session.id)"
            @select="onSelect(session)"
            @action="(key: string) => onMenu(key, session)"
          />
        </template>
      </div>

      <!-- 分页哨兵：滚动到底部自动加载更多（常驻渲染，搜索模式下不触发加载） -->
      <div ref="sentinelRef" class="sidebar__sentinel">
        <span v-if="sessionStore.loadingMore" class="sidebar__sentinel-tip">加载更多会话...</span>
      </div>

      <div
        v-if="filteredSessions.length === 0 && (!isSearching || messageHits.length === 0)"
        class="sidebar__empty"
      >
        {{ isSearching ? (noSearchResult ? '未找到相关会话或消息' : '无匹配会话') : '无会话' }}
      </div>
    </NScrollbar>

    <!-- 后台命令面板：全局展示运行中的后台命令（与当前会话无关） -->
    <BackgroundSessionsPanel />

    <!-- 底部工具条：左「状态」（上下文占用，低频但需要随时可见）、右「操作」分组。
         过去四个等权圆钮挤在左侧，形态不一（圆环 vs 图标）也没有分组，视觉上是散落的点 -->
    <div class="sidebar__footer">
      <ContextRingButton :disabled="!canCompress" @compress="onCompress" />
      <div class="sidebar__footer-actions">
        <NButton
          quaternary
          circle
          size="small"
          class="sidebar__foot-btn"
          :title="themeStore.isDark ? '切换到浅色' : '切换到深色'"
          @click="themeStore.toggle()"
        >
          <template #icon>
            <NIcon><SunnyOutline v-if="themeStore.isDark" /><MoonOutline v-else /></NIcon>
          </template>
        </NButton>
        <NButton
          quaternary
          circle
          size="small"
          class="sidebar__foot-btn"
          title="设置"
          @click="goToSettings"
        >
          <template #icon>
            <NIcon><SettingsOutline /></NIcon>
          </template>
        </NButton>
        <NButton
          quaternary
          circle
          size="small"
          class="sidebar__foot-btn"
          title="收起侧栏（Cmd/Ctrl+B）"
          @click="emit('collapse')"
        >
          <template #icon>
            <NIcon class="icon--match-ionicons"><LayoutSidebar /></NIcon>
          </template>
        </NButton>
      </div>
    </div>

    <!-- 重命名弹窗：NModal preset="dialog" 自带 teleport 到 body + 居中遮罩 -->
    <NModal
      v-model:show="renameShow"
      preset="dialog"
      title="重命名会话"
      :show-icon="false"
      positive-text="保存"
      negative-text="取消"
      @positive-click="onRenameConfirm"
    >
      <NInput
        ref="renameInputRef"
        v-model:value="renameValue"
        placeholder="输入会话标题"
        maxlength="60"
        @keydown.enter="onRenameConfirm"
      />
    </NModal>
  </aside>
</template>

<style scoped>
.sidebar {
  width: 100%;
  flex-shrink: 0;
  background: var(--bg-soft);
  border-right: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
}
.sidebar__workspace {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  margin: 8px 10px 4px;
  border: 1px solid var(--border);
  border-radius: var(--radius-md);
  background: var(--bg);
  box-shadow: var(--shadow-sm);
  cursor: pointer;
  transition:
    background var(--dur-fast) var(--ease-standard),
    border-color var(--dur-fast) var(--ease-standard);
}
.sidebar__workspace:hover {
  background: var(--hover-bg);
  border-color: color-mix(in srgb, var(--primary) 22%, var(--border));
}
.sidebar__workspace-icon {
  color: var(--primary);
  flex-shrink: 0;
}
.sidebar__workspace-info {
  min-width: 0;
  flex: 1;
  display: flex;
  flex-direction: column;
  gap: 1px;
}
.sidebar__workspace-name {
  font-size: var(--text-md);
  font-weight: 600;
  color: var(--text-1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sidebar__workspace-path {
  font-size: var(--text-xs);
  color: var(--text-3);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: 'SF Mono', 'Fira Code', ui-monospace, monospace;
}
.sidebar__workspace-arrow {
  color: var(--text-3);
  flex-shrink: 0;
}
.sidebar__top {
  padding: 8px 12px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.sidebar__new {
  width: 100%;
  justify-content: flex-start;
  font-weight: 600;
  --n-height: 34px;
}
.sidebar__search-icon {
  color: var(--text-3);
}
.sidebar__list {
  flex: 1;
  min-height: 0;
}
.sidebar__group-label {
  font-size: var(--text-xs);
  font-weight: 600;
  color: var(--text-3);
  padding: 12px 12px 6px;
  letter-spacing: 0.04em;
}
/* 可折叠分组头：chevron + 名称，点击切换展开/收起 */
.sidebar__group-label--toggle {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 10px 12px 4px;
  cursor: pointer;
  user-select: none;
}
.sidebar__group-label--toggle:hover {
  color: var(--text-1);
}
.sidebar__group-chevron {
  color: var(--text-3);
  flex-shrink: 0;
  transition: color 0.15s;
}
.sidebar__empty {
  text-align: center;
  color: var(--text-3);
  font-size: 13px;
  padding: 24px 0;
}
.sidebar__sentinel {
  padding: 8px 0;
  text-align: center;
}
.sidebar__sentinel-tip {
  font-size: 12px;
  color: var(--text-3);
}
.sidebar__footer {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  padding: 8px 10px;
  border-top: 1px solid var(--border);
  /* 底栏是固定操作区：窗口极矮时不能被会话列表挤没（父级 overflow:hidden 会直接切掉按钮） */
  flex-shrink: 0;
}
/* 操作分组：三个图标按钮成一簇，间距收到 1px（hover 底色连成一条），
   与左侧上下文状态位拉开距离 */
.sidebar__footer-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}
.sidebar__foot-btn {
  --n-size: 30px;
}

/* ===== 消息搜索结果项 ===== */
.search-hit {
  padding: 7px 10px;
  border-radius: var(--radius);
  cursor: pointer;
  transition: background 0.1s ease;
}
.search-hit:hover {
  background: var(--hover-bg);
}
.search-hit__title {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.search-hit__icon {
  color: var(--text-3);
  flex-shrink: 0;
}
.search-hit__name {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-1);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex: 1;
  min-width: 0;
}
.search-hit__role {
  font-size: 10px;
  color: var(--text-3);
  background: var(--bg-mute);
  border-radius: 4px;
  padding: 1px 5px;
  flex-shrink: 0;
}
.search-hit__snippet {
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-2);
  margin-top: 3px;
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
  word-break: break-all;
}
</style>
