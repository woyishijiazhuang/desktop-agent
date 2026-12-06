<script setup lang="ts">
import { DocumentTextOutline } from '@vicons/ionicons5'
import CollapsibleBlock from './CollapsibleBlock.vue'

/**
 * 用户消息中的文件块（type=text + file_name）。
 *
 * 两种形态：
 * - 内联模式（小文本，text 有正文）：默认折叠为「文件名 + 查看内容」，展开显示原文
 * - 引用模式（大文件/文档，有 file_path）：正文在磁盘上，展开只给路径与「AI 按需读取」说明，
 *   避免把几万字原文展开在气泡里，也提醒用户内容并未随消息一起塞进上下文
 */
defineProps<{ name: string; text: string; path?: string }>()
</script>

<template>
  <CollapsibleBlock
    :icon="DocumentTextOutline"
    :name="name"
    :text="path ? '' : text"
    :collapsed-action="path ? '查看位置' : '查看内容'"
    :empty-action="path ? '已保存' : '准备中'"
    :empty-hint="
      path ? `完整内容已保存到：\n${path}\n\nAI 会按需读取需要的部分，不会一次性占用上下文。` : ''
    "
  />
</template>
