<script setup lang="ts">
// 设置窗口左侧栏 + 内容路由出口。
// 顶部 Provider 由 settings/App.vue 提供；本布局承载常驻导航，激活 tab 渲染进
// <router-view>（懒加载子路由，见 router/index.ts）。tab 合法性/持久化/跨窗口跳转在此收敛。
import { computed, nextTick, ref, onMounted, onUnmounted, watch } from 'vue'
import type { Component } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NIcon, NInput, NScrollbar } from 'naive-ui'
import {
  OptionsOutline,
  CubeOutline,
  BuildOutline,
  ExtensionPuzzleOutline,
  GitNetworkOutline,
  FolderOpenOutline,
  StatsChartOutline,
  BookOutline,
  LibraryOutline,
  LayersOutline,
  LockClosedOutline,
  MicOutline,
  SearchOutline,
  TimeOutline,
  InformationCircleOutline
} from '@vicons/ionicons5'
import { useSettingsStore } from '@renderer/store/useSettingsStore'
import { useModelConfigsStore } from '@renderer/store/useModelConfigsStore'
import { SETTINGS_TAB_EVENT, SETTING_FOCUS_EVENT } from '@renderer/service/ui-service'
import { mainClient } from '@renderer/utils/main-client'
import {
  SETTING_SETTINGS_TAB,
  SETTINGS_NAV_GROUPS,
  SETTINGS_TAB_LABELS,
  resolveSettingsNav,
  type SettingsTabKey
} from '@shared/app-config'
import { searchSettings, type SettingsSearchEntry } from '@shared/settings-search'

const route = useRoute()
const router = useRouter()
const settings = useSettingsStore()
const modelConfigs = useModelConfigsStore()

/** 每个 tab 的图标（label 在 shared 里与搜索共用一份，见 SETTINGS_TAB_LABELS）。 */
const TAB_ICONS: Record<SettingsTabKey, Component> = {
  general: OptionsOutline,
  workspace: LayersOutline,
  models: CubeOutline,
  usage: StatsChartOutline,
  tools: BuildOutline,
  skills: ExtensionPuzzleOutline,
  sandbox: LockClosedOutline,
  memory: BookOutline,
  knowledge: LibraryOutline,
  mcp: GitNetworkOutline,
  voice: MicOutline,
  schedule: TimeOutline,
  data: FolderOpenOutline,
  about: InformationCircleOutline
}

/** 左栏分组（结构来自 shared，渲染只补图标）。 */
const navGroups = computed(() =>
  SETTINGS_NAV_GROUPS.map((group) => ({
    key: group.key,
    label: group.label,
    items: group.tabs.map((key) => ({ key, label: SETTINGS_TAB_LABELS[key], icon: TAB_ICONS[key] }))
  }))
)

/** 由当前路由末段推导激活分类（非法/未匹配回退 general，保证高亮与持久化一致）。 */
const activeKey = computed<SettingsTabKey>(() => {
  const seg = route.path.split('/').pop() ?? ''
  return resolveSettingsNav(seg)?.tab ?? 'general'
})

function goTab(key: SettingsTabKey, section?: string): void {
  void router.push({ name: `settings-${key}`, query: section ? { section } : {} })
}

// ==================== 设置项搜索 ====================

/** 搜索词：空则不出面板（不把整张索引倒出来）。 */
const query = ref('')
const results = computed(() => searchSettings(query.value))
/** 键盘选中的结果下标（鼠标 hover 同步）。 */
const activeIndex = ref(0)

watch(query, () => {
  activeIndex.value = 0
})

/**
 * 打开一条结果：先切页（目标视图可能是懒加载的），再按 settingKey 聚焦。
 * 聚焦函数自带重试，能等到 chunk 渲染完再定位——所以两步都同步调用即可。
 */
function openResult(entry: SettingsSearchEntry): void {
  goTab(entry.tab, entry.section)
  query.value = ''
  if (entry.settingKey) focusSettingByKey(entry.settingKey)
}

