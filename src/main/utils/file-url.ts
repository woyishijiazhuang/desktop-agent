import { join } from 'node:path'
import { homedir } from 'node:os'
import { localPathFromFileUrl } from '@shared/artifacts'

/**
 * 把 file:// URL 解码为本地路径。
 *
 * 解析规则与产物识别（`@shared/artifacts` 的 localPathFromFileUrl）保持单一来源：
 * - `file:///Users/foo/bar%20baz` → `/Users/foo/bar baz`
 * - `file:///C:/work/a.png` → `C:/work/a.png`（Windows 盘符前的多余 `/` 必须去掉）
 * - `file://server/share/a` → `//server/share/a`（UNC）
 * - `file://~/foo` → `~/foo` → 展开为用户主目录（非标准写法兼容）
 *
 * 非 file 协议或解析失败返回 null。
 */
export function fileUrlToPath(url: string): string | null {
  if (!/^file:\/\//i.test(url)) return null
  // file://~/... 的 hostname 是 "~"；标准 URL 解析器不认识这种写法，先单独处理
  const tilde = /^file:\/\/~(\/.*)?$/i.exec(url)
  if (tilde) {
    let path: string
    try {
      path = decodeURIComponent(tilde[1] ?? '')
    } catch {
      path = tilde[1] ?? ''
    }
    return path ? join(homedir(), path) : homedir()
  }
  // 其余交给共享实现：Windows 盘符 / UNC / 百分号编码都在那里统一处理
  return localPathFromFileUrl(url)
}
