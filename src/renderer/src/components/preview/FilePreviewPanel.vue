<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { NButton, NIcon, NSpin, NTag, NTooltip } from 'naive-ui'
import {
  CloseOutline,
  ContractOutline,
  ExpandOutline,
  FolderOpenOutline,
  OpenOutline,
  RefreshOutline
} from '@vicons/ionicons5'
import { usePreviewStore } from '@renderer/store/usePreviewStore'
import { useArtifactStore } from '@renderer/store/useArtifactStore'
import { PREVIEW_MIN_WIDTH, previewMaxWidthFor } from '@renderer/utils/layout'
import PanelSplitter from '@renderer/components/layout/PanelSplitter.vue'
import { useResizablePanel } from '@renderer/composables/useResizablePanel'
import { mainClient } from '@renderer/utils/main-client'
import { PREVIEW_KIND_LABELS, formatPreviewSize } from '@shared/preview'

/**
 * 文件预览面板（右侧抽屉）。
 *
 * 渲染按类型分流：
 * - html → sandbox iframe（脚本可跑，但 origin 为 opaque，读不到应用与其它本地文件）
 * - image → img（SVG 内脚本不执行）
 * - markdown → 主进程消毒后的 HTML，直接 v-html
 * - text / pdf / office → 纯文本（pdf/office 为提取结果，排版仍在系统程序里看）
 */
const store = usePreviewStore()
const artifactStore = useArtifactStore()

const info = computed(() => store.info)
const textContent = computed(() => info.value?.text ?? info.value?.extractedText ?? null)
const isDoc = computed(() => info.value?.kind === 'pdf' || info.value?.kind === 'office')

/** 图片显示模式：默认「适应窗口」（完整看到内容），可切「原始大小」。
 * 图标类小图（16×16 的 SVG 徽标）在适应窗口下会被放大到铺满面板反而糊，
 * 看原始尺寸才是它们正确的样子。
 */
const imageActualSize = ref(false)
const isImage = computed(() => info.value?.kind === 'image')

/**
 * 面板宽度：可拖 320px–窗口 55%（上限 760），双击复位到 560。
 * 把手在面板左边缘，往左拖变宽（invert）。
 */

/**
 * 面板最大宽度：窗口 55% 与上限 760 取小，并且必须给左侧留出
 * 「会话栏最小 + 分隔条 + 聊天主区保底」——只按 55% 算时，1024–1180 的窗口
 * 一开预览就会把聊天区压到 360px 以下、输入框工具条被面板盖住。
 * 窗口极窄时仍保底 320（此时预览已切覆盖式抽屉，不再挤压主区）。
 */
function previewMaxWidth(): number {
  return previewMaxWidthFor(window.innerWidth)
}

const {
  width: panelWidth,
  widthPx: panelWidthPx,
  resizing: panelResizing,
  onPointerDown: onPanelDragStart,
  onKeydown: onPanelKeydown,
  reset: resetPanelWidth,
  maxWidth: panelMaxWidth,
  setWidth: setPanelWidth,
  enforceWidth: enforcePanelWidth
} = useResizablePanel({
  storageKey: 'ui.previewWidth',
  defaultWidth: 560,
  min: PREVIEW_MIN_WIDTH,
  max: previewMaxWidth,
  invert: true
})

/** 最大化 = 拉到当前窗口允许的最大宽度；再点还原到默认。 */
const panelExpanded = ref(false)
function togglePanelExpanded(): void {
  if (panelExpanded.value) {
    resetPanelWidth()
    panelExpanded.value = false
  } else {
    setPanelWidth(panelMaxWidth())
    panelExpanded.value = true
  }
}
// 拖窄后「最大化」状态自动失效，按钮图标不撒谎
watch(panelWidth, (w) => {
  if (panelExpanded.value && w < panelMaxWidth() - 8) panelExpanded.value = false
})

