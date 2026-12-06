<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NIcon } from 'naive-ui'
import { ChevronDownOutline, FolderOpenOutline } from '@vicons/ionicons5'
import { useFileHistoryStore, type SessionFileEntry } from '@renderer/store/useFileHistoryStore'
import { useArtifactStore } from '@renderer/store/useArtifactStore'
import { usePreviewStore } from '@renderer/store/usePreviewStore'
import { useWindowStore } from '@renderer/store/useWindowStore'
import { normalizeLocalPath } from '@shared/artifacts'
import { formatPreviewSize } from '@shared/preview'
import { fileIconOf } from '@renderer/utils/fileIcon'

/**
 * 会话文件统计卡（会话结束时出现在消息流末尾）。
 *
 * 写文件散落在一个个工具行上，一轮对话结束需要一眼看到「这次到底动了哪些文件」——
 * 与 Claude Code / Cursor 收尾的 "N files changed" 一致。数据源是文件变更历史
 * （write_file / edit_file 的落盘记录），同路径多轮改动合并成一条，因此这里是
 * 「文件」维度而不是「调用」维度。
 *
 * 默认收起为一行（数量 + 新建/修改 + 最近文件），点击展开按目录分组列出；
 * 每行点击直接走预览面板，不另开入口。
 */
const props = defineProps<{
  sessionId: string
  /** 本轮/各轮已作为「产物卡片」展示过的路径；全覆盖时本卡片不再重复展示。 */
  artifactPaths?: string[]
}>()

const fileHistoryStore = useFileHistoryStore()
const artifactStore = useArtifactStore()
const previewStore = usePreviewStore()
const windowStore = useWindowStore()

const expanded = ref(false)

// 切换会话时组件原位复用：上一个会话的展开态不该带过来
watch(
  () => props.sessionId,
  () => {
    expanded.value = false
  }
)

const files = computed<SessionFileEntry[]>(() => fileHistoryStore.listFiles(props.sessionId))

// 清单里的文件可能已被删除 / 改名（撤销后、用户手动清理）：stat 一次，
// 不存在的行标灰不可点，避免点开预览面板只弹一条原始 IPC 错误。
// 只跟随 files（而不是 watchEffect）：否则会顺带追踪 artifactStore 的全局 stat 缓存，
// 任何产物的 stat 变化都让这里重跑。
watch(
  files,
  (list) => {
    if (list.length > 0) void artifactStore.ensure(list.map((f) => f.path))
  },
  { immediate: true }
)

/**
 * 本卡的清单是否已被产物卡片完全覆盖。
 *
 * 产物卡片（output/ 下的交付文件）本身就在消息末尾、点击即预览；此时再在会话末尾
 * 重复一遍同样的文件，用户会看到「两种样式的同一份清单」。所以只有当这里还有
 * 产物卡片没展示的改动（源码、配置、非 output/ 目录）时，才作为「补充清单」出现。
 */
const fullyCovered = computed(() => {
  const shown = new Set((props.artifactPaths ?? []).map((p) => normalizeLocalPath(p).toLowerCase()))
  if (files.value.length === 0) return false
  return files.value.every((f) => shown.has(normalizeLocalPath(f.path).toLowerCase()))
})

/** 已确认不存在的文件（未查询到 = undefined，按可点处理；stat 结果为 exists=false 才算缺失）。 */
function missing(path: string): boolean {
  const info = artifactStore.get(path)
  return !!info && !info.exists
}

const workdir = computed(() => normalizeLocalPath(windowStore.state.workdir ?? ''))

/** 工作区内相对路径（工作区外的文件保留绝对路径，便于用户辨认）。 */
function relative(path: string): string {
  const wd = workdir.value
  if (wd && path.startsWith(`${wd}/`)) return path.slice(wd.length + 1)
  return path
}

/** 目录分组（按文件在工作区内的相对目录；组内保持「最近改动在前」）。 */
interface FileGroup {
  dir: string
  files: SessionFileEntry[]
}
const groups = computed<FileGroup[]>(() => {
  const byDir = new Map<string, SessionFileEntry[]>()
  for (const f of files.value) {
    const rel = relative(f.path)
    const cut = rel.lastIndexOf('/')
    const dir = cut > 0 ? rel.slice(0, cut) : ''
    const list = byDir.get(dir)
    if (list) list.push(f)
    else byDir.set(dir, [f])
  }
  return [...byDir.entries()].map(([dir, list]) => ({ dir, files: list }))
})

const createdCount = computed(() => files.value.filter((f) => f.created).length)
const modifiedCount = computed(() => files.value.length - createdCount.value)
/** 已撤销 / 已作废（含被后续改动连带作废）：统计里单独标注，避免把回退过的文件当成仍生效。 */
const revertedCount = computed(
  () => files.value.filter((f) => f.status === 'undone' || f.status === 'superseded').length
)
const totalBytes = computed(() => files.value.reduce((sum, f) => sum + (f.bytes || 0), 0))

/** 收起态的一句话摘要（过长不换行，完整清单展开看）。 */
const summary = computed(() => {
  const parts = [`${files.value.length} 个文件`]
  if (createdCount.value > 0) parts.push(`新建 ${createdCount.value}`)
  if (modifiedCount.value > 0) parts.push(`修改 ${modifiedCount.value}`)
  if (revertedCount.value > 0) parts.push(`已撤销 ${revertedCount.value}`)
  return parts.join(' · ')
})

function stateText(f: SessionFileEntry): string {
  if (f.status === 'undone') return '已撤销'
  if (f.status === 'superseded') return '已作废'
  if (f.status === 'failed') return '失败'
  if (f.status === 'skipped') return '不可撤销'
  return ''
}

