<script setup lang="ts">
/**
 * 工具页容器：把原来分散在「工具 / 技能 / MCP」三个 tab 的内容收进一页三段。
 *
 * 三者的关系是「能力与其来源」——工具是内置能力、技能是脚本化能力、MCP 是外部能力，
 * 用户想调「Agent 能干什么」时不该在左栏来回跳。分段而非堆卡片，是为了每段仍只
 * 3~5 张卡（单页十张卡会变成无重点的长滚动）。
 *
 * 段位与 URL query 双向同步：`?section=skills` 可被外部直接打开（旧 tab 键重定向、
 * 跨窗口导航都靠它落到对的那一段）。
 */
import { computed } from 'vue'
import { NTabPane, NTabs } from 'naive-ui'
import { useRoute, useRouter } from 'vue-router'
import ToolsPanel from '../components/ToolsPanel.vue'
import SkillsPanel from '../components/SkillsPanel.vue'
import McpServersCard from '../components/McpServersCard.vue'

const SECTION_KEYS = ['tools', 'skills', 'mcp'] as const
type SectionKey = (typeof SECTION_KEYS)[number]

const route = useRoute()
const router = useRouter()

const section = computed<SectionKey>({
  get: () => {
    const q = route.query.section
    return typeof q === 'string' && (SECTION_KEYS as readonly string[]).includes(q)
      ? (q as SectionKey)
      : 'tools'
  },
  set: (value) => {
    // 默认段不写进 URL：地址栏保持干净，也避免「工具页」出现两种等价链接
    const { section: _drop, ...rest } = route.query
    void router.replace({ query: value === 'tools' ? rest : { ...rest, section: value } })
  }
})
</script>

<template>
  <NTabs v-model:value="section" type="line" size="small" animated class="capability-tabs">
    <NTabPane name="tools" tab="工具">
      <ToolsPanel />
    </NTabPane>
    <NTabPane name="skills" tab="技能">
      <SkillsPanel />
    </NTabPane>
    <NTabPane name="mcp" tab="MCP">
      <McpServersCard class="settings-card" />
    </NTabPane>
  </NTabs>
</template>

<style scoped>
/* 让分段栏与下方卡片对齐，并留出与卡片一致的纵向间距 */
.capability-tabs {
  margin-top: -4px;
}
.settings-card {
  margin-top: 12px;
  margin-bottom: 16px;
}
</style>
