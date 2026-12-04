<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { NIcon } from 'naive-ui'
import { SyncOutline } from '@vicons/ionicons5'
import { useNowTicker } from '@renderer/composables/useNowTicker'
import { formatDuration } from '@renderer/utils/duration'

/**
 * 「等模型」占位行：用户已经发出消息、assistant 消息还没进入列表（第一个 block 未到）。
 *
 * 这段空白在简约模式下最容易被读成「卡住了/没在干活」——给一行带计时的活动指示，
 * 让等待本身有反馈。一旦 assistant 消息出现，本行自动让位（MessageItem 内部
 * 也有同样的占位兜住「消息已存在但内容为空」的第二种空白）。
 */
const props = defineProps<{ active: boolean; since?: number | null }>()

const startedAt = ref<number | null>(null)
watch(
  () => props.active,
  (on) => {
    const ts = props.since ?? null
    const now = Date.now()
    startedAt.value = on ? (ts && ts > 0 && now - ts < 600_000 ? ts : now) : null
  },
  { immediate: true }
)
const now = useNowTicker(() => startedAt.value !== null)
const elapsed = computed(() =>
  startedAt.value ? formatDuration(Math.max(0, now.value - startedAt.value)) : ''
)
</script>

<template>
  <div v-if="active" class="row row--assistant">
    <div class="row__body">
      <div class="waiting">
        <NIcon :size="14" class="waiting__icon"><SyncOutline /></NIcon>
        <span>正在思考…</span>
        <span v-if="elapsed" class="waiting__time">{{ elapsed }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 与 MessageItem 的消息行同构：左对齐、同样的底部留白与内容宽度上限 */
.row {
  display: flex;
  align-items: flex-start;
  position: relative;
  padding-bottom: 26px;
  max-width: 100%;
}
.row__body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
}
.waiting {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 3px 6px;
  font-size: 13px;
  color: var(--text-2);
  max-width: var(--msg-max-width);
}
.waiting__icon {
  color: var(--primary);
  animation: waiting-spin 1s linear infinite;
}
@keyframes waiting-spin {
  to {
    transform: rotate(360deg);
  }
}
.waiting__time {
  font-size: 11px;
  color: var(--text-3);
  font-variant-numeric: tabular-nums;
}
@media (prefers-reduced-motion: reduce) {
  .waiting__icon {
    animation: none;
  }
}
</style>
