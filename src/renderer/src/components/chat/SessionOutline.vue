<script setup lang="ts">
/**
 * 会话提问导航（右侧浮层）。
 *
 * 对齐 DeepSeek 网页端的「右侧提问索引」：把本会话里用户提过的每个问题按序列出，
 * 点击即可跳到对应消息；滚动时自动高亮当前阅读位置。
 *
 * 与普通目录的区别是它同时承担「滚动位置指示」：收起态是一条极窄的竖向轨道 + 滑块，
 * 展开态才是问题清单。这样可以常驻而不遮挡正文。
 */
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { NIcon } from 'naive-ui'
import { ChevronBackOutline, ListOutline } from '@vicons/ionicons5'
import type { OutlineItem } from './processTypes'

const props = defineProps<{
  items: OutlineItem[]
  /** 当前视口顶部所在的提问（由 MessageList 按滚动位置算出） */
  activeMid: number | null
}>()
const emit = defineEmits<{ jump: [mid: number] }>()

/** 收起状态跨会话记忆。默认收起为刻度条：
 *  常驻展开的 184px 卡片在多数窗口下会压住正文右边缘（消息区最大 992px，余量不够），
 *  收起态既保留「有几段、读到哪」的信息，又不遮挡；悬停即刻展开全文。 */
const COLLAPSED_KEY = 'chat.outline.collapsed'
const collapsed = ref(localStorage.getItem(COLLAPSED_KEY) !== '0')
/** 收起态下鼠标悬停的临时展开（不改持久状态） */
const hovering = ref(false)

function toggleCollapsed(): void {
  collapsed.value = !collapsed.value
  localStorage.setItem(COLLAPSED_KEY, collapsed.value ? '1' : '0')
}

const listEl = ref<HTMLElement | null>(null)
/** 当前项随阅读位置移动时把列表滚到可见处（不抢焦点、只滚最近距离）。 */
watch(
  () => props.activeMid,
  async () => {
    if (collapsed.value && !hovering.value) return
    await nextTick()
    const list = listEl.value
    const active = list?.querySelector<HTMLElement>('.outline__item--active')
    active?.scrollIntoView({ block: 'nearest' })
  }
)

function onJump(mid: number): void {
  emit('jump', mid)
  // 收起态下点完就还原窄条（悬停展开是临时的）
  if (collapsed.value) hovering.value = false
}

onBeforeUnmount(() => {
  hovering.value = false
})
</script>

<template>
  <div
    class="outline"
    :class="{ 'outline--collapsed': collapsed, 'outline--preview': collapsed && hovering }"
    @mouseenter="hovering = true"
    @mouseleave="hovering = false"
  >
    <!-- 收起态：竖向刻度（一个提问 = 一道刻度），当前项加粗高亮。
         比"细线 + 滑块"更能说明「这里有几段对话、现在读第几段」，也更容易命中 -->
    <button
      v-if="collapsed"
      type="button"
      class="outline__strip"
      title="展开提问导航"
      @click="toggleCollapsed"
    >
      <span class="outline__strip-rail">
        <span
          v-for="it in items"
          :key="it.mid"
          class="outline__tick"
          :class="{ 'outline__tick--active': it.mid === activeMid }"
        />
      </span>
    </button>

    <div class="outline__panel">
      <div class="outline__head">
        <NIcon :size="12" class="outline__head-icon"><ListOutline /></NIcon>
        <span class="outline__title">提问导航</span>
        <span class="outline__count">{{ items.length }}</span>
        <button
          type="button"
          class="outline__collapse"
          :title="collapsed ? '固定展开' : '收起为窄条'"
          @click="toggleCollapsed"
        >
          <NIcon :size="13"><ChevronBackOutline /></NIcon>
        </button>
      </div>
      <div ref="listEl" class="outline__list">
        <button
          v-for="(it, i) in items"
          :key="it.mid"
          type="button"
          class="outline__item"
          :class="{ 'outline__item--active': it.mid === activeMid }"
          :title="it.text"
          @click="onJump(it.mid)"
        >
          <span class="outline__idx">{{ i + 1 }}</span>
          <span class="outline__text">{{ it.text }}</span>
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 浮层挂在消息滚动区外层（position: relative）内，垂直居中贴右边缘。
   右侧留 8px：让出 NScrollbar 的滚动条轨道（贴在最右 4px），窄条不压在上面 */
