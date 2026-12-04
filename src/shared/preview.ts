/**
 * 文件预览：类型判定、体量上限与 URL 约定（main / renderer 共用）。
 *
 * 背景：产物生成交给技能脚本后，「生成出来的东西能不能看」成了应用自己的事。
 * 预览只解决**看一眼**，不替代编辑：能在应用内渲染的（图片 / HTML / Markdown / 文本）
 * 直接渲染，Office 与 PDF 走文本提取 + 「用系统程序打开」，避免为预览引入一整套排版引擎。
 *
 * 安全边界（配合 infra/file-protocol.ts 与渲染层的沙箱 iframe）：
 * - HTML 一律在 `sandbox` iframe 里打开：脚本可跑（图表类产物需要），但 origin 是 opaque，
 *   读不到应用存储、也读不到同协议的其它本地文件；
 * - Markdown 由主进程消毒后返回（原始 HTML 全转义、链接限 http/https），渲染层直接 v-html；
 * - 图片走 <img>，SVG 内的脚本不会执行。
 */

export type PreviewKind = 'image' | 'html' | 'markdown' | 'text' | 'pdf' | 'office' | 'unsupported'

/** 预览面板顶部标签用。 */
export const PREVIEW_KIND_LABELS: Record<PreviewKind, string> = {
  image: '图片',
  html: '网页',
  markdown: 'Markdown',
  text: '文本',
  pdf: 'PDF',
  office: 'Office',
  unsupported: '不支持预览'
}

/** 体量上限：预览是「看一眼」，不该因为一个 500MB 的日志把内存打满。 */
export const PREVIEW_LIMITS = {
  /** 图片（二进制直出）。 */
  imageBytes: 25 * 1024 * 1024,
  /** HTML 页面（按文件读取后直出）。 */
  htmlBytes: 12 * 1024 * 1024,
  /** 纯文本 / Markdown 读取上限（超出截断）。 */
  textBytes: 512 * 1024,
  /** Office / PDF 解析上限（mdize 解析耗时与内存都随体积上涨）。 */
  documentBytes: 40 * 1024 * 1024
} as const

/** 文本类内容的最大展示字符数（与 doc-parser 的解析上限保持一致）。 */
export const MAX_PREVIEW_TEXT_CHARS = 300_000

const IMAGE_EXTS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.bmp',
  '.avif',
  '.ico',
  '.svg'
])

const HTML_EXTS = new Set(['.html', '.htm', '.xhtml'])

const MARKDOWN_EXTS = new Set(['.md', '.markdown', '.mdx'])

const PDF_EXTS = new Set(['.pdf'])

/** mdize 能解析的 Office 格式（旧版 doc/xls/ppt 是二进制私有格式，解析不了）。 */
const OFFICE_EXTS = new Set(['.docx', '.xlsx', '.pptx'])

const TEXT_EXTS = new Set([
  '.txt',
  '.log',
  '.json',
  '.jsonc',
  '.json5',
  '.yaml',
  '.yml',
  '.toml',
  '.ini',
  '.cfg',
  '.conf',
  '.env',
  '.properties',
  '.csv',
  '.tsv',
  '.xml',
  '.css',
  '.scss',
  '.less',
  '.js',
  '.mjs',
  '.cjs',
  '.ts',
  '.tsx',
  '.jsx',
  '.vue',
  '.svelte',
  '.py',
  '.rb',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.swift',
  '.c',
  '.h',
  '.cpp',
  '.hpp',
  '.cs',
  '.php',
  '.sh',
  '.bash',
  '.zsh',
  '.fish',
  '.ps1',
  '.bat',
  '.sql',
  '.graphql',
  '.gql',
  '.proto',
  '.diff',
  '.patch'
])

/** 无扩展名但按文本处理的常见文件。 */
const TEXT_FILENAMES = new Set([
  'dockerfile',
  'makefile',
  'procfile',
  'gemfile',
  'brewfile',
  'license',
  'readme',
  'changelog',
  '.gitignore',
  '.gitattributes',
  '.npmrc',
  '.editorconfig',
  '.prettierrc',
  '.eslintrc'
])

