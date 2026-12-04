<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from 'vue'
import { NButton, NIcon, NSpin, NTag, NTooltip } from 'naive-ui'
import { CloseOutline, FolderOpenOutline, OpenOutline, RefreshOutline } from '@vicons/ionicons5'
import { usePreviewStore } from '@renderer/store/usePreviewStore'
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

const info = computed(() => store.info)
const textContent = computed(() => info.value?.text ?? info.value?.extractedText ?? null)
const isDoc = computed(() => info.value?.kind === 'pdf' || info.value?.kind === 'office')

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
    <aside v-if="store.visible" class="preview">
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
          <NTooltip>
            <template #trigger>
              <NButton quaternary size="small" @click="store.reload()">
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
          <NButton quaternary size="small" @click="onOpenExternal">
            <template #icon
              ><NIcon><OpenOutline /></NIcon
            ></template>
            用系统程序打开
          </NButton>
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
          <div v-else-if="info.kind === 'image' && info.url" class="preview__image">
            <img :src="info.url" :alt="info.name" />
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
  display: flex;
  flex-direction: column;
  flex: 0 0 46%;
  min-width: 360px;
  max-width: 760px;
  height: 100%;
  min-height: 0;
  border-left: 1px solid var(--border);
  background: var(--bg);
  overflow: hidden;
}

.preview__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 10px 12px;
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

.preview__text {
  flex: 1;
  margin: 0;
  padding: 14px 16px;
  overflow: auto;
  font-family: 'SF Mono', 'Fira Code', ui-monospace, monospace;
  font-size: 12.5px;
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
