import { Marked } from 'marked'

/**
 * 安全的 Markdown → HTML 渲染器（会话导出、文件预览共用）。
 *
 * 模型输出与本地文档都可能夹带原始 HTML。marked 默认透传 HTML，直接塞进页面
 * 等于把任意标签（含脚本、伪造样式）交给渲染层执行，因此这里统一改渲染器：
 * - 原始 HTML 一律转义为文本；
 * - 链接只放行 http / https / mailto，其余（javascript:、file: 等）降级为纯文本；
 * - 图片只保留 data: 内嵌（file: 引用在导出/预览里拿不到二进制，显示占位）。
 *
 * 输出可安全用于 `v-html`（renderer）或写进自包含 HTML 文件（导出）。
 */

export function escapeHtml(input: string): string {
  return input
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** 只放行 http/https/mailto，其余（javascript: 等）降级为纯文本。 */
function safeUrl(href: string): string | null {
  const trimmed = href.trim()
  if (/^(https?:|mailto:)/i.test(trimmed)) return trimmed
  return null
}

const md = new Marked({ gfm: true, breaks: true })

md.use({
  renderer: {
    // 原始 HTML 一律转义（marked 默认透传，分享/预览时会跑脚本）
    html(token) {
      return escapeHtml(token.text ?? '')
    },
    link(token) {
      const text = this.parser.parseInline(token.tokens)
      const href = safeUrl(token.href ?? '')
      if (!href) return text
      return `<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer noopener">${text}</a>`
    },
    image(token) {
      const src = token.href ?? ''
      // data URL 内嵌图可以保留；file: 引用拿不到二进制，显示占位
      if (/^data:image\//i.test(src)) {
        return `<img src="${escapeHtml(src)}" alt="${escapeHtml(token.text ?? '图片')}" />`
      }
      return `<span class="ph">[图片：${escapeHtml(token.text || '未包含在预览中')}]</span>`
    }
  }
})

/** Markdown → 消毒后的 HTML。 */
export function renderSafeMarkdown(text: string): string {
  return md.parse(text) as string
}
