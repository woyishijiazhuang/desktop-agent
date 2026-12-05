import { app, shell } from 'electron'
import { IpcService } from 'electron-ipc-service'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { mkdir, open, stat } from 'node:fs/promises'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { normalizeAccelerator } from '@shared/accelerator'
import type { LocalFileInfo } from '@shared/artifacts'
import {
  MAX_PREVIEW_TEXT_CHARS,
  PREVIEW_LIMITS,
  extOf,
  formatPreviewSize,
  previewKindOf,
  parseSvgIntrinsicSize,
  previewSizeLimit,
  toPreviewUrl,
  type PreviewInfo
} from '@shared/preview'
import { getLogFilePath, clearLogFile, createLogger } from '../utils/log'
import { fileUrlToPath } from '../utils/file-url'
import { renderSafeMarkdown } from '../utils/safe-markdown'
import { readAndExtractDocument } from '../utils/doc-parser'
import { allowPreviewDir } from '../infra/preview-allowlist'
import { db } from '../database'
import { rendererClient } from '../infra/render-client'
import {
  applyGlobalShortcut,
  getGlobalShortcutStatus,
  type GlobalShortcutStatus
} from '../infra/global-shortcut'
import {
  SETTING_GLOBAL_SHORTCUT_ACCELERATOR,
  SETTING_GLOBAL_SHORTCUT_ENABLED
} from '../agent/types'

const log = createLogger('appService')

export class AppService extends IpcService {
  static override readonly namespace = 'app'

  getAppVersion(): string {
    return app.getVersion()
  }

  /**
   * 在系统默认浏览器打开外部链接。
   * 仅允许 http/https 协议，防止 file:/javascript: 等协议被利用。
   */
  async openExternal(url: string): Promise<void> {
    let protocol: string
    try {
      protocol = new URL(url).protocol
    } catch {
      throw new Error(`无效的 URL: ${url}`)
    }
    if (protocol !== 'https:' && protocol !== 'http:') {
      throw new Error(`仅支持 http/https 链接，收到: ${protocol}`)
    }
    log.info('在系统浏览器打开链接', { url })
    await shell.openExternal(url)
  }

  /**
   * 用系统默认程序打开本地文件/目录（渲染层点击 `[文字](file:///...)` markdown 链接）。
   * 渲染层只允许 file:// 协议的链接进入；此处再解码并校验为绝对路径，
   * 防止伪造协议（javascript: 等）或相对路径被利用。
   */
  async openLocalPath(fileUrl: string): Promise<void> {
    const path = AppService.localPathOf(fileUrl)
    log.info('打开本地文件', { fileUrl, path })
    const err = await shell.openPath(path)
    if (err) throw new Error(`无法打开文件: ${err}`)
  }

  /** 在系统文件管理器中定位文件（预览面板「在文件夹中显示」）。 */
  showItemInFolder(target: string): void {
    const path = AppService.localPathOf(target)
    shell.showItemInFolder(path)
  }