.outline {
  position: absolute;
  right: 8px;
  top: 50%;
  transform: translateY(-50%);
  z-index: 6;
  display: flex;
  align-items: center;
  justify-content: flex-end;
}

/* ===== 展开态：窄卡片，毛玻璃底，不阻断正文阅读 ===== */
.outline__panel {
  width: 184px;
  max-height: min(56vh, 420px);
  display: flex;
  flex-direction: column;
  border: 1px solid var(--border);
  border-radius: 10px;
  /* 底色做实：半透明会让正文从卡片里透出来，两层文字叠在一起反而更难读 */
  background: color-mix(in srgb, var(--bg) 96%, transparent);
  backdrop-filter: blur(18px) saturate(1.1);
  box-shadow: 0 10px 28px rgba(0, 0, 0, 0.07);
  overflow: hidden;
  transition:
    opacity 0.16s ease,
    transform 0.16s ease;
}
.outline--collapsed .outline__panel {
  position: absolute;
  right: 22px;
  top: 50%;
  opacity: 0;
  transform: translate(8px, -50%);
  pointer-events: none;
}
.outline--collapsed.outline--preview .outline__panel {
  opacity: 1;
  transform: translate(0, -50%);
  pointer-events: auto;
}

.outline__head {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 30px;
  flex-shrink: 0;
  padding: 0 6px 0 9px;
  border-bottom: 1px solid var(--border-soft);
  color: var(--text-3);
}
.outline__head-icon {
  flex-shrink: 0;
}
.outline__title {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--text-2);
}
.outline__count {
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  padding: 0 4px;
  border-radius: 999px;
  background: var(--bg-mute);
  color: var(--text-3);
  line-height: 15px;
}
.outline__collapse {
  margin-left: auto;
  width: 20px;
  height: 20px;
  display: grid;
  place-items: center;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
}
.outline__collapse:hover {
  background: var(--hover-bg);
  color: var(--text-1);
}

.outline__list {
  padding: 4px;
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}
.outline__item {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 5px 6px;
  border: none;
  border-radius: 6px;
  background: transparent;
  text-align: left;
  cursor: pointer;
  transition:
    background 0.1s ease,
    color 0.1s ease;
}
.outline__item:hover {
  background: var(--hover-bg);
}
/* 当前项：主色竖条 + 轻微底色，比整行高亮更安静 */
.outline__item--active {
  background: var(--hover-bg);
  box-shadow: inset 2px 0 0 var(--primary);
}
.outline__idx {
  flex-shrink: 0;
  width: 13px;
  font-size: 10px;
  line-height: 1;
  text-align: right;
  font-variant-numeric: tabular-nums;
  color: var(--text-3);
}
.outline__item--active .outline__idx {
  color: var(--primary);
}
.outline__text {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  line-height: 1.45;
  color: var(--text-2);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.outline__item--active .outline__text {
  color: var(--text-1);
}

/* ===== 收起态：14px 命中区，视觉上是一列章节刻度 ===== */
.outline__strip {
  position: relative;
  width: 14px;
  padding: 0;
  border: none;
  background: transparent;
  cursor: pointer;
  display: flex;
  justify-content: center;
}
.outline__strip-rail {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  align-items: center;
  gap: 2px;
  height: min(26vh, 176px);
  max-height: 100%;
}
.outline__tick {
  width: 6px;
  height: 2px;
  flex-shrink: 0;
  border-radius: 1px;
  background: color-mix(in srgb, var(--text-3) 55%, transparent);
  transition:
    width 0.15s ease,
    height 0.15s ease,
    background 0.15s ease;
}
.outline__strip:hover .outline__tick {
  background: color-mix(in srgb, var(--text-3) 78%, transparent);
}
.outline__tick--active,
.outline__strip:hover .outline__tick--active {
  width: 12px;
  height: 3px;
  background: var(--primary);
}
</style>
