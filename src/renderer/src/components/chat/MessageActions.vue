<script setup lang="ts">
import { NButton, NIcon } from 'naive-ui'
import { CopyOutline } from '@vicons/ionicons5'
import { useCopy } from '@renderer/composables/useCopy'

/**
 * 消息 / 工作行的悬停操作条：时间 + 复制（宿主可经默认插槽追加按钮）。
 *
 * 这是「消息级操作条」的唯一实现，MessageItem（单条消息）与 MessageList 的跨消息
 * 工作条（ActivityGroup）共用，避免两处各写一份、样式与交互慢慢分叉。
 *
 * 定位约定：相对最近的 `position: relative` 宿主，贴其底部 4px；宿主用
 * `padding-bottom` 为这条操作条预留空间，鼠标从内容移到按钮上时不会丢失 hover。
 *
 * 左对齐不写死为 0：宿主内容若相对自身有缩进（如工作条展开区左侧的竖线 + 内边距），
 * 由宿主设置 `--msg-actions-offset`，操作条才会落在内容列上而不是宿主外缘。
 */
const props = withDefaults(
  defineProps<{
    /** 展示时间（HH:mm）；空则不显示 */
    time?: string
    /** 复制内容 */
    copyText?: string
    /** 复制成功提示里的名词 */
    copyLabel?: string
    /** 是否显示复制按钮（无文本可复制时传 false，只留时间） */
    copyable?: boolean
    /** 对齐：助手 / 工作条左对齐，用户消息右对齐 */
    align?: 'left' | 'right'
  }>(),
  {
    time: '',
    copyText: '',
    copyLabel: '消息',
    copyable: true,
    align: 'left'
  }
)

const { copy } = useCopy()

function onCopy(): void {
  void copy(props.copyText, props.copyLabel)
}
</script>

<template>
  <div class="msg-actions" :class="{ 'msg-actions--right': align === 'right' }">
    <span v-if="time" class="msg-actions__time">{{ time }}</span>
    <NButton v-if="copyable" quaternary size="tiny" :focusable="false" title="复制" @click="onCopy">
      <template #icon>
        <NIcon><CopyOutline /></NIcon>
      </template>
    </NButton>
    <slot />
  </div>
</template>

<style scoped>
.msg-actions {
  position: absolute;
  bottom: 4px;
  /* 与宿主内容列对齐；宿主可通过 --msg-actions-offset 指定缩进 */
  left: var(--msg-actions-offset, 0px);
  display: inline-flex;
  align-items: center;
  gap: 2px;
  opacity: 0;
  transition: opacity 0.15s ease;
  pointer-events: none;
}
/* 用户消息靠右：与气泡右缘对齐 */
.msg-actions--right {
  left: auto;
  right: 0;
}
.msg-actions__time {
  font-size: 11px;
  color: var(--text-3);
  margin-right: 4px;
  white-space: nowrap;
}
</style>