  /**
   * 预览本地文件（渲染层预览面板的数据入口）。
   *
   * 只做「看一眼」：图片 / HTML 交给预览协议 URL，Markdown 走主进程消毒后返回 HTML，
   * 纯文本直出（超限截断），PDF 与 Office 用 mdize 提取文本（完整排版仍需系统程序）。
   * 体量上限按类型区分，避免一个巨型日志把渲染进程拖死。
   */
  async previewFile(target: string): Promise<PreviewInfo> {
    const path = AppService.localPathOf(target)
    const info = await stat(path).catch(() => null)
    if (!info) throw new Error(`文件不存在或无法访问：${path}`)
    if (info.isDirectory()) throw new Error('目录不支持预览，请打开所在文件夹查看')
    if (!info.isFile()) throw new Error('仅支持预览普通文件')

    // 用户主动打开的文件 = 显式授权：把它所在目录加进 appfile:// 白名单，
    // HTML 产物的相对资源（./img/a.png）才能一起加载。没经这一步的文件，
    // 协议层一律 403（渲染层无法自行拼 URL 读任意路径）。
    allowPreviewDir(dirname(path))

    const kind = previewKindOf(path)
    const base: PreviewInfo = {
      kind,
      path,
      name: basename(path),
      ext: extOf(path),
      size: info.size
    }

    if (kind === 'image' || kind === 'html') {
      const limit = previewSizeLimit(kind)
      if (info.size > limit) {
        log.info('预览文件超过类型上限', { path, size: info.size, limit })
        return {
          ...base,
          note: `文件 ${formatPreviewSize(info.size)}，超过应用内预览上限 ${formatPreviewSize(limit)}，请用系统程序打开。`
        }
      }
      // SVG 常常只有 viewBox 没有宽高，浏览器会按可用宽度铺满——
      // 把固有尺寸带给渲染层，「原始大小」才能画出真实像素
      const svgSize =
        extOf(path) === '.svg'
          ? parseSvgIntrinsicSize(
              await readTextHead(path, info.size, 4096).then((r) => r.text ?? '')
            )
          : null
      return {
        ...base,
        url: toPreviewUrl(path),
        ...(svgSize ? { intrinsicWidth: svgSize.width, intrinsicHeight: svgSize.height } : {})
      }
    }

    if (kind === 'markdown' || kind === 'text') {
      const { text, truncated } = await readTextHead(path, info.size, PREVIEW_LIMITS.textBytes)
      if (text === null) {
        return { ...base, note: '该文件不是文本（含二进制内容），无法在应用内预览。' }
      }
      return {
        ...base,
        ...(kind === 'markdown' ? { html: renderSafeMarkdown(text) } : { text }),
        truncated,
        ...(truncated ? { note: `内容较长，仅预览前 ${PREVIEW_LIMITS.textBytes / 1024}KB。` } : {})
      }
    }

    if (kind === 'pdf' || kind === 'office') {
      const limit = PREVIEW_LIMITS.documentBytes
      if (info.size > limit) {
        return {
          ...base,
          note: `文件 ${formatPreviewSize(info.size)}，超过解析上限 ${formatPreviewSize(limit)}，请用系统程序打开。`
        }
      }
      try {
        const extracted = await readAndExtractDocument(path)
        const text = extracted.slice(0, MAX_PREVIEW_TEXT_CHARS)
        return {
          ...base,
          extractedText: text,
          truncated: extracted.length > text.length,
          note:
            text.trim().length === 0
              ? '未能从该文件提取到文本，可能是纯图片/图表内容，请用系统程序打开查看。'
              : '这里是提取出的文本，完整排版（字体、表格样式、配色）请用系统程序打开。'
        }
      } catch (err) {
        log.warn('文档解析失败（预览降级）', {
          path,
          error: err instanceof Error ? err.message : String(err)
        })
        return {
          ...base,
          note: `解析失败：${err instanceof Error ? err.message : String(err)}。请用系统程序打开。`
        }
      }
    }

    return { ...base, note: '该类文件暂不支持在应用内预览，请用系统程序打开。' }
  }

  /**
   * 批量查看本地文件是否还在、多大、什么类型（消息里的「产物卡片」用）。
   *
   * 产物卡片的数据源是路径与回复里的链接，两者都可能已经失效（文件被删/被移动），
   * 因此渲染前统一 stat 一次：不存在的卡片直接不展示，避免点开才发现是空链接。
   * 只读 stat，不读内容，成本可控；单次上限 50 条防止被异常调用拖慢。
   */
  async inspectFiles(paths: string[]): Promise<LocalFileInfo[]> {
    const targets = paths.slice(0, 50)
    const results = await Promise.all(
      targets.map(async (target): Promise<LocalFileInfo | null> => {
        let path: string
        try {
          path = AppService.localPathOf(target)
        } catch {
          return null
        }
        const info = await stat(path).catch(() => null)
        const isFile = info?.isFile() === true
        return {
          path,
          name: basename(path),
          exists: isFile,
          size: isFile ? info!.size : 0,
          kind: previewKindOf(path),
          modifiedAt: isFile ? info!.mtimeMs : 0
        }
      })
    )
    return results.filter((r): r is LocalFileInfo => r !== null)
  }