// 打开面板时按当前窗口收一次：上次在大窗口留下的 560/760 会直接压垮 1024 的聊天区，
// 而「打开」不触发 window.resize，不主动夹一次就永远等不到。
watch(
  () => store.visible,
  (visible) => {
    if (visible) enforcePanelWidth()
  }
)

// 把当前宽度共享给布局：侧栏上限与聊天主区保底都要扣掉预览占位，
// 否则窄窗口下「侧栏 + 预览」会把聊天区压到不可用（面板自身仍是宽度唯一来源）。
watch(
  panelWidth,
  (w) => {
    store.setPanelWidth(Math.round(w))
  },
  { immediate: true }
)
/** 「原始大小」时的显式像素尺寸：SVG 只有 viewBox 时浏览器会按可用宽度铺满，需要主进程给的固有尺寸。 */
const imageActualStyle = computed(() => {
  if (!imageActualSize.value) return undefined
  const w = info.value?.intrinsicWidth
  const h = info.value?.intrinsicHeight
  if (!w || !h) return undefined
  return { width: `${w}px`, height: `${h}px` }
})
// 切换文件后回到默认模式，避免上次的偏好影响下一个文件
watch(
  () => info.value?.path,
  () => {
    imageActualSize.value = false
  }
)

/** 重新读取：顺带丢弃产物卡片对该文件的尺寸缓存（产物常被重新生成后覆盖）。 */
async function onReload(): Promise<void> {
  if (!store.target) return
  const target = store.target
  artifactStore.invalidate(target)
  await store.reload()
  // 预览重新读取后立刻补一次 stat，卡片上的大小 / 时间不用等下一个轮询周期
  void artifactStore.refresh([target])
}

async function onOpenExternal(): Promise<void> {
  if (!store.target) return
  await mainClient.app.openLocalPath(store.target)
}

function onShowInFolder(): void {
  if (!store.target) return
  void mainClient.app.showItemInFolder(store.target)
}

