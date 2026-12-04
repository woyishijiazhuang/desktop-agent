import { Marked } from 'marked'
import type { Message } from '../database/types'
import type { Session } from '../database/types'

/**
 * 会话 → 单页 HTML（离线快照，可直接发给别人看）。
 *
 * 设计要点：
 * - **自包含**：样式内联在 <style> 里，不引外部 CDN，断网也能正常显示；
 * - **不执行内容里的 HTML**：模型输出常含标签，统一转义后再按 Markdown 渲染，
 *   避免分享出去时在对方浏览器里跑脚本（marked 默认透传 HTML，这里改渲染器）；
 * - **附件图片不外带**：图片在库里只是 `file:` 引用，导出文件拿不到二进制，
 *   统一渲染为占位标签，避免对方看到一堆坏图。
 */

/** 工具结果/长文本的展示上限：分享用，不需要完整日志。 */
const MAX_BLOCK_CHARS = 8000

function escapeHtml(input: string): string {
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
    // 原始 HTML 一律转义（marked 默认透传，分享出去会跑脚本）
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
      return `<span class="ph">[图片：${escapeHtml(token.text || '未包含在导出文件中')}]</span>`
    }
  }
})

function renderMarkdown(text: string): string {
  return md.parse(text) as string
}

function truncate(text: string): string {
  if (text.length <= MAX_BLOCK_CHARS) return text
  return `${text.slice(0, MAX_BLOCK_CHARS)}\n…（已截断，共 ${text.length} 字符）`
}

const ROLE_LABEL: Record<string, string> = {
  user: '用户',
  assistant: '助手',
  toolResult: '工具结果'
}

function formatTime(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 单条消息正文：文本按 Markdown 渲染，思考与工具调用折叠展示。 */
function renderMessageBody(message: Message): string {
  if (message.role === 'toolResult') {
    const body = extractText(message.content) || '（无输出）'
    return `<pre class="raw"><code>${escapeHtml(truncate(body))}</code></pre>`
  }
  if (!Array.isArray(message.content)) {
    return `<div class="md">${renderMarkdown(String(message.content ?? ''))}</div>`
  }
  const chunks: string[] = []
  const texts: string[] = []
  for (const block of message.content as Record<string, unknown>[]) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string') {
      texts.push(block.text)
    } else if (block.type === 'thinking' && typeof block.thinking === 'string') {
      chunks.push(
        `<details class="fold"><summary>思考过程</summary><div class="md">${renderMarkdown(
          truncate(block.thinking)
        )}</div></details>`
      )
    } else if (block.type === 'toolCall') {
      const name = escapeHtml(String(block.name ?? 'tool'))
      const args = escapeHtml(truncate(JSON.stringify(block.args ?? {}, null, 2)))
      chunks.push(
        `<details class="fold"><summary>工具调用 · ${name}</summary><pre class="raw"><code>${args}</code></pre></details>`
      )
    }
  }
  if (texts.length > 0)
    chunks.unshift(`<div class="md">${renderMarkdown(texts.join('\n\n'))}</div>`)
  return chunks.join('\n')
}

/** 从消息内容里提取纯文本（工具结果降级用）。 */
function extractText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return (content as { type?: string; text?: string }[])
    .filter((b) => b?.type === 'text')
    .map((b) => b.text ?? '')
    .join('\n')
}

const STYLE = `
:root{color-scheme:light}
*{box-sizing:border-box}
body{margin:0;background:#f6f6f4;color:#1f1f1f;font:15px/1.7 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif}
.page{max-width:820px;margin:0 auto;padding:48px 24px 80px}
.doc-head{border-bottom:1px solid #e3e1dc;padding-bottom:16px;margin-bottom:28px}
.doc-head h1{margin:0 0 8px;font-size:24px;line-height:1.35;font-weight:600}
.meta{font-size:13px;color:#8a8880}
.msg{background:#fff;border:1px solid #e8e6e1;border-radius:12px;padding:16px 18px;margin-bottom:14px}
.msg--user{border-left:3px solid #378add}
.msg--assistant{border-left:3px solid #b7b5ae}
.msg--tool{border-left:3px solid #d0cec7;background:#fbfbfa}
.msg__head{display:flex;align-items:center;gap:10px;margin-bottom:10px}
.msg__role{font-size:12px;font-weight:600;letter-spacing:.02em;color:#5f5e5a}
.msg__role--user{color:#185fa5}
.msg__time{font-size:12px;color:#a3a19a}
.md>:first-child{margin-top:0}
.md>:last-child{margin-bottom:0}
.md h1,.md h2,.md h3{font-size:16px;margin:18px 0 8px;font-weight:600}
.md p{margin:8px 0}
.md ul,.md ol{margin:8px 0;padding-left:22px}
.md code{font-family:"SF Mono",Menlo,Consolas,monospace;font-size:12.5px;background:#f1efea;padding:1px 5px;border-radius:4px}
.md pre{background:#1f1f1f;color:#eae8e3;padding:12px 14px;border-radius:8px;overflow:auto}
.md pre code{background:none;color:inherit;padding:0}
.md blockquote{margin:10px 0;padding:2px 14px;border-left:3px solid #dcdad4;color:#5f5e5a}
.md table{border-collapse:collapse;width:100%;margin:12px 0;font-size:13.5px}
.md th,.md td{border:1px solid #e3e1dc;padding:6px 10px;text-align:left}
.md th{background:#f8f7f4}
.md img{max-width:100%;border-radius:8px}
.fold{margin:10px 0;border:1px dashed #e0ded7;border-radius:8px;padding:6px 12px;background:#fcfcfa}
.fold summary{cursor:pointer;font-size:12.5px;color:#7a7870;user-select:none}
.fold[open] summary{margin-bottom:8px}
pre.raw{background:#f4f3ef;color:#33322e;padding:12px;border-radius:8px;overflow:auto;font-size:12.5px;margin:8px 0}
.ph{display:inline-block;font-size:12.5px;color:#8a8880;background:#f1efea;border-radius:6px;padding:1px 7px}
.doc-foot{margin-top:36px;padding-top:14px;border-top:1px solid #e3e1dc;font-size:12px;color:#a3a19a}
@media print{body{background:#fff}.msg{break-inside:avoid;border-color:#ddd}}
`

/** 生成可直接保存/分享的单页 HTML。 */
export function sessionToHtml(
  session: Session,
  messages: Message[],
  meta: { appVersion: string; exportedAt?: number }
): string {
  const exportedAt = meta.exportedAt ?? Date.now()
  const sections = messages
    .map((m) => {
      const roleClass = m.role === 'user' ? 'user' : m.role === 'assistant' ? 'assistant' : 'tool'
      const label = ROLE_LABEL[m.role] ?? m.role
      return `<section class="msg msg--${roleClass}">
  <div class="msg__head"><span class="msg__role msg__role--${roleClass}">${escapeHtml(label)}</span><span class="msg__time">${formatTime(m.timestamp)}</span></div>
  ${renderMessageBody(m)}
</section>`
    })
    .join('\n')

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${escapeHtml(session.title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main class="page">
<header class="doc-head">
  <h1>${escapeHtml(session.title)}</h1>
  <div class="meta">${messages.length} 条消息 · 创建于 ${formatTime(session.createdAt)} · 导出于 ${formatTime(exportedAt)}</div>
</header>
${sections || '<p class="meta">（该会话没有消息）</p>'}
<footer class="doc-foot">由桌面助手 v${escapeHtml(meta.appVersion)} 导出 · 离线快照，附件图片未包含</footer>
</main>
</body>
</html>
`
}