  /**
   * 把渲染层传来的「file:// URL 或绝对路径」解析为本地绝对路径。
   * 只接受绝对路径：相对路径会随主进程 cwd 漂移，是路径穿越的常见入口。
   */
  private static localPathOf(target: string): string {
    const raw = target.startsWith('file://') ? fileUrlToPath(target) : target
    if (!raw || !isAbsolute(raw)) throw new Error(`无效的本地文件路径: ${target}`)
    return raw
  }

  // ==================== 开机自启 ====================

  /** Linux 自启 .desktop 文件名（固定 ASCII 名，避免中文文件名问题）。 */
  private static readonly linuxAutostartFile = 'desktop-agent.desktop'

  /** Linux 自启文件路径：$XDG_CONFIG_HOME/autostart 或 ~/.config/autostart
   *  （app.getPath('appData') 在 Linux 上即上述目录，与 XDG autostart 规范一致）。 */
  private static linuxAutostartFilePath(): string {
    return join(app.getPath('appData'), 'autostart', AppService.linuxAutostartFile)
  }

  /** Linux 自启的启动目标：AppImage 用 APPIMAGE 环境变量（运行时 execPath 是临时挂载点，路径不稳定），
   *  其余打包格式（deb 等）用可执行文件路径。 */
  private static linuxLaunchTarget(): string {
    return process.env.APPIMAGE ?? process.execPath
  }

  /**
   * 是否已设置为开机自启。
   * macOS/Windows 登录项状态由系统持久化；Linux 无原生支持，Electron API 为空操作，
   * 故改由 XDG autostart 目录下的 .desktop 文件判断。
   */
  getAutoLaunch(): boolean {
    if (process.platform === 'linux') {
      return existsSync(AppService.linuxAutostartFilePath())
    }
    return app.getLoginItemSettings().openAtLogin
  }

  /** 设置/取消开机自启。 */
  setAutoLaunch(enabled: boolean): void {
    if (process.platform === 'linux') {
      AppService.setLinuxAutoLaunch(enabled)
    } else {
      app.setLoginItemSettings({ openAtLogin: enabled })
    }
    log.info('设置开机自启', { enabled })
  }

  /** Linux：写/删 XDG autostart .desktop 文件实现开机自启。 */
  private static setLinuxAutoLaunch(enabled: boolean): void {
    const filePath = AppService.linuxAutostartFilePath()
    if (!enabled) {
      rmSync(filePath, { force: true })
      return
    }
    // 仅打包后允许写入（开发态 execPath 为 electron 二进制，自启指向它没有意义）
    if (!app.isPackaged) {
      log.warn('开发态下跳过 Linux 开机自启设置')
      return
    }
    const content =
      [
        '[Desktop Entry]',
        'Type=Application',
        `Name=${app.getName()}`,
        `Exec="${AppService.linuxLaunchTarget()}"`,
        'Terminal=false',
        'X-GNOME-Autostart-enabled=true'
      ].join('\n') + '\n'
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(filePath, content, 'utf-8')
  }

  // ==================== 日志与崩溃诊断 ====================

  /** 日志与崩溃目录路径（设置页展示与一键打开）。日志目录取 electron-log 实际运行目录。 */
  getDiagnosticsInfo(): { logDir: string; crashDumpsDir: string } {
    return {
      logDir: dirname(getLogFilePath()),
      crashDumpsDir: app.getPath('crashDumps')
    }
  }

