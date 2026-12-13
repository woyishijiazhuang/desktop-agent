import { IpcService } from 'electron-ipc-service'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createLogger } from '../utils/log'

const execFileAsync = promisify(execFile)
const log = createLogger('git')

export interface GitInfo {
  /** 工作区是否是一个 git 仓库（否则输入框不显示分支）。 */
  repo: boolean
  /** 当前分支名；detached HEAD 时为空。 */
  branch?: string
  /** 是否处于 detached HEAD（显示短 commit 而不是分支名）。 */
  detached?: boolean
  /** 是否有未提交的已跟踪改动（未跟踪文件不计，避免大仓库 status 过慢）。 */
  dirty?: boolean
}

const CACHE_MS = 3000
const GIT_TIMEOUT_MS = 2000

const cache = new Map<string, { at: number; info: GitInfo }>()
const inflight = new Map<string, Promise<GitInfo>>()

/**
 * 工作区 git 状态（输入框的分支胶囊用）。
 *
 * 只做只读查询，不改仓库；每次调用最多起两个 git 进程（rev-parse + status），
 * 同一个 workdir 3 秒内复用结果，避免流式输出期间频繁重渲染把进程打满。
 *
 * 为什么不用 `git status --porcelain` 全量：大仓库里未跟踪文件可能上万条，
 * 这里只关心「有没有未提交改动」这个布尔值，用 `-uno` 跳过未跟踪文件即可。
 */
export class GitService extends IpcService {
  static override readonly namespace = 'git'

  async info(workdir: string): Promise<GitInfo> {
    if (!workdir) return { repo: false }
    const hit = cache.get(workdir)
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.info
    const running = inflight.get(workdir)
    if (running) return running
    const task = readGitInfo(workdir)
      .then((info) => {
        cache.set(workdir, { at: Date.now(), info })
        return info
      })
      .finally(() => inflight.delete(workdir))
    inflight.set(workdir, task)
    return task
  }
}

async function git(workdir: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', workdir, ...args], {
    timeout: GIT_TIMEOUT_MS,
    // 关闭交互式提示：凭据/分页弹窗会让查询挂住直到超时
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_PAGER: 'cat' },
    // Windows 下不隐藏会为每次查询闪一个控制台窗口（分支胶囊会周期性查询）
    windowsHide: true
  })
  return stdout
}

async function readGitInfo(workdir: string): Promise<GitInfo> {
  try {
    const branch = (await git(workdir, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()
    let dirty = false
    try {
      const status = await git(workdir, ['status', '--porcelain', '--untracked-files=no'])
      dirty = status.trim().length > 0
    } catch {
      // status 失败不影响分支展示（例如 index 锁被占用），错误留给 rev-parse 之外的上层
    }
    if (branch === 'HEAD') {
      // detached HEAD：没有分支名，用短 commit 代替，避免界面上出现「HEAD」这种误导
      let short = ''
      try {
        short = (await git(workdir, ['rev-parse', '--short', 'HEAD'])).trim()
      } catch {
        short = ''
      }
      return { repo: true, branch: short || undefined, detached: true, dirty }
    }
    return { repo: true, branch, dirty }
  } catch (err) {
    // 不是仓库 / 没装 git / 目录不可访问：都按「无 git 信息」处理，不打扰用户
    log.debug('读取 git 信息失败（按非仓库处理）', { workdir, err: String(err) })
    return { repo: false }
  }
}
