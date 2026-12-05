import { Worker } from 'node:worker_threads'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { createLogger } from './log'

const log = createLogger('docParseWorker')

/**
 * 文档解析的工作线程宿主。
 *
 * 为什么必须出主进程：mdize 解析 docx/xlsx/pdf 是**同步 CPU 密集**的。跑在主进程里，
 * 一次几十 MB 的 PDF 就能让整个应用（IPC、窗口、托盘）卡住好几秒；zip 炸弹更是直接
 * 把主进程拖死。放到 worker_threads 后主进程只等消息，超时还能 terminate 真正杀掉。
 *
 * worker 单例复用：mdize 首次 import 会加载 pdfjs / tesseract 等重依赖（数百 ms），
 * 每次预览都新建 worker 会让「连续看几个文档」明显变慢。
 * 超时或线程异常时 terminate 并置空，下次调用重建——避免坏线程一直吃请求。
 */

/** 默认解析超时：正常文档几秒内完成，60s 还没完基本是病态输入。 */
export const DEFAULT_PARSE_TIMEOUT_MS = 60_000

interface Pending {
  resolve: (markdown: string) => void
  reject: (err: Error) => void
  timer: NodeJS.Timeout
}

let worker: Worker | null = null
let seq = 0
const pending = new Map<number, Pending>()

const WORKER_SOURCE = `
const { parentPort } = require('node:worker_threads')
const { pathToFileURL } = require('node:url')

// 串行队列：mdize 实例不保证并发安全，请求按到达顺序逐个处理。
let chain = Promise.resolve()
let mdizeCtor = null

parentPort.on('message', (data) => {
  chain = chain.then(async () => {
    try {
      // pdfjs（mdize 解析 PDF 用）依赖 DOMMatrix。worker 是独立 JS 环境，
      // 主进程注入的 polyfill 不会带过来，这里按需补一次。
      if (!('DOMMatrix' in globalThis)) {
        try {
          const polyfill = require(data.polyfillPath || '@thednp/dommatrix')
          globalThis.DOMMatrix = polyfill.default || polyfill
        } catch {}
      }
      if (!mdizeCtor) {
        const mod = await import(pathToFileURL(data.entry).href)
        mdizeCtor = mod.Mdize || (mod.default && mod.default.Mdize)
        if (!mdizeCtor) throw new Error('mdize 未导出 Mdize')
      }
      const mdize = new mdizeCtor()
      const result = await mdize.convertBuffer(Buffer.from(data.buffer), data.options)
      parentPort.postMessage({
        id: data.id,
        ok: true,
        markdown: result && result.markdown ? result.markdown : ''
      })
    } catch (e) {
      parentPort.postMessage({ id: data.id, ok: false, error: String((e && e.message) || e) })
    }
  })
})
`

/**
 * 解析纯 ESM 包的入口文件。
 *
 * 不能用 `require.resolve`：mdize 的 package.json 只定义了 `exports.import`，
 * CJS 侧会抛「No "exports" main defined」。也不能用 `import.meta.resolve`——
 * 主进程 bundle 输出为 CJS，import.meta 在运行期不存在。
 * 因此手工向上找 node_modules/<pkg>/package.json，按 exports 的 import 条件取入口。
 */
function resolveEsmEntry(pkg: string, fromFile: string): string {
  let dir = dirname(fromFile)
  for (;;) {
    const pkgJsonPath = join(dir, 'node_modules', pkg, 'package.json')
    if (existsSync(pkgJsonPath)) {
      const json = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as {
        exports?: string | Record<string, string | Record<string, string>>
        module?: string
        main?: string
      }
      const exp = json.exports
      let rel: string | undefined
      if (typeof exp === 'string') rel = exp
      else if (exp) {
        const root = exp['.'] ?? exp
        rel =
          typeof root === 'string'
            ? root
            : (root?.import ?? root?.default ?? (root as Record<string, string>)['node'])
      }
      rel = rel || json.module || json.main
      if (!rel) throw new Error(`${pkg} 未声明可用的入口`)
      return isAbsolute(rel) ? rel : resolve(dirname(pkgJsonPath), rel)
    }
    const parent = dirname(dir)
    if (parent === dir) throw new Error(`找不到 ${pkg}（从 ${fromFile} 向上查找）`)
    dir = parent
  }
}

