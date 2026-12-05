import { realpathSync } from 'node:fs'
import { sep, resolve } from 'node:path'

/**
 * appfile:// 预览协议的授权根目录。
 *
 * 为什么需要：协议 handler 只认路径，不认来源。渲染层一旦能拼出 `appfile://local/<路径>`，
 * 就等于拥有「读任意本地文件」的能力——模型可以借着一段 Markdown 链接或产物卡片把用户
 * 引向 `~/.ssh/id_rsa`，而协议本身不会拒绝。产物卡片那条路已由 isPathInside 堵住，
 * 这里补的是协议层的最后一道：**只服务已授权目录下的文件**。
 *
 * 授权来源：
 * - 启动时：所有工作区目录 + userData（记忆/日志等应用自有文件）；
 * - 运行期：用户经预览面板主动打开某个文件时，授权它所在目录（子资源如 `./img/a.png`
 *   才能随 HTML 一起加载）。
 *
 * 目录授权而非单文件授权：HTML 产物引用同目录资源是常态，单文件白名单会让网页预览
 * 一半资源 404。同目录其它文件读不到——预览 iframe 是 opaque origin 且不返回 CORS 头，
 * 页内 fetch 拿不到字节。
 */

/** 授权根上限：超出按 FIFO 淘汰，避免长会话里无限增长。 */
const MAX_ROOTS = 64

const roots: string[] = []

/**
 * 规范化：绝对化 + 解析符号链接（存在时）+ Windows 小写。
 * 必须先 realpath：macOS 的 /var 是 /private/var 的链接，注册时若保留词法路径，
 * 校验时 realpath 出来的真实路径永远匹配不上。
 */
function canonical(path: string): string {
  let real: string
  try {
    real = realpathSync(resolve(path))
  } catch {
    // 目录还不存在（新建工作区）：保留词法绝对路径，等真正读到文件时再对齐
    real = resolve(path)
  }
  return process.platform === 'win32' ? real.toLowerCase() : real
}

function addRoot(dir: string): void {
  const root = canonical(dir)
  if (roots.includes(root)) return
  roots.push(root)
  if (roots.length > MAX_ROOTS) roots.shift()
}

/** 启动时重置授权根（工作区目录 + userData）。 */
export function resetPreviewRoots(dirs: string[]): void {
  roots.length = 0
  for (const dir of dirs) addRoot(dir)
}

/** 用户主动打开某文件预览时，授权它所在目录（供其子资源加载）。 */
export function allowPreviewDir(dir: string): void {
  addRoot(dir)
}

/**
 * 该文件是否允许经 appfile:// 读取。
 * 比较前两边都 realpath：既防符号链接逃逸（工作区内放一个指向 ~/.ssh 的链接），
 * 也避免 `/work/a` 前缀误匹配 `/work/ab`。
 */
export function isPreviewAllowed(filePath: string): boolean {
  const file = canonical(filePath)
  for (const root of roots) {
    if (file === root) return true
    const prefix = root.endsWith(sep) ? root : `${root}${sep}`
    if (file.startsWith(prefix)) return true
  }
  return false
}
