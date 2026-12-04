import { defineConfig } from 'vitest/config'
import { resolve } from 'node:path'

/**
 * 单元测试配置：只跑 Node 环境下的纯逻辑（不加载 Electron）。
 * 需要 electron 运行时（app / BrowserWindow / safeStorage / sqlite）的模块请放到
 * 「不依赖 Electron 的纯函数」里再测，或在 E2E 层覆盖。
 */
export default defineConfig({
  resolve: {
    alias: {
      '@main': resolve('src/main'),
      '@preload': resolve('src/preload'),
      '@renderer': resolve('src/renderer/src'),
      '@shared': resolve('src/shared')
    }
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts'],
    reporters: ['default']
  }
})