function rejectAll(err: Error): void {
  for (const [, p] of pending) {
    clearTimeout(p.timer)
    p.reject(err)
  }
  pending.clear()
}

function ensureWorker(): Worker {
  if (worker) return worker
  const created = new Worker(WORKER_SOURCE, { eval: true })
  // 线程崩了要立刻把等待方全部唤醒，否则调用方会等到自己的超时才收到错误
  created.on('error', (err) => {
    log.error('解析线程异常', { error: err.message })
    if (worker === created) worker = null
    rejectAll(new Error(`解析线程异常：${err.message}`))
  })
  created.on('exit', (code) => {
    if (worker === created) worker = null
    if (code !== 0) rejectAll(new Error(`解析线程退出（code ${code}）`))
  })
  created.on('message', (msg: { id?: number; ok: boolean; markdown?: string; error?: string }) => {
    // 按 id 匹配：worker 内是串行队列，但错误/超时可能让顺序与主线程的等待集合错位
    const id = typeof msg.id === 'number' ? msg.id : pending.keys().next().value
    if (typeof id !== 'number') return
    const p = pending.get(id)
    pending.delete(id)
    if (!p) return
    clearTimeout(p.timer)
    if (msg.ok) p.resolve(msg.markdown ?? '')
    else p.reject(new Error(msg.error || '解析失败'))
  })
  created.unref()
  worker = created
  return created
}

/**
 * 在 worker 里解析文档。失败（线程无法创建 / 崩溃 / 超时）一律 reject，
 * 由调用方决定是否回退主线程解析。
 */
export function extractInWorker(
  buffer: Uint8Array,
  filename: string,
  options: Record<string, unknown>,
  timeoutMs = DEFAULT_PARSE_TIMEOUT_MS
): Promise<string> {
  let target: Worker
  try {
    target = ensureWorker()
  } catch (err) {
    return Promise.reject(err instanceof Error ? err : new Error(String(err)))
  }

  const requireBase = pathToFileURL(__filename).href
  let entry: string
  let polyfillPath = ''
  try {
    // worker 里用同一个 base 解析 mdize，保证打包态（asar 内）也能找到
    entry = resolveEsmEntry('mdize', __filename)
  } catch (err) {
    return Promise.reject(err instanceof Error ? err : new Error(String(err)))
  }
  try {
    // DOMMatrix polyfill 也交给 worker 自己 require：worker 的 require 基准不是主进程目录
    polyfillPath = createRequire(requireBase).resolve('@thednp/dommatrix')
  } catch {
    // 解析不到就交给 worker 内的兜底 require（主线程回退路径仍可用）
  }

  return new Promise<string>((resolve, reject) => {
    const id = ++seq
    const timer = setTimeout(() => {
      pending.delete(id)
      // 超时说明线程卡在死循环 / 超大解压：直接杀掉重建，不能只 reject 留个坏线程
      log.warn('文档解析超时，终止解析线程', { filename, timeoutMs })
      const dead = worker
      worker = null
      void dead?.terminate()
      rejectAll(new Error(`文档解析超时（>${Math.round(timeoutMs / 1000)}s）`))
    }, timeoutMs)
    pending.set(id, { resolve, reject, timer })
    try {
      target.postMessage({ id, buffer, options, entry, polyfillPath })
    } catch (err) {
      pending.delete(id)
      clearTimeout(timer)
      reject(err instanceof Error ? err : new Error(String(err)))
    }
  })
}

/** 应用退出时收尾（避免残留线程阻止进程退出）。 */
export function disposeDocParseWorker(): void {
  rejectAll(new Error('应用正在退出'))
  const dead = worker
  worker = null
  void dead?.terminate()
}