function onKeydown(e: KeyboardEvent): void {
  if (e.key === 'Escape' && store.visible) store.close()
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onBeforeUnmount(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <Transition name="preview-slide">
    <aside v-if="store.visible" class="preview" :style="{ '--preview-width': panelWidthPx }">
      <!-- 左边缘拖拽把手：覆盖在边框上，不占内容布局 -->
      <PanelSplitter
        class="preview__splitter"
        :class="{ 'preview__splitter--active': panelResizing }"
        :value="panelWidth"
        :min="320"
        :max="panelMaxWidth()"
        label="调整预览面板宽度"
        :active="panelResizing"
        @pointerdown="onPanelDragStart"
        @dblclick="resetPanelWidth"
        @keydown="onPanelKeydown"
      />
      <header class="preview__head">
        <div class="preview__title">
          <span class="preview__name" :title="info?.path">{{ info?.name ?? '预览' }}</span>
          <div class="preview__meta">
            <NTag v-if="info" size="tiny" round>{{ PREVIEW_KIND_LABELS[info.kind] }}</NTag>
            <span v-if="info" class="preview__size">{{ formatPreviewSize(info.size) }}</span>
            <NTag v-if="info?.truncated" type="warning" size="tiny" round>已截断</NTag>
          </div>
        </div>
        <div class="preview__actions">
          <NButton
            v-if="isImage"
            quaternary
            size="small"
            :title="imageActualSize ? '缩放到适合面板大小' : '按图片原始像素显示'"
            @click="imageActualSize = !imageActualSize"
          >
            {{ imageActualSize ? '适应窗口' : '原始大小' }}
          </NButton>
          <NTooltip>
            <template #trigger>
              <NButton quaternary size="small" @click="onReload">
                <template #icon
                  ><NIcon><RefreshOutline /></NIcon
                ></template>
              </NButton>
            </template>
            重新读取
          </NTooltip>
          <NTooltip>
            <template #trigger>
              <NButton quaternary size="small" @click="onShowInFolder">
                <template #icon
                  ><NIcon><FolderOpenOutline /></NIcon
                ></template>
              </NButton>
            </template>
            在文件夹中显示
          </NTooltip>
          <NButton quaternary size="small" title="用系统程序打开" @click="onOpenExternal">
            <template #icon
              ><NIcon><OpenOutline /></NIcon
            ></template>
            <span class="preview__open-label">用系统程序打开</span>
          </NButton>
          <NTooltip>
            <template #trigger>
              <NButton quaternary size="small" @click="togglePanelExpanded">
                <template #icon>
                  <NIcon>
                    <component :is="panelExpanded ? ContractOutline : ExpandOutline" />
                  </NIcon>
                </template>
              </NButton>
            </template>
            {{ panelExpanded ? '还原宽度' : '最大化' }}
          </NTooltip>
          <NButton quaternary size="small" @click="store.close()">
            <template #icon
              ><NIcon><CloseOutline /></NIcon
            ></template>
          </NButton>
        </div>
      </header>

      <p v-if="info?.note" class="preview__note">{{ info.note }}</p>

      <div class="preview__body">
        <div v-if="store.loading" class="preview__state">
          <NSpin size="small" />
          <span>正在读取…</span>
        </div>
        <div v-else-if="store.error" class="preview__state preview__state--error">
          {{ store.error }}
        </div>
        <template v-else-if="info">
          <iframe
            v-if="info.kind === 'html' && info.url"
            class="preview__frame"
            :src="info.url"
            sandbox="allow-scripts allow-forms allow-modals"
            referrerpolicy="no-referrer"
          />
          <div
            v-else-if="info.kind === 'image' && info.url"
            class="preview__image"
            :class="{ 'is-actual': imageActualSize }"
          >
            <img :src="info.url" :alt="info.name" :style="imageActualStyle" />
          </div>
          <!-- info.html 由主进程 renderSafeMarkdown 消毒（原始 HTML 全转义、链接限 http/https），不是模型直出，故此处 v-html 安全 -->
          <!-- eslint-disable vue/no-v-html -->
          <article
            v-else-if="info.kind === 'markdown' && info.html"
            class="preview__prose"
            v-html="info.html"
          ></article>
          <!-- eslint-enable vue/no-v-html -->
          <pre
            v-else-if="textContent !== null"
            class="preview__text"
            :class="{ 'is-doc': isDoc }"
            >{{ textContent }}</pre>
          <div v-else class="preview__state">没有可展示的内容。</div>
        </template>
      </div>
    </aside>
  </Transition>
</template>

<style scoped>
.preview {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 0 0 auto;
  width: var(--preview-width, 560px);
  container-type: inline-size;
  min-width: 0;
  height: 100%;
  min-height: 0;
  border-left: 1px solid var(--border);
  background: var(--bg);
  overflow: hidden;
}
/* 拖拽把手覆盖在左边框上：6px 命中区，不占内容布局 */
.preview__splitter {
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 6px;
  flex: none;
  z-index: 7;
}

/* 窄窗口：预览改为覆盖式抽屉，不再挤压聊天区 */
@media (max-width: 960px) {
  .preview {
    position: absolute;
    right: 0;
    top: 0;
    bottom: 0;
    width: min(92vw, 560px);
    z-index: 8;
    box-shadow: var(--shadow-md);
  }
  .preview__splitter {
    display: none;
  }
}

.preview__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border-soft);
  background: var(--bg-soft);
}
.preview__title {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.preview__name {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.preview__meta {
  display: flex;
  align-items: center;
  gap: 6px;
}
.preview__size {
  font-size: 11px;
  color: var(--text-3);
}
.preview__actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}
/* 窄面板：长文案收成图标，只留 tooltip，头部不换行 */
@container (max-width: 460px) {
  .preview__open-label {
    display: none;
  }
}

.preview__note {
  margin: 0;
  padding: 6px 12px;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-2);
  background: var(--bg-soft);
  border-bottom: 1px solid var(--border-soft);
}

.preview__body {
  flex: 1;
  min-height: 0;
  display: flex;
  overflow: hidden;
}