/** 取小写扩展名（带点）；无扩展名返回空串。 */
export function extOf(pathOrName: string): string {
  const base = pathOrName.replace(/\\/g, '/').split('/').pop() ?? pathOrName
  const idx = base.lastIndexOf('.')
  // .gitignore 这类点开头的文件名不算扩展名
  if (idx <= 0) return ''
  return base.slice(idx).toLowerCase()
}

/** 按路径 / 文件名判定预览类型。 */
export function previewKindOf(pathOrName: string): PreviewKind {
  const base = (pathOrName.replace(/\\/g, '/').split('/').pop() ?? pathOrName).toLowerCase()
  const ext = extOf(base)
  if (IMAGE_EXTS.has(ext)) return 'image'
  if (HTML_EXTS.has(ext)) return 'html'
  if (MARKDOWN_EXTS.has(ext)) return 'markdown'
  if (PDF_EXTS.has(ext)) return 'pdf'
  if (OFFICE_EXTS.has(ext)) return 'office'
  if (TEXT_EXTS.has(ext) || TEXT_FILENAMES.has(base)) return 'text'
  return 'unsupported'
}

/** 该类型是否「能在应用内看到内容」（unsupported 之外都能，office/pdf 是文本形态）。 */
export function isPreviewable(kind: PreviewKind): boolean {
  return kind !== 'unsupported'
}

/** 各类预览的体量上限（字节）。 */
export function previewSizeLimit(kind: PreviewKind): number {
  switch (kind) {
    case 'image':
      return PREVIEW_LIMITS.imageBytes
    case 'html':
      return PREVIEW_LIMITS.htmlBytes
    case 'text':
    case 'markdown':
      return PREVIEW_LIMITS.textBytes
    case 'pdf':
    case 'office':
      return PREVIEW_LIMITS.documentBytes
    default:
      return 0
  }
}

/**
 * 本地绝对路径 → 预览协议 URL（appfile://local/<绝对路径>）。
 *
 * 路径逐段 encode：空格、中文、`#`、`?` 都不会截断 URL；保留 `/` 结构，让页面里的
 * 相对引用（`./img/a.png`）能按文件系统的层级自然解析。
 */
export function toPreviewUrl(absPath: string): string {
  const posix = absPath.replace(/\\/g, '/')
  const withSlash = posix.startsWith('/') ? posix : `/${posix}`
  const encoded = withSlash
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')
  return `appfile://local${encoded}`
}

/** 预览协议 URL → 本地绝对路径（Windows 去掉盘符前的多余 `/`）。 */
export function fromPreviewUrl(url: string): string {
  const parsed = new URL(url)
  const decoded = decodeURIComponent(parsed.pathname)
  if (/^\/[a-zA-Z]:\//.test(decoded)) return decoded.slice(1)
  return decoded
}

/** 预览面板展示的字节数（B / KB / MB）。 */
export function formatPreviewSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/**
 * 一次预览请求的结果（主进程 → 渲染层）。
 * 只按 kind 填对应字段：image/html 用 url；markdown 用 html；text 用 text；
 * office/pdf 用 extractedText。
 */
export interface PreviewInfo {
  kind: PreviewKind
  /** 本地绝对路径。 */
  path: string
  name: string
  ext: string
  size: number
  /** image / html：预览协议 URL。 */
  url?: string
  /** markdown：主进程消毒后的 HTML（渲染层 v-html）。 */
  html?: string
  /** text：UTF-8 原文（超出上限截断）。 */
  text?: string
  /** pdf / office：解析出的 Markdown 文本。 */
  extractedText?: string
  /** 内容是否被截断。 */
  truncated?: boolean
  /** 面向用户的补充说明（如「仅预览文本」「旧版格式不支持解析」）。 */
  note?: string
}
