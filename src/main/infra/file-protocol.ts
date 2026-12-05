import { protocol } from 'electron'
import { readFile, stat } from 'node:fs/promises'
import { extname } from 'node:path'
import { fromPreviewUrl } from '@shared/preview'
import { createLogger } from '../utils/log'
import { isPreviewAllowed } from './preview-allowlist'

const log = createLogger('file-protocol')

/**
 * 本地文件预览协议（appfile://）。
 *
 * 为什么需要它：渲染层要显示本地图片与 HTML 产物，但打包态窗口经 file:// 加载，
 * Chromium 不允许页面引用任意 file:// 资源（图片会被拦、iframe 会被当成下载）。
 * 注册一个受限的自定义协议，由主进程按需读文件返回，是 Electron 的标准做法
 * （与 asset-protocol.ts 的 appasset:// 同思路，那边只服务 node_modules 内的语音资源）。
 *
 * URL 约定：`appfile://local/<绝对路径>`，路径逐段 encode（见 shared/preview.ts 的 toPreviewUrl），
 * 因此页内相对引用（`./img/a.png`）能按目录层级自然解析。
 *
 * 安全：
 * - 只读普通文件，目录 / 设备 / 不存在的路径一律 404；
 * - 单文件上限 32MB（预览不是下载器）；
 * - 不返回 Access-Control-Allow-Origin：预览 iframe 处于 sandbox 的 opaque origin，
 *   想用 fetch 读另一个本地文件会被 CORS 挡住，阻止「产物页面偷偷读用户文件」。
 */
const SCHEME = 'appfile'
/** 协议层只做「原样字节」服务，体量上限放在这里兜底（业务层还有更严的分类上限）。 */
const MAX_SERVE_BYTES = 32 * 1024 * 1024

/** 扩展名 → Content-Type：类型不对 iframe 会当纯文本或触发下载。 */
const MIME_BY_EXT: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.xhtml': 'application/xhtml+xml; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav'
}

/**
 * 特权注册在 infra/schemes.ts 统一完成（appfile 的 standard/secure/supportFetchAPI
 * 见那里的 CUSTOM_SCHEMES）；本模块只负责 handler。
 */

/** app ready 之后安装协议处理器。 */
export function installFilePreviewProtocol(): void {
  protocol.handle(SCHEME, async (request) => {
    try {
      const filePath = fromPreviewUrl(request.url)
      // 只服务已授权目录：渲染层拼不出「读任意本地文件」的能力（见 preview-allowlist.ts）
      if (!isPreviewAllowed(filePath)) {
        log.warn('预览路径不在授权目录内，已拒绝', { filePath })
        return new Response('forbidden', { status: 403 })
      }
      const info = await stat(filePath)
      if (!info.isFile()) return new Response('not a file', { status: 404 })
      if (info.size > MAX_SERVE_BYTES) {
        log.warn('预览文件超过协议上限', { filePath, size: info.size })
        return new Response('too large', { status: 413 })
      }
      const data = await readFile(filePath)
      const contentType = MIME_BY_EXT[extname(filePath).toLowerCase()] ?? 'application/octet-stream'
      log.debug('预览文件已返回', { filePath, size: data.byteLength, contentType })
      return new Response(data, {
        headers: {
          'Content-Type': contentType,
          // 不进缓存：产物会被反复重新生成，命中旧缓存比慢一点更糟
          'Cache-Control': 'no-store'
        }
      })
    } catch (err) {
      log.warn('预览文件读取失败', {
        url: request.url,
        error: err instanceof Error ? err.message : String(err)
      })
      return new Response('not found', { status: 404 })
    }
  })
}