  /** 在系统文件管理器中打开指定诊断目录（仅限日志/崩溃两类白名单目录）。 */
  async openDiagnosticsDir(which: 'logs' | 'crashes'): Promise<void> {
    const dir = which === 'logs' ? dirname(getLogFilePath()) : app.getPath('crashDumps')
    // 首次运行日志文件尚未创建时，先确保目录存在再打开
    await mkdir(dir, { recursive: true })
    log.info('打开诊断目录', { which, dir })
    const err = await shell.openPath(dir)
    if (err) throw new Error(`无法打开目录: ${err}`)
  }

  /** 清空日志文件内容（保留文件本身，日志继续写入）。 */
  clearLogs(): boolean {
    log.info('清空日志文件')
    return clearLogFile()
  }

  // ==================== 全局快捷键 ====================

  /** 当前全局快捷键配置与生效状态。 */
  getGlobalShortcut(): GlobalShortcutStatus {
    return getGlobalShortcutStatus()
  }

  /**
   * 保存并立即应用全局快捷键。
   * 组合键非法直接抛错；注册失败（被系统/其他应用占用）不修改已保存值之外的任何状态，
   * 通过返回值的 registered=false + error 告知前端，由用户换一个组合。
   */
  setGlobalShortcut(enabled: boolean, accelerator: string): GlobalShortcutStatus {
    const normalized = normalizeAccelerator(accelerator)
    if (!normalized) {
      throw new Error('快捷键格式无效：需要至少一个修饰键（Ctrl/⌘、Alt、Shift）加一个按键')
    }
    db.setSetting(SETTING_GLOBAL_SHORTCUT_ENABLED, enabled)
    db.setSetting(SETTING_GLOBAL_SHORTCUT_ACCELERATOR, normalized)
    const status = applyGlobalShortcut()
    // 多窗口同步：设置窗口保存后，各工作区窗口的设置 store 同步刷新
    rendererClient.settingsSync.settingChanged({
      key: SETTING_GLOBAL_SHORTCUT_ENABLED,
      value: enabled
    })
    rendererClient.settingsSync.settingChanged({
      key: SETTING_GLOBAL_SHORTCUT_ACCELERATOR,
      value: normalized
    })
    log.info('保存全局快捷键', { enabled, accelerator: normalized, registered: status.registered })
    return status
  }

  // ==================== 数据目录（整库迁移/备份） ====================

  /**
   * 本地数据存放信息：整机迁移时关闭应用后整体复制该目录即可（data.db + attachments）。
   * API Key 经 safeStorage 加密且密钥绑定当前系统账号，换机后需重新配置。
   */
  getStorageInfo(): { userDataDir: string; dbPath: string; attachmentsDir: string } {
    const userDataDir = app.getPath('userData')
    return {
      userDataDir,
      dbPath: join(userDataDir, 'data.db'),
      attachmentsDir: join(userDataDir, 'attachments')
    }
  }

  /** 在系统文件管理器中打开应用数据目录。 */
  async openDataDir(): Promise<void> {
    const dir = app.getPath('userData')
    await mkdir(dir, { recursive: true })
    log.info('打开数据目录', { dir })
    const err = await shell.openPath(dir)
    if (err) throw new Error(`无法打开目录: ${err}`)
  }
}

/**
 * 读取文件头部若干字节并判定是否为文本。
 * - 含 NUL 字节视为二进制（返回 text=null），不把乱码塞给渲染层；
 * - 超限只读上限字节，并由 truncated 告知调用方（避免整文件读入内存）。
 */
async function readTextHead(
  path: string,
  size: number,
  limit: number
): Promise<{ text: string | null; truncated: boolean }> {
  const length = Math.min(size, limit)
  if (length <= 0) return { text: '', truncated: false }
  const fh = await open(path, 'r')
  try {
    const buf = Buffer.alloc(length)
    const { bytesRead } = await fh.read(buf, 0, length, 0)
    const slice = buf.subarray(0, bytesRead)
    if (slice.includes(0)) return { text: null, truncated: false }
    return { text: slice.toString('utf-8'), truncated: size > length }
  } finally {
    await fh.close()
  }
}
