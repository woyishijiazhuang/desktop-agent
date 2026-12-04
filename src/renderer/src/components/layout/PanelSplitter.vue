<script setup lang="ts">
/**
 * 面板拖拽把手（垂直分隔条）。
 * 6px 宽，1px 视觉线 hover/focus 才显现；事件通过透传交给父组件的
 * `useResizablePanel.onPointerDown / onKeydown / reset`。
 */
defineProps<{
  /** 当前宽度（aria-valuenow）。 */
  value: number
  min: number
  max: number
  /** 无障碍标签，如「调整会话侧栏宽度」。 */
  label: string
  /** 拖拽中：父级用来关闭宽度过渡动画。 */
  active?: boolean
}>()
</script>

<template>
  <div
    class="splitter"
    :class="{ 'splitter--active': active }"
    role="separator"
    aria-orientation="vertical"
    :aria-label="label"
    :aria-valuenow="Math.round(value)"
    :aria-valuemin="min"
    :aria-valuemax="Math.round(max)"
    tabindex="0"
  >
    <span class="splitter__line" />
  </div>
</template>

<style scoped>
.splitter {
  position: relative;
  flex: 0 0 6px;
  width: 6px;
  cursor: col-resize;
  touch-action: none;
  outline: none;
  z-index: 5;
}
/* 视觉线居中：6px 命中区里画 1px，不占内容宽度 */
.splitter__line {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 2px;
  width: 1px;
  background: transparent;
  transition: background 0.12s ease;
}
.splitter:hover .splitter__line,
.splitter--active .splitter__line,
.splitter:focus-visible .splitter__line {
  background: var(--primary);
}
/* 拖拽时给整列一个极淡底色，提示「正在调整」 */
.splitter--active {
  background: var(--primary-soft);
}
</style>
