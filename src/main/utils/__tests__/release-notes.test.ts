import { describe, expect, it } from 'vitest'
import { releaseNotesToText } from '@main/utils/release-notes'

/**
 * 更新说明的两种真实来源：
 * 1) electron-updater 走 releases.atom，拿到的是 GitHub 渲染好的 HTML；
 * 2) 其他更新源 / 手写说明是 Markdown 或纯文本。
 * 回归目标是「面板里不出现任何标签与 Markdown 标记」，所以逐类断言输出。
 */

/** GitHub releases.atom 的 <content> 形态（节选自 v1.3.0）。 */
const ATOM_HTML = `<h2>新增</h2>
<ul>
<li><strong>「AI 辅助审核」权限档</strong>：输入框权限菜单从三档扩为四档。</li>
<li>破坏性命令（<code>rm -rf</code>、<code>sudo</code>）不参与审核。</li>
</ul>
<h2>工程</h2>
<ul>
<li>发版：打 tag 即自动创建 GitHub Release（<code>.github/workflows/release.yml</code>）。</li>
</ul>
<p>完整对比：<a href="https://github.com/x/y/compare/v1.2.0...v1.3.0">v1.2.0...v1.3.0</a></p>`

describe('releaseNotesToText', () => {
  it('HTML 说明：标签全部剥离，列表保留 · ，标题用【】', () => {
    expect(releaseNotesToText(ATOM_HTML)).toBe(
      [
        '【新增】',
        '· 「AI 辅助审核」权限档：输入框权限菜单从三档扩为四档。',
        '· 破坏性命令（rm -rf、sudo）不参与审核。',
        '【工程】',
        '· 发版：打 tag 即自动创建 GitHub Release（.github/workflows/release.yml）。',
        '完整对比：v1.2.0...v1.3.0'
      ].join('\n')
    )
  })

  it('不残留任何标签或实体', () => {
    const text = releaseNotesToText(ATOM_HTML) ?? ''
    expect(text).not.toMatch(/<[^>]+>/)
    expect(text).not.toContain('&')
  })

  it('XML 转义过的 HTML（atom 原始形态）同样能还原成文字', () => {
    const escaped = ATOM_HTML.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    expect(releaseNotesToText(escaped)).toBe(releaseNotesToText(ATOM_HTML))
  })

  it('硬换行（<br> 加源码换行）不会在列表项中间留下空行', () => {
    const html = '<ul>\n<li>第一段，<br>\n第二段续行</li>\n<li>下一项</li>\n</ul>'
    expect(releaseNotesToText(html)).toBe('· 第一段，\n第二段续行\n· 下一项')
  })

  it('HTML 实体解码（命名 + 数字）', () => {
    expect(releaseNotesToText('<p>a &amp; b &#39;d&#39; 中 &#x4e2d;</p>')).toBe("a & b 'd' 中 中")
  })

  it('要显示尖括号必须双重转义，单重转义按标记处理（与 HTML 语义一致）', () => {
    // &amp;lt; 解码一次得到 &lt;，再解码才成字面量 <
    expect(releaseNotesToText('<p>&amp;lt;div&amp;gt; 是块级标签</p>')).toBe('<div> 是块级标签')
    // 单重 &lt; 解码后就是真标签，会被剥掉
    expect(releaseNotesToText('<p>&lt;div&gt; 是块级标签</p>')).toBe('是块级标签')
  })

  it('Markdown 说明：去掉井号、加粗与行内代码标记，列表转 ·', () => {
    const md =
      '## 新增\n\n- **权限档**：扩为四档\n- 修复 `app.asar` 体积\n\n## 工程\n- 打 tag 即发版'
    expect(releaseNotesToText(md)).toBe(
      [
        '【新增】',
        '· 权限档：扩为四档',
        '· 修复 app.asar 体积',
        '【工程】',
        '· 打 tag 即发版'
      ].join('\n')
    )
  })

  it('Markdown 链接展开成「文字（地址）」而不是丢掉地址', () => {
    expect(releaseNotesToText('见 [对比](https://example.com/c) 一栏')).toBe(
      '见 对比（https://example.com/c） 一栏'
    )
  })

  it('纯文本原样保留，只收敛多余空行与行尾空格', () => {
    expect(releaseNotesToText('第一行   \n\n\n\n第二行  ')).toBe('第一行\n\n第二行')
  })

  it('脚本与样式整段丢弃，不把内容当正文', () => {
    expect(
      releaseNotesToText('<p>正文</p><script>alert(1)</script><style>p{color:red}</style>')
    ).toBe('正文')
  })

  it('空输入与纯空白返回 undefined（面板据此不渲染标题）', () => {
    expect(releaseNotesToText('')).toBeUndefined()
    expect(releaseNotesToText('   \n\n ')).toBeUndefined()
    expect(releaseNotesToText(undefined)).toBeUndefined()
  })
})
