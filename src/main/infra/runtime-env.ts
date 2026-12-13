import { spawn } from 'node:child_process'
import { accessSync, constants } from 'node:fs'
import { delimiter, join } from 'node:path'
import { RUNTIME_KINDS, type RuntimeInfo, type RuntimeKind } from '@shared/runtime-env'
import { getShellEnv } from '../utils/shell-env'
import { createLogger } from '../utils/log'

const log = createLogger('runtime-env')

/** 探测结果缓存时长：技能安装会显式失效，这里只兜住「用户新装了 Node 但没点重新检测」。 */
const CACHE_TTL_MS = 60_000
/** 单条 `--version` 探测超时（ms）：正常 <200ms，超时即视为异常并继续。 */
const PROBE_TIMEOUT_MS = 3_000
/** PATH 查找时最多尝试的目录数（避免异常超长 PATH 拖慢启动）。 */
const MAX_PATH_DIRS = 60

/** 可执行文件名候选（按优先级）：Windows 的 Python 通常是 py 启动器。 */
const RUNTIME_COMMANDS: Record<RuntimeKind, string[]> = {
  node: ['node'],
  python: ['python3', 'python', 'py']
}

/** 各类运行时未找到时的说明（区分「没装」与「装了但没进 PATH」）。 */
const NOT_FOUND_ERROR: Record<RuntimeKind, string> = {
  node: '未检测到可用的 Node.js（node 命令）',
  python: '未检测到可用的 Python（python3 / python 命令）'
}

let cache: { at: number; runtimes: Record<RuntimeKind, RuntimeInfo> } | null = null

/**
 * 探测本机运行时（带缓存）。
 * - PATH 取「应用自身环境 + 用户 shell 环境」合并后的结果：从 Dock / 开始菜单启动的
 *   打包应用只有极简 PATH，nvm / Homebrew / pyenv 装的 node、python 直接看不见。
 * - 不使用 shell 执行探测：避免引号转义与用户 rc 文件的副作用，也便于超时控制。
 * - force=true 跳过缓存（设置页「重新检测」按钮）。
 */
export async function detectRuntimes(force = false): Promise<Record<RuntimeKind, RuntimeInfo>> {
  if (!force && cache && Date.now() - cache.at < CACHE_TTL_MS) return cache.runtimes
  const result = {} as Record<RuntimeKind, RuntimeInfo>
  const infos = await Promise.all(RUNTIME_KINDS.map((kind) => probeRuntime(kind)))
  for (const info of infos) result[info.kind] = info
  cache = { at: Date.now(), runtimes: result }
  log.info('运行时探测完成', {
    node: result.node.found ? result.node.version : 'missing',
    python: result.python.found ? result.python.version : 'missing'
  })
  return result
}

/** 探测结果变化后调用（如用户点了重新检测、或装了新技能想刷新依赖视图）。 */
export function invalidateRuntimeCache(): void {
  cache = null
}

/** 探测单个运行时：PATH 查找 → （macOS 占位 guard）→ 逐个候选执行 --version 取版本。 */
async function probeRuntime(kind: RuntimeKind): Promise<RuntimeInfo> {
  const env = { ...process.env, ...(await getShellEnv()) } as Record<string, string>
  const bins = findExecutables(RUNTIME_COMMANDS[kind], env)
  if (bins.length === 0) return { kind, found: false, error: NOT_FOUND_ERROR[kind] }

  // macOS：未安装 Xcode Command Line Tools 时 /usr/bin/python3 只是系统占位 shim，
  // 一旦执行会弹出「安装命令行开发者工具」系统弹窗 —— 探测动作不该打扰用户。
  const macPlaceholder: string[] = []
  for (const bin of bins) {
    if (process.platform === 'darwin' && /\/usr\/bin\/python3?$/.test(bin)) {
      const cltReady = await hasCommandLineTools()
      if (!cltReady) {
        macPlaceholder.push(bin)
        continue
      }
    }
    const version = await probeVersion(bin, env)
    if (version) return { kind, found: true, command: bin, version }
  }

  if (macPlaceholder.length > 0) {
    return {
      kind,
      found: false,
      command: macPlaceholder[0],
      error: '系统自带的 python3 是占位程序，需先安装 Xcode Command Line Tools'
    }
  }
  // 候选都执行失败：报首个（优先级最高）候选，便于用户排查。
  // 典型场景：Windows 的 WindowsApps\python3.exe 是应用商店跳板，存在但 --version 失败，
  // 而后面真正可用的 python.exe / py.exe 仍应继续尝试（不能因为首个命中就放弃）。
  return {
    kind,
    found: false,
    command: bins[0],
    error: `找到 ${bins[0]}，但执行 --version 失败（可能损坏、无执行权限或为应用商店占位程序）`
  }
}

/** 在 PATH 中查找可执行文件（不依赖 shell 的 which，跨平台一致），按优先级返回全部候选。 */
function findExecutables(names: string[], env: Record<string, string>): string[] {
  const pathValue = env.PATH ?? env.Path ?? ''
  if (!pathValue) return []
  const exts =
    process.platform === 'win32'
      ? (env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean)
      : ['']
  const dirs = pathValue.split(delimiter).filter(Boolean).slice(0, MAX_PATH_DIRS)
  const out: string[] = []
  const seen = new Set<string>()
  const push = (candidate: string): void => {
    if (!candidate) return
    const key = process.platform === 'win32' ? candidate.toLowerCase() : candidate
    if (seen.has(key)) return
    seen.add(key)
    out.push(candidate)
  }
  for (const name of names) {
    for (const dir of dirs) {
      for (const ext of exts) {
        // Windows 下 .exe / .EXE 都要试；同时容忍不带扩展名的裸名
        for (const candidate of [
          ext ? join(dir, name + ext.toLowerCase()) : join(dir, name),
          ext ? join(dir, name + ext.toUpperCase()) : ''
        ]) {
          if (!candidate) continue
          try {
            accessSync(candidate, constants.X_OK)
            push(candidate)
          } catch {
            // 继续找下一个
          }
        }
      }
    }
  }
  return out
}

/** 执行 `<bin> --version` 并解析版本号；失败返回 null。 */
function probeVersion(bin: string, env: Record<string, string>): Promise<string | null> {
  return new Promise((resolve) => {
    let out = ''
    let settled = false
    const done = (value: string | null): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const child = spawn(bin, ['--version'], {
      stdio: ['ignore', 'pipe', 'pipe'],
      env,
      windowsHide: true
    })
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      done(null)
    }, PROBE_TIMEOUT_MS)
    child.stdout.on('data', (d: Buffer) => (out += d.toString('utf-8')))
    // Python 2.7 / 旧版 py 把版本打到 stderr
    child.stderr.on('data', (d: Buffer) => (out += d.toString('utf-8')))
    child.on('error', () => done(null))
    child.on('close', (code) => {
      if (code !== 0) return done(null)
      const m = out.match(/(\d+\.\d+(?:\.\d+)?)/)
      done(m ? m[1] : null)
    })
  })
}

/** macOS 是否已安装 Xcode Command Line Tools（`xcode-select -p` 成功即就绪，不触发弹窗）。 */
function hasCommandLineTools(): Promise<boolean> {
  return new Promise((resolve) => {
    const child = spawn('xcode-select', ['-p'], { stdio: ['ignore', 'pipe', 'ignore'] })
    let settled = false
    const done = (value: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(value)
    }
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      done(false)
    }, PROBE_TIMEOUT_MS)
    child.on('error', () => done(false))
    child.on('close', (code) => done(code === 0))
  })
}