/** ↑↓ 选择、Enter 打开、Esc 清空（不关窗口）。 */
function onSearchKeydown(e: KeyboardEvent): void {
  const list = results.value
  if (e.key === 'ArrowDown' && list.length) {
    e.preventDefault()
    activeIndex.value = (activeIndex.value + 1) % list.length
  } else if (e.key === 'ArrowUp' && list.length) {
    e.preventDefault()
    activeIndex.value = (activeIndex.value - 1 + list.length) % list.length
  } else if (e.key === 'Enter') {
    const target = list[activeIndex.value]
    if (target) openResult(target)
  } else if (e.key === 'Escape') {
    query.value = ''
  }
}

/**
 * 搜索结果里的「所在页」用短名：面板只有 ~180px 宽，写全称会把标题挤成省略号。
 * 人的目标本来就是「去哪一页」，短名足够，全称留给导航与搜索框提示。
 */
const SHORT_TAB_LABELS: Record<SettingsTabKey, string> = {
  general: '通用',
  workspace: '工作区',
  models: '模型',
  usage: '用量',
  tools: '工具',
  skills: '技能',
  sandbox: '沙箱',
  memory: '记忆',
  knowledge: '知识库',
  mcp: 'MCP',
  voice: '语音',
  schedule: '定时',
  data: '数据',
  about: '关于'
}

/** 结果条目「所在页」：工具页要带分段名，否则用户不知道落到哪一段。 */
function whereOf(entry: SettingsSearchEntry): string {
  const base = SHORT_TAB_LABELS[entry.tab]
  if (!entry.section) return base
  return `${base} · ${entry.section === 'skills' ? '技能' : 'MCP'}`
}

// 导航到合法 tab 时持久化：打开设置窗口时恢复上次位置（跨窗口导航的配置载体）
watch(
  activeKey,
  (tab) => {
    void mainClient.db.setSetting(SETTING_SETTINGS_TAB, tab)
  },
  { immediate: true }
)

onMounted(async () => {
  // 共享引导：设置 + 模型配置（各 Panel 进入对应 tab 时才挂载、自行加载其余数据）
  await Promise.all([settings.loadSettings(), modelConfigs.load()])
  // 跨窗口 tab 导航（工作区窗口「管理工作区」入口经 ui.settingsTab 推送，窗口已打开时实时切换）
  window.addEventListener(SETTINGS_TAB_EVENT, onSettingsTabEvent)
  // Agent 把用户带到具体输入框（如 API Key）：等 tab 渲染完后聚焦
  window.addEventListener(SETTING_FOCUS_EVENT, onFocusSettingEvent)
  // Agent 让用户去填密钥时 main 会落一个待聚焦键：挂载后自取（事件可能早于挂载而丢失）
  const pendingFocus = await mainClient.window.consumeSettingFocus()
  if (pendingFocus) focusSettingByKey(pendingFocus)
})

onUnmounted(() => {
  window.removeEventListener(SETTINGS_TAB_EVENT, onSettingsTabEvent)
  window.removeEventListener(SETTING_FOCUS_EVENT, onFocusSettingEvent)
})

/** 处理跨窗口 tab 导航：切到合法 tab，非法值忽略。 */
/**
 * 聚焦某个设置项：目标用 `data-setting-key="<settings 键>"` 标记。
 *
 * 三件事要处理：
 * 1. 目标 tab 是懒加载的，控件可能还没渲染 → 缺控件就每 400ms 重试，最多 5 秒；
 * 2. 必须先 focus 再 scrollIntoView：反过来时平滑滚动会让 Naive Input 重绘并丢焦点，
 *    重绘也可能稍后发生，所以聚焦后再确认一次，丢了就重试；
 * 3. 目标可能根本没有输入框（开关 / 卡片）——那就只滚到可见并高亮一下，
 *    不要对着不可聚焦的 div 重试 12 次。
 */