.preview__state {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: auto;
  padding: 24px;
  font-size: 13px;
  color: var(--text-3);
  text-align: center;
}
.preview__state--error {
  color: var(--error);
  max-width: 420px;
}

.preview__frame {
  flex: 1;
  width: 100%;
  height: 100%;
  border: none;
  background: #fff;
}

.preview__image {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 12px;
  overflow: auto;
  background: var(--bg-mute);
}
.preview__image img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  box-shadow: var(--shadow-md);
  border-radius: var(--radius);
}
/* 原始大小：不缩放、不拉伸，超出面板就滚动查看（容器已有 overflow:auto） */
.preview__image.is-actual {
  align-items: flex-start;
  justify-content: flex-start;
}
.preview__image.is-actual img {
  flex: 0 0 auto;
  width: auto;
  height: auto;
  max-width: none;
  max-height: none;
  object-fit: none;
}

.preview__text {
  flex: 1;
  margin: 0;
  padding: 14px 16px;
  overflow: auto;
  font-family: 'SF Mono', 'Fira Code', ui-monospace, monospace;
  font-size: 13px;
  line-height: 1.65;
  color: var(--text-1);
  white-space: pre-wrap;
  word-break: break-word;
}
/* 文档提取结果按正文阅读：用正文字体而不是等宽，长文更省眼 */
.preview__text.is-doc {
  font-family: inherit;
  font-size: 13.5px;
  line-height: 1.75;
}

.preview__prose {
  flex: 1;
  padding: 16px 22px 32px;
  overflow: auto;
  font-size: 13.5px;
  line-height: 1.75;
  color: var(--text-1);
}
.preview__prose :deep(h1),
.preview__prose :deep(h2),
.preview__prose :deep(h3) {
  margin: 18px 0 8px;
  line-height: 1.35;
}
.preview__prose :deep(h1) {
  font-size: 20px;
}
.preview__prose :deep(h2) {
  font-size: 17px;
}
.preview__prose :deep(h3) {
  font-size: 15px;
}
.preview__prose :deep(p) {
  margin: 8px 0;
}
.preview__prose :deep(ul),
.preview__prose :deep(ol) {
  margin: 8px 0;
  padding-left: 22px;
}
.preview__prose :deep(li) {
  margin: 3px 0;
}
.preview__prose :deep(code) {
  padding: 1px 4px;
  border-radius: 4px;
  background: var(--code-bg);
  border: 1px solid var(--code-border);
  font-family: 'SF Mono', 'Fira Code', ui-monospace, monospace;
  font-size: 12px;
}
.preview__prose :deep(pre) {
  margin: 10px 0;
  padding: 12px;
  border-radius: var(--radius);
  background: var(--code-bg);
  border: 1px solid var(--code-border);
  overflow: auto;
}
.preview__prose :deep(pre code) {
  padding: 0;
  border: none;
  background: none;
}
.preview__prose :deep(table) {
  width: 100%;
  border-collapse: collapse;
  margin: 10px 0;
  font-size: 12.5px;
}
.preview__prose :deep(th),
.preview__prose :deep(td) {
  border: 1px solid var(--border);
  padding: 6px 8px;
  text-align: left;
}
.preview__prose :deep(th) {
  background: var(--bg-soft);
  font-weight: 600;
}
.preview__prose :deep(blockquote) {
  margin: 10px 0;
  padding: 2px 12px;
  border-left: 3px solid var(--border);
  color: var(--text-2);
}
.preview__prose :deep(a) {
  color: var(--primary);
  text-decoration: none;
}
.preview__prose :deep(img) {
  max-width: 100%;
  border-radius: var(--radius);
}
.preview__prose :deep(.ph) {
  color: var(--text-3);
  font-size: 12px;
}

/* 抽屉滑入 */
.preview-slide-enter-active,
.preview-slide-leave-active {
  transition:
    transform 0.18s ease,
    opacity 0.18s ease;
}
.preview-slide-enter-from,
.preview-slide-leave-to {
  transform: translateX(16px);
  opacity: 0;
}
</style>
