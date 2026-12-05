<script setup lang="ts">
// 设置窗口左侧栏 + 内容路由出口。
// 顶部 Provider 由 settings/App.vue 提供；本布局承载常驻导航，激活 tab 渲染进
// <router-view>（懒加载子路由，见 router/index.ts）。tab 合法性/持久化/跨窗口跳转在此收敛。
import { computed, nextTick, onMounted, onUnmounted, watch } from 'vue'
import type { Component } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { NIcon, NScrollbar } from 'naive-ui'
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
  TimeOutline,
  InformationCircleOutline
} from '@vicons/ionicons5'
import { useSettingsStore } from '@renderer/store/useSettingsStore'
import { useModelConfigsStore } from '@renderer/store/useModelConfigsStore'
import { SETTINGS_TAB_EVENT, SETTING_FOCUS_EVENT } from '@renderer/service/ui-service'
import { mainClient } from '@renderer/utils/main-client'
import { SETTING_SETTINGS_TAB, SETTINGS_TAB_KEYS, type SettingsTabKey } from '@shared/app-config'

const route = useRoute()
const router = useRouter()
const settings = useSettingsStore()
const modelConfigs = useModelConfigsStore()

/** 左侧导航分类（key 与 SettingsTabKey / 子路由名对齐）。 */
const navItems: { key: SettingsTabKey; label: string; icon: Component }[] = [
  { key: 'general', label: '通用', icon: OptionsOutline },
  { key: 'workspace', label: '工作区', icon: LayersOutline },
  { key: 'models', label: '模型', icon: CubeOutline },
  { key: 'usage', label: '用量', icon: StatsChartOutline },
  { key: 'tools', label: '工具', icon: BuildOutline },
  { key: 'skills', label: '技能', icon: ExtensionPuzzleOutline },
  { key: 'sandbox', label: '沙箱', icon: LockClosedOutline },
  { key: 'memory', label: '长期记忆', icon: BookOutline },
  { key: 'knowledge', label: '知识库', icon: LibraryOutline },
  { key: 'mcp', label: 'MCP', icon: GitNetworkOutline },
  { key: 'voice', label: '语音', icon: MicOutline },
  { key: 'schedule', label: '定时任务', icon: TimeOutline },
  { key: 'data', label: '数据与诊断', icon: FolderOpenOutline },
  { key: 'about', label: '关于', icon: InformationCircleOutline }
]

/** 由当前路由末段推导激活分类（非法/未匹配回退 general，保证高亮与持久化一致）。 */
const activeKey = computed<SettingsTabKey>(() => {
  const seg = route.path.split('/').pop() ?? ''
  return SETTINGS_TAB_KEYS.includes(seg as SettingsTabKey) ? (seg as SettingsTabKey) : 'general'
})

function goTab(key: SettingsTabKey): void {
  void router.push({ name: `settings-${key}` })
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
 * 聚焦某个设置输入框：目标控件用 `data-setting-key="<settings 键>"` 标记。
 *
 * 两个坑（都踩过）：
 * 1. 目标 tab 是懒加载的，控件可能还没渲染 → 缺控件就每 400ms 重试，最多 5 秒；
 * 2. 必须先 focus 再 scrollIntoView：反过来时平滑滚动会让 Naive Input 重绘并丢焦点；
 *    重绘也可能稍后发生，所以聚焦后再确认一次，丢了就重试。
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
  const tab = (e as CustomEvent<string>).detail
  if (navItems.some((i) => i.key === tab)) {
    goTab(tab as SettingsTabKey)
  }
}
</script>

<template>
  <div class="settings-view">
    <!-- 左侧分类导航（常驻，切换不重载） -->
    <aside class="settings-nav">
      <div class="settings-nav__head">
        <h1 class="settings-nav__title">设置</h1>
      </div>

      <nav class="settings-nav__list">
        <div
          v-for="item in navItems"
          :key="item.key"
          class="settings-nav__item"
          :class="{ 'settings-nav__item--active': activeKey === item.key }"
          :title="item.label"
          @click="goTab(item.key)"
        >
          <NIcon :size="16" class="settings-nav__icon"><component :is="item.icon" /></NIcon>
          <span>{{ item.label }}</span>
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
.settings-nav__list {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 8px;
  overflow-y: auto;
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