function focusSettingByKey(key: string): void {
  // 注意顺序：不能写成一条逗号选择器 —— querySelector 按**文档顺序**取第一个，
  // 而 wrapper div 在内部 input 之前，会选中不可聚焦的外层导致 focus() 静默失败。
  const findTarget = (): HTMLElement | null =>
    document.querySelector<HTMLElement>(`[data-setting-key="${key}"] input`) ??
    document.querySelector<HTMLElement>(`[data-setting-key="${key}"] textarea`) ??
    document.querySelector<HTMLElement>(`[data-setting-key="${key}"]`)
  let attempts = 0
  const retry = (): void => {
    if (++attempts > 12) return
    setTimeout(tryFocus, 400)
  }
  const tryFocus = (): void => {
    const el = findTarget()
    if (!el) {
      retry()
      return
    }
    const focusable =
      el.matches('input, textarea, select, [contenteditable="true"], [tabindex]') ||
      el.tabIndex >= 0
    if (!focusable) {
      // 开关之类没有输入框：滚到视野中间并闪一下高亮，足够让人看到位置
      el.scrollIntoView({ block: 'center' })
      el.classList.add('setting-focus-flash')
      setTimeout(() => el.classList.remove('setting-focus-flash'), 1600)
      return
    }
    // 用即时滚动：smooth 滚动期间 Naive Input 会重绘，焦点被吃掉后重试也会反复失败
    el.focus()
    el.scrollIntoView({ block: 'center' })
    setTimeout(() => {
      if (document.activeElement !== el) retry()
    }, 350)
  }
  void nextTick(tryFocus)
}

/** 跨窗口事件：设置窗口已打开时的即时聚焦。 */
function onFocusSettingEvent(e: Event): void {
  const key = (e as CustomEvent<string>).detail
  if (key) focusSettingByKey(key)
}

function onSettingsTabEvent(e: Event): void {
  const target = resolveSettingsNav((e as CustomEvent<string>).detail ?? '')
  if (target) goTab(target.tab, target.section)
}
</script>

<template>
  <div class="settings-view">
    <!-- 左侧分类导航（常驻，切换不重载） -->
    <aside class="settings-nav">
      <div class="settings-nav__head">
        <h1 class="settings-nav__title">设置</h1>
      </div>

      <div class="settings-nav__search">
        <NInput
          v-model:value="query"
          size="small"
          placeholder="搜索设置"
          clearable
          @keydown="onSearchKeydown"
        >
          <template #prefix>
            <NIcon :size="14" class="settings-nav__search-icon"><SearchOutline /></NIcon>
          </template>
        </NInput>
        <div v-if="query.trim()" class="search-panel">
          <div v-if="results.length === 0" class="search-panel__empty">
            没有匹配「{{ query.trim() }}」的设置
          </div>
          <div
            v-for="(entry, i) in results"
            :key="entry.id"
            class="search-panel__item"
            :class="{ 'search-panel__item--active': i === activeIndex }"
            @mouseenter="activeIndex = i"
            @click="openResult(entry)"
          >
            <span class="search-panel__title">{{ entry.title }}</span>
            <span class="search-panel__where">{{ whereOf(entry) }}</span>
          </div>
        </div>
      </div>

      <nav class="settings-nav__list">
        <div v-for="group in navGroups" :key="group.key" class="settings-nav__group">
          <div class="settings-nav__group-label">{{ group.label }}</div>
          <div
            v-for="item in group.items"
            :key="item.key"
            class="settings-nav__item"
            :class="{ 'settings-nav__item--active': activeKey === item.key }"
            :title="item.label"
            @click="goTab(item.key)"
          >
            <NIcon :size="16" class="settings-nav__icon"><component :is="item.icon" /></NIcon>
            <span>{{ item.label }}</span>
          </div>
        </div>
      </nav>
    </aside>

    <!-- 右侧内容区：懒加载子路由在此渲染（仅当前 tab 的 chunk） -->
    <NScrollbar class="settings-content">
      <div class="settings-content__inner">
        <router-view />
      </div>
    </NScrollbar>
  </div>
</template>

<style scoped>
/* 整体：左侧导航 + 右侧内容（独立 Vue 前端，自身撑满窗口） */
.settings-view {
  height: 100vh;
  width: 100vw;
  min-width: 0;
  display: flex;
}

