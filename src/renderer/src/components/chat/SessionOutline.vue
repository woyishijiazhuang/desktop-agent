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
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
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
const rootEl = ref<HTMLElement | null>(null)
/** 刻度列右侧到窗口边缘还剩多少空白：决定「离开正文多远」和「面板朝哪边展开」。 */
const room = ref(0)

function measureRoom(): void {
  // 宿主 = 消息滚动区外层（position: relative 的那一层）
  const host = rootEl.value?.parentElement
  if (!host) return
  // 右侧可延伸到的边界：预览面板打开时不能钻进它下面，否则 x 坐标会把面板宽度也算成「空白」
  const preview = document.querySelector<HTMLElement>('.preview')
  const edge = preview ? preview.getBoundingClientRect().left : window.innerWidth
  room.value = Math.max(0, edge - host.getBoundingClientRect().right)
}

/** RO / resize 里只调度、不当场读写布局：宿主高度随消息增长频繁变化，
 *  在回调里直接 setState 会触发 "ResizeObserver loop completed with undelivered notifications"。 */
let measureRaf = 0
function scheduleMeasure(): void {
  if (measureRaf) return
  measureRaf = requestAnimationFrame(() => {
    measureRaf = 0
    measureRoom()
  })
}

/**
 * 外移距离：正文列宽 992 且居中，窗口一宽两侧就全是空白。
 * 原来刻度贴死在滚动区右边缘，实际压在正文右边界上（2560 窗口下左侧还比文字靠左 10px）。
 * 右侧够宽就把刻度往空白带里挪，和正文留出呼吸；窗口窄时退回 22px——滚动区本身右内边距
 * 只有 16px，再贴 8px 会直接压在正文右边界上（窄窗口下实测左缘比文字还靠左 10px）。
 */
const offset = computed(() => (room.value >= 240 ? 64 : room.value >= 96 ? 40 : 22))
/** 空白足够时面板向右展开：整块落在空白带里，不盖住正文。 */
const panelRight = computed(() => room.value >= 268)

let observer: ResizeObserver | null = null
onMounted(() => {
  measureRoom()
  const host = rootEl.value?.parentElement
  if (host) {
    observer = new ResizeObserver(scheduleMeasure)
    observer.observe(host)
  }
  window.addEventListener('resize', scheduleMeasure)
})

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
  // 不在这里收起预览：鼠标通常还在卡片上，收起会让面板在指针下消失、连点第二下还要重新悬停。
  // 离开卡片（mouseleave）自然恢复窄条。
}

onBeforeUnmount(() => {
  hovering.value = false
  observer?.disconnect()
  window.removeEventListener('resize', scheduleMeasure)
  if (measureRaf) cancelAnimationFrame(measureRaf)
})
</script>

<template>
  <div
    ref="rootEl"
    class="outline"
    :class="{
      'outline--collapsed': collapsed,
      'outline--preview': collapsed && hovering,
      'outline--panel-right': panelRight
    }"
    :style="{ right: `${8 - offset}px` }"
    @mouseenter="hovering = true"
    @mouseleave="hovering = false"
  >
    <!-- 收起态：竖向刻度（一个提问 = 一道刻度），当前项加长加粗并高亮。
         比"细线 + 滑块"更能说明「这里有几段对话、现在读第几段」，也更容易命中；
         单条刻度也带 title，鼠标扫过就能看到问题摘要，不必先展开面板 -->
    <button
      v-if="collapsed"
      type="button"
      class="outline__strip"
      :title="`提问导航 · ${items.length} 条（点击固定展开）`"
      @click="toggleCollapsed"
    >
      <span
        class="outline__strip-rail"
        :style="
          items.length < 3
            ? { justifyContent: 'center', gap: '8px' }
            : { justifyContent: 'space-between', gap: '2px' }
        "
      >
        <span
          v-for="(it, i) in items"
          :key="it.mid"
          class="outline__tick"
          :class="{ 'outline__tick--active': it.mid === activeMid }"
          :title="`${i + 1}. ${it.text}`"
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
/* 浮层挂在消息滚动区外层（position: relative）内，垂直居中。
   宽度固定为刻度列（18px），面板绝对定位——展开/收起时刻度位置一动不动。
   right 由内联样式给出：右侧有空白就往空白带里挪（见 offset），窗口窄时退回贴边 8px。 */
.outline {
  position: absolute;
  right: 8px;
  top: 50%;
  transform: translateY(-50%);
  z-index: 6;
  width: 18px;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  /* 面板滑入方向：默认向左展开，有右侧空间时改向右（-1） */
  --outline-in: 8px;
}
.outline--panel-right {
  --outline-in: -8px;
}

/* ===== 展开态：窄卡片，毛玻璃底，不阻断正文阅读 ===== */
.outline__panel {
  position: absolute;
  right: 0;
  top: 50%;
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
  transform: translate(0, -50%);
  transition:
    opacity 0.16s ease,
    transform 0.16s ease;
}
/* 右侧空白够：从刻度右侧展开，整块落在空白带里，不遮正文 */
.outline--panel-right .outline__panel {
  right: auto;
  left: 26px;
}
/* 收起态：面板藏起来（留 DOM 供悬停淡入），悬停时从刻度一侧滑出 */
.outline--collapsed:not(.outline--preview) .outline__panel {
  opacity: 0;
  pointer-events: none;
  transform: translate(var(--outline-in), -50%);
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

/* ===== 收起态：18px 命中区，视觉上是一列章节刻度 ===== */
.outline__strip {
  position: relative;
  width: 18px;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: transparent;
  cursor: pointer;
  display: flex;
  justify-content: center;
}
.outline__strip-rail {
  display: flex;
  flex-direction: column;
  align-items: center;
  height: min(26vh, 176px);
  max-height: 100%;
}
.outline__tick {
  width: 8px;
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
  background: color-mix(in srgb, var(--text-3) 80%, transparent);
}
.outline__tick--active,
.outline__strip:hover .outline__tick--active {
  width: 14px;
  height: 3px;
  background: var(--primary);
}
</style>
