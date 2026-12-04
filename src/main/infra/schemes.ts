import { protocol } from 'electron'

/**
 * 自定义协议（scheme）特权注册。
 *
 * `protocol.registerSchemesAsPrivileged` 只允许在 app ready 之前调用，且同一进程内
 * 多次调用是否叠加取决于 Electron 版本实现 —— 为避免「后注册的把先注册的冲掉」这种
 * 隐蔽故障，所有需要特权的 scheme 统一在这里一次性注册，业务模块只管 `protocol.handle`。
 *
 * - appasset://：语音 VAD 的 onnx 模型与 ort wasm（从 node_modules 直读，见 asset-protocol.ts）
 * - appfile://：本地文件预览（图片 / HTML 产物，见 file-protocol.ts）
 */

export const CUSTOM_SCHEMES = [
  {
    scheme: 'appasset',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true
    }
  },
  {
    scheme: 'appfile',
    privileges: {
      standard: true,
      secure: true,
      // 产物页面里的 canvas 截图 / 同源资源 fetch
      supportFetchAPI: true,
      stream: true
    }
  }
] as const

/** 在 app ready 之前调用一次。 */
export function registerCustomSchemes(): void {
  protocol.registerSchemesAsPrivileged(
    CUSTOM_SCHEMES.map((s) => ({ ...s, privileges: { ...s.privileges } }))
  )
}