function onOpen(f: SessionFileEntry): void {
  if (missing(f.path)) return
  void previewStore.show(f.path)
}
</script>

<template>
  <section v-if="files.length > 0 && !fullyCovered" class="files-card">
    <button
      class="files-card__head"
      type="button"
      :aria-expanded="expanded"
      :title="expanded ? '收起文件清单' : '展开文件清单'"
      @click="expanded = !expanded"
    >
      <NIcon class="files-card__icon"><FolderOpenOutline /></NIcon>
      <span class="files-card__title">本会话文件</span>
      <span class="files-card__summary">{{ summary }}</span>
      <span class="files-card__spacer" />
      <span class="files-card__size">{{ formatPreviewSize(totalBytes) }}</span>
      <NIcon class="files-card__chev" :class="{ 'is-open': expanded }">
        <ChevronDownOutline />
      </NIcon>
    </button>

    <Transition name="files-card-fold">
      <div v-if="expanded" class="files-card__body">
        <div v-for="group in groups" :key="group.dir" class="files-group">
          <div class="files-group__dir">{{ group.dir || '根目录' }}</div>
          <button
            v-for="f in group.files"
            :key="f.path"
            class="file-row"
            :class="{ 'is-missing': missing(f.path) }"
            type="button"
            :title="
              missing(f.path) ? `${f.path}\n文件已不存在（已删除或改名）` : `${f.path}\n点击预览`
            "
            @click="onOpen(f)"
          >
            <NIcon class="file-row__icon"><component :is="fileIconOf(f.path)" /></NIcon>
            <span class="file-row__name">{{ f.name }}</span>
            <span v-if="f.created" class="file-row__tag file-row__tag--created">新建</span>
            <span v-if="f.changes > 1" class="file-row__changes">{{ f.changes }} 次</span>
            <span v-if="stateText(f)" class="file-row__tag file-row__tag--off">{{
              stateText(f)
            }}</span>
            <span v-if="missing(f.path)" class="file-row__tag file-row__tag--off">不存在</span>
            <span class="file-row__size">{{ formatPreviewSize(f.bytes) }}</span>
          </button>
        </div>
      </div>
    </Transition>
  </section>
</template>

<style scoped>
.files-card {
  /* 在消息内容层内（已有 16px 左右内边距），只补上下间距 */
  margin: 6px 0 14px;
  border: 1px solid var(--border);
  border-radius: var(--radius);
  background: var(--bg-soft);
  overflow: hidden;
}

/* 头部整行可点：数量摘要常驻，明细默认收起，避免每轮结束都铺一屏文件 */
.files-card__head {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 8px 12px;
  border: none;
  background: transparent;
  cursor: pointer;
  text-align: left;
  color: var(--text-2);
  font-size: 12px;
  transition: background-color 0.15s ease;
}
.files-card__head:hover {
  background: color-mix(in srgb, var(--text-3) 6%, transparent);
}
.files-card__head:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--primary) 45%, transparent);
  outline-offset: -2px;
}

.files-card__icon {
  flex-shrink: 0;
  font-size: 14px;
  color: var(--text-3);
}
.files-card__head:hover .files-card__icon {
  color: var(--primary);
}

.files-card__title {
  font-weight: 600;
  letter-spacing: 0.02em;
  color: var(--text-2);
  flex-shrink: 0;
}
.files-card__summary {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-3);
}
.files-card__spacer {
  flex: 1;
}
.files-card__size {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}
.files-card__chev {
  flex-shrink: 0;
  font-size: 14px;
  color: var(--text-3);
  transition: transform 0.18s ease;
}
.files-card__chev.is-open {
  transform: rotate(180deg);
}

.files-card__body {
  max-height: 300px;
  overflow-y: auto;
  padding: 2px 6px 8px;
  border-top: 1px solid var(--border);
}

.files-group {
  padding-top: 4px;
}
.files-group__dir {
  padding: 5px 8px 3px;
  font-size: 11px;
  color: var(--text-3);
  font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.file-row {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 5px 8px;
  border: none;
  border-radius: 6px;
  background: transparent;
  cursor: pointer;
  text-align: left;
  transition: background-color 0.12s ease;
}
.file-row:hover {
  background: color-mix(in srgb, var(--primary) 8%, transparent);
}
/* 文件已删除 / 改名：整行降透明度、不可点，避免点开面板只弹错误 */
.file-row.is-missing {
  cursor: default;
  opacity: 0.62;
}
.file-row.is-missing:hover {
  background: transparent;
}
.file-row:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--primary) 45%, transparent);
  outline-offset: -2px;
}

.file-row__icon {
  flex-shrink: 0;
  font-size: 14px;
  color: var(--text-3);
}
.file-row:hover .file-row__icon {
  color: var(--primary);
}
.file-row.is-missing:hover .file-row__icon {
  color: var(--text-3);
}

.file-row__name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  color: var(--text-1);
}

.file-row__tag {
  flex-shrink: 0;
  padding: 0 5px;
  border-radius: 4px;
  font-size: 10.5px;
  line-height: 16px;
}
.file-row__tag--created {
  color: var(--primary);
  background: color-mix(in srgb, var(--primary) 12%, transparent);
}
.file-row__tag--off {
  color: var(--text-3);
  background: var(--bg-mute);
}

.file-row__changes {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--text-3);
}

.file-row__size {
  flex-shrink: 0;
  margin-left: auto;
  padding-left: 8px;
  font-size: 11px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}

.files-card-fold-enter-active,
.files-card-fold-leave-active {
  transition:
    opacity 0.18s ease,
    transform 0.18s ease;
}
.files-card-fold-enter-from,
.files-card-fold-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}
</style>
