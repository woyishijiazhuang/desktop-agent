<script setup lang="ts">
import { computed, onUnmounted, watch, watchEffect } from 'vue'
import { NButton, NIcon, NTooltip } from 'naive-ui'
import {
  DocumentTextOutline,
  EaselOutline,
  GlobeOutline,
  GridOutline,
  ImageOutline,
  OpenOutline
} from '@vicons/ionicons5'
import { useArtifactStore } from '@renderer/store/useArtifactStore'
import { usePreviewStore } from '@renderer/store/usePreviewStore'
import { mainClient } from '@renderer/utils/main-client'
import type { LocalFileInfo } from '@shared/artifacts'
import { PREVIEW_KIND_LABELS, extOf, formatPreviewSize, type PreviewKind } from '@shared/preview'

/**
 * 消息下方的产物卡片条。
 *
 * 候选路径由父组件从「写文件记录 + 回复里的 file:// 链接」筛到工作区 output/ 得出，
 * 这里只负责 stat（删掉的不显示）、按类型给图标、点开走预览面板。
 */
const props = defineProps<{ paths: string[] }>()

const artifactStore = useArtifactStore()
const previewStore = usePreviewStore()

watchEffect(() => {
  if (props.paths.length > 0) void artifactStore.ensure(props.paths)
})

/**
 * 同名产物原地覆盖（技能重新生成报告）时，尺寸 / 类型要跟着变。
 * 监视由 store 统一调度：同路径只打一次 IPC，窗口不可见时跳过。
 */
let stopWatching: (() => void) | null = null
watch(
  () => props.paths,
  (paths) => {
    stopWatching?.()
    stopWatching = paths.length > 0 ? artifactStore.watchPaths(paths) : null
  },
  { immediate: true }
)
onUnmounted(() => stopWatching?.())

/** 只展示仍然存在的文件（已删除的卡片直接消失，不留死链接）。 */
const items = computed<LocalFileInfo[]>(() =>
  props.paths
    .map((path) => artifactStore.get(path))
    .filter((info): info is LocalFileInfo => !!info && info.exists)
)

/** 按类型挑图标：Office 再按扩展名区分表格 / 幻灯片。 */
function iconOf(kind: PreviewKind, name: string): typeof DocumentTextOutline {
  if (kind === 'image') return ImageOutline
  if (kind === 'html') return GlobeOutline
  if (kind === 'office') {
    const ext = extOf(name)
    if (ext === '.xlsx') return GridOutline
    if (ext === '.pptx') return EaselOutline
  }
  return DocumentTextOutline
}

function onOpen(info: LocalFileInfo): void {
  void previewStore.show(info.path)
}

function onReveal(info: LocalFileInfo): void {
  void mainClient.app.showItemInFolder(info.path)
}
</script>

<template>
  <section v-if="items.length > 0" class="artifacts">
    <div class="artifacts__label">
      产物
      <span class="artifacts__count">{{ items.length }}</span>
    </div>
    <div class="artifacts__list">
      <div
        v-for="item in items"
        :key="item.path"
        class="artifact"
        :title="item.path"
        @click="onOpen(item)"
      >
        <span class="artifact__icon">
          <NIcon :size="16"><component :is="iconOf(item.kind, item.name)" /></NIcon>
        </span>
        <span class="artifact__body">
          <span class="artifact__name">{{ item.name }}</span>
          <span class="artifact__meta">
            {{ PREVIEW_KIND_LABELS[item.kind] }} · {{ formatPreviewSize(item.size) }}
          </span>
        </span>
        <NTooltip>
          <template #trigger>
            <NButton
              class="artifact__reveal"
              size="tiny"
              quaternary
              :focusable="false"
              @click.stop="onReveal(item)"
            >
              <template #icon
                ><NIcon><OpenOutline /></NIcon
              ></template>
            </NButton>
          </template>
          在文件夹中显示
        </NTooltip>
      </div>
    </div>
  </section>
</template>

<style scoped>
.artifacts {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 10px;
}

.artifacts__label {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.04em;
  color: var(--text-3);
}
.artifacts__count {
  padding: 0 5px;
  border-radius: 8px;
  background: var(--bg-mute);
  font-weight: 500;
}

.artifacts__list {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.artifact {
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: 280px;
  padding: 7px 8px 7px 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-soft);
  cursor: pointer;
  transition:
    border-color 0.15s ease,
    box-shadow 0.15s ease,
    transform 0.15s ease;
}
.artifact:hover {
  border-color: var(--primary);
  box-shadow: var(--shadow-md);
  transform: translateY(-1px);
}

.artifact__icon {
  display: flex;
  align-items: center;
  color: var(--primary);
  flex-shrink: 0;
}

.artifact__body {
  display: flex;
  flex-direction: column;
  gap: 1px;
  min-width: 0;
}
.artifact__name {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--text-1);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.artifact__meta {
  font-size: 11px;
  color: var(--text-3);
}

.artifact__reveal {
  flex-shrink: 0;
  opacity: 0;
  transition: opacity 0.15s ease;
}
.artifact:hover .artifact__reveal,
.artifact__reveal:focus-visible {
  opacity: 1;
}
</style>
