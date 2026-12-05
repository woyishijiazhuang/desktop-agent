<script setup lang="ts">
/**
 * 侧栏开关图标：一块面板的轮廓（圆角矩形 + 左侧分隔线）。
 *
 * 为什么不用 `<`（ChevronBack）：箭头在所有界面里都读作「返回 / 上一页」，
 * 放在这里语义是错的；而且细折线在 16px 下只剩两个像素的笔画，
 * 和月亮、齿轮那种「闭合轮廓」的图标不是一个重量，并排看就会觉得缺一块。
 * 面板图标是「一块区域」的隐喻，收起/展开同一个图标（如 VS Code 活动栏），
 * 动作由 tooltip 说明，不靠箭头方向猜。
 */
withDefaults(defineProps<{ size?: number }>(), { size: 16 })
</script>

<template>
  <svg
    class="panel-icon"
    :width="size"
    :height="size"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    stroke-width="1.7"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <rect x="2.6" y="4.2" width="18.8" height="15.6" rx="2.8" />
    <path d="M9.2 4.2v15.6" />
  </svg>
</template>

<style scoped>
.panel-icon {
  display: block;
  flex-shrink: 0;
}
</style>