/* ===== 左侧导航 ===== */
.settings-nav {
  width: 200px;
  flex-shrink: 0;
  border-right: 1px solid var(--border);
  background: var(--bg-soft);
  display: flex;
  flex-direction: column;
  height: 100%;
}
.settings-nav__head {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 16px 16px 10px;
  cursor: pointer;
}
.settings-nav__title {
  margin: 0;
  font-size: 20px;
  font-weight: 600;
  color: var(--text-1);
}

/* ===== 搜索 ===== */
.settings-nav__search {
  position: relative;
  padding: 0 12px 8px;
}
.settings-nav__search-icon {
  color: var(--text-3);
}
/* 结果浮在导航之上：不挤动下方列表，出现在输入框正下方 */
.search-panel {
  position: absolute;
  left: 8px;
  right: 8px;
  top: 36px;
  z-index: 20;
  padding: 4px;
  max-height: 320px;
  overflow-y: auto;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg);
}
.search-panel__empty {
  padding: 10px 8px;
  font-size: 12px;
  color: var(--text-3);
}
.search-panel__item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 6px 8px;
  border-radius: 6px;
  cursor: pointer;
}
.search-panel__item--active {
  background: var(--hover-bg);
}
.search-panel__title {
  min-width: 0;
  font-size: 13px;
  line-height: 1.35;
  color: var(--text-1);
  /* 面板窄：长标题换行到两行，比截断成省略号好认 */
  display: -webkit-box;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.search-panel__where {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--text-3);
}
.settings-nav__list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px;
  overflow-y: auto;
}
/* 分组：标签是「路标」而不是可点项，所以更小、更淡、不参与 hover 反馈 */
.settings-nav__group {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.settings-nav__group + .settings-nav__group {
  margin-top: 10px;
}
.settings-nav__group-label {
  padding: 4px 12px 2px;
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.04em;
  color: var(--text-3);
  user-select: none;
}
.settings-nav__item {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 12px;
  border-radius: var(--radius);
  font-size: 13px;
  color: var(--text-2);
  cursor: pointer;
  user-select: none;
  transition:
    background 0.12s ease,
    color 0.12s ease;
}
.settings-nav__item:hover {
  background: var(--hover-bg);
  color: var(--text-1);
}
.settings-nav__item--active {
  background: var(--primary-soft);
  color: var(--primary-pressed);
  font-weight: 600;
}
.settings-nav__icon {
  flex-shrink: 0;
}

/* ===== 右侧内容 ===== */
.settings-content {
  flex: 1;
  min-width: 0;
}
.settings-content__inner {
  max-width: 720px;
  margin: 0 auto;
  padding: 24px 40px 40px;
}

/* 搜索命中后的落点高亮：目标在各 tab 子组件里，故用 :global 让本 scope 之外的节点也命中 */
:global(.setting-focus-flash) {
  outline: 2px solid var(--primary);
  outline-offset: 2px;
  border-radius: var(--radius);
}

/* 窄窗口：导航折成 56px 图标栏，给内容让宽度（标题与文字标签隐藏，hover 仍有 title） */
@media (max-width: 900px) {
  .settings-nav {
    width: 56px;
  }
  .settings-nav__head {
    justify-content: center;
    padding: 16px 8px 10px;
  }
  .settings-nav__title {
    display: none;
  }
  .settings-nav__list {
    padding: 8px 6px;
  }
  /* 图标栏没有横向空间放输入框：搜索只在宽布局提供 */
  .settings-nav__search {
    display: none;
  }
  /* 图标栏模式放不下组名：用分隔线表达分组，比挤一行灰字清楚 */
  .settings-nav__group-label {
    display: none;
  }
  .settings-nav__group + .settings-nav__group {
    margin-top: 6px;
    padding-top: 6px;
    border-top: 1px solid var(--border);
  }
  .settings-nav__item {
    justify-content: center;
    padding: 9px 0;
  }
  .settings-nav__item > span {
    display: none;
  }
  .settings-content__inner {
    padding: 20px 24px 32px;
  }
}
</style>
