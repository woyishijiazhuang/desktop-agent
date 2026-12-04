import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { PreviewInfo } from '@shared/preview'
import { mainClient } from '../utils/main-client'

/**
 * 文件预览面板状态（全局单例）。
 *
 * 入口有两类：消息里 `file://` 链接（点击 → 预览而不是直接弹系统程序）、
 * 以及后续可能加的产物卡片。面板同时只展示一个文件，切换文件即替换内容。
 */
export const usePreviewStore = defineStore('preview', () => {
  const visible = ref(false)
  const loading = ref(false)
  const info = ref<PreviewInfo | null>(null)
  const error = ref<string | null>(null)
  /** 当前预览来源（file:// URL 或绝对路径），用于「刷新」。 */
  const target = ref<string | null>(null)

  /** 打开（或切换）预览。失败只在面板内展示，不弹全局错误。 */
  async function show(pathOrUrl: string): Promise<void> {
    target.value = pathOrUrl
    visible.value = true
    loading.value = true
    error.value = null
    info.value = null
    try {
      info.value = await mainClient.app.previewFile(pathOrUrl)
    } catch (err) {
      error.value = err instanceof Error ? err.message : String(err)
    } finally {
      loading.value = false
    }
  }

  /** 重新读取当前文件（产物被重新生成后手动刷新）。 */
  async function reload(): Promise<void> {
    if (target.value) await show(target.value)
  }

  function close(): void {
    visible.value = false
    // 内容留着不清：下次打开同一文件时先显示上次内容再刷新，避免白屏闪烁
  }

  function toggle(pathOrUrl: string): void {
    if (visible.value && target.value === pathOrUrl) {
      close()
      return
    }
    void show(pathOrUrl)
  }

  return { visible, loading, info, error, target, show, reload, close, toggle }
})
