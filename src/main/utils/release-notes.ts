/**
 * 更新说明归一化：把各种来源的发布说明整理成「可直接放进 <pre> 的纯文本」。
 *
 * 为什么需要这一步：设置页拿到的 releaseNotes 不是我们写的那个 Markdown 文件，
 * electron-updater 走的是 GitHub 的 releases.atom，`<content>` 是 GitHub 已经渲染好的
 * HTML（`<h2>`、`<ul><li>`、`<code>`）。直接塞进 `<pre>` 就是用户看到的一屏标签。
 * 而其他更新源（如 latest*.yml 里手写的说明）给的是纯文本或 Markdown，形态并不统一。
 *
 * 因此这里只做一件事：**丢掉所有标记，保留文字与层级**——
 * - HTML：块级标签转换行、`<li>` 转 `· `、其余标签剥离、实体解码；
 * - Markdown：去掉标题井号、加粗/行内代码标记，列表项同样转 `· `；
 * - 最后统一收敛空行，避免出现成片空白。
 *
 * 不做 HTML 透传是刻意的：说明来自仓库外部内容，渲染层用 `v-html` 等于把任意标签
 * 交给页面执行；这个面板只需要让人读懂改了什么，不需要样式。
 */

/** 常见命名实体（GitHub 输出以这几种为主，其余按 `&#...;` 数字实体处理）。 */
const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  middot: '·',
  rsquo: '’',
  lsquo: '‘',
  ldquo: '“',
  rdquo: '”'
}

/** 解码 HTML 实体：命名实体查表，数字实体按码位还原，未知的原样保留。 */
function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, code: string) => {
    if (code.startsWith('#')) {
      const isHex = code[1] === 'x' || code[1] === 'X'
      const value = isHex ? Number.parseInt(code.slice(2), 16) : Number.parseInt(code.slice(1), 10)
      if (!Number.isFinite(value) || value <= 0 || value > 0x10ffff) return whole
      try {
        return String.fromCodePoint(value)
      } catch {
        return whole
      }
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? whole
  })
}

/** 判断一段说明是不是 HTML：只要有已知的块级/行内标签就当 HTML 处理。 */
function looksLikeHtml(text: string): boolean {
  return /<\/?(?:h[1-6]|ul|ol|li|p|div|br|hr|pre|blockquote|table|tr|td|th|strong|b|em|i|code|a|span)\b[^>]*>/i.test(
    text
  )
}

/**
 * HTML → 纯文本：保留段落与列表层级，丢弃所有样式与标签。
 * 标题用【】包起来——纯文本没有字号差异，靠符号区分「这是小节」成本最低。
 */
function htmlToText(html: string): string {
  return (
    html
      // 整段丢弃：脚本、样式、注释（内容对读者无意义，且不该被解码成正文）
      .replace(/<script\b[\s\S]*?<\/script>/gi, '')
      .replace(/<style\b[\s\S]*?<\/style>/gi, '')
      .replace(/<!--[\s\S]*?-->/g, '')
      // 源码里的换行只是格式化噪音（GitHub 生成的 HTML 如此），先并成空格，
      // 否则「<br> + 换行」会叠成两个换行，列表项中间凭空多出空行
      .replace(/[ \t]*\r?\n[ \t]*/g, ' ')
      .replace(/<h[1-6]\b[^>]*>/gi, '\n【')
      .replace(/<\/h[1-6]\s*>/gi, '】')
      // 列表项只在本行开头加标记，</li> 不再换行，避免列表项之间出现空行
      .replace(/<li\b[^>]*>/gi, '\n· ')
      .replace(/<\/li\s*>/gi, '')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(?:p|div|ul|ol|pre|blockquote|tr|table)\s*>/gi, '\n')
      // 剩余标签一律剥离（含行内 strong/code/a，只留文字）
      .replace(/<[^>]+>/g, '')
  )
}

/** Markdown → 纯文本：只去标记，不做排版还原。 */
function markdownToText(md: string): string {
  return (
    md
      // 缩进的续行（硬换行）并入上一行：说明文件按 80 列折行，展示时不需要折行
      .replace(/\n[ \t]+(?=\S)/g, ' ')
      .replace(/^\s{0,3}#{1,6}\s+(.+)$/gm, '【$1】')
      .replace(/^\s{0,3}>\s?/gm, '')
      .replace(/^\s*([-*_])\1{2,}\s*$/gm, '')
      .replace(/^\s*[-*+]\s+/gm, '· ')
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '$1（$2）')
      .replace(/(\*\*|__)(.+?)\1/g, '$2')
      .replace(/(\*|_)(.+?)\1/g, '$2')
      .replace(/`([^`]+)`/g, '$1')
  )
}

/**
 * 统一收敛空白：去掉行尾空格、压缩连续空行到最多一个、整体 trim。
 * 列表项紧贴在前一行（标题或上一项）之后，不留空行——面板只有 160px 高，
 * 一个项目占两行就看不完了。
 */
function normalizeWhitespace(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/^[ \t]+/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\n{2,}(?=[·【])/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim()
}

/** 入口：任意形态的发布说明 → 可直接展示的纯文本。空输入返回 undefined。 */
export function releaseNotesToText(raw: string | undefined | null): string | undefined {
  const input = (raw ?? '').trim()
  if (!input) return undefined
  // 先解码再判形态：releases.atom 里的 HTML 是 XML 转义过的（&lt;h2&gt;），
  // 若先判形态会把标签当正文，解码后反而把标签漏给用户。
  const decoded = decodeEntities(input)
  const text = looksLikeHtml(decoded) ? htmlToText(decoded) : markdownToText(decoded)
  const normalized = normalizeWhitespace(decodeEntities(text))
  return normalized || undefined
}
