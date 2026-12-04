import { describe, expect, it } from 'vitest'
import { sessionToHtml } from '../session-html'
import type { Message, Session } from '../../database/types'

/**
 * 单页 HTML 导出的关键行为：
 * 1) 自包含（样式内联、无外部资源）；
 * 2) 不执行消息里的原始 HTML（防分享后被注入脚本）；
 * 3) 附件图片（file: 引用）降级为占位而非坏图；
 * 4) 工具调用/思考折叠展示，工具结果走等宽块。
 */

function makeSession(overrides: Partial<Session> = {}): Session {
  const now = new Date(2026, 11, 4, 10, 0).getTime()
  return {
    id: 's1',
    title: '会话标题',
    status: 'active',
    workdir: '/tmp/work',
    model: null,
    thinkingLevel: null,
    systemPrompt: null,
    resolvedSystemPrompt: null,
    parentSessionId: null,
    compressSummary: null,
    compressLastIndex: null,
    compressVersion: 0,
    deletedAt: null,
    pinned: false,
    archived: false,
    plan: null,
    createdAt: now,
    updatedAt: now,
    lastActiveAt: now,
    ...overrides
  }
}

function makeMessage(partial: Partial<Message>): Message {
  return {
    id: 1,
    sessionId: 's1',
    role: 'user',
    content: '',
    toolCallId: null,
    toolName: null,
    model: null,
    provider: null,
    finishReason: null,
    timestamp: new Date(2026, 11, 4, 10, 5).getTime(),
    metadata: null,
    ...partial
  } as Message
}

function render(messages: Message[]): string {
  return sessionToHtml(makeSession(), messages, { appVersion: '1.2.0', exportedAt: 1 })
}

describe('sessionToHtml', () => {
  it('输出完整文档：标题、消息数、内联样式、页脚版本', () => {
    const html = render([makeMessage({ content: '你好' })])
    expect(html.startsWith('<!doctype html>')).toBe(true)
    expect(html).toContain('<title>会话标题</title>')
    expect(html).toContain('1 条消息')
    expect(html).toContain('<style>')
    expect(html).toContain('桌面助手 v1.2.0')
    // 无外部资源引用
    expect(html).not.toMatch(/<(script|link)[^>]*(src|href)=/)
  })

  it('消息里的原始 HTML 被转义，不会变成可执行标签', () => {
    const html = render([
      makeMessage({ content: '看这个 <script>alert(1)</script> 和 <img src=x onerror=alert(2)>' })
    ])
    expect(html).not.toContain('<script>alert(1)</script>')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    // 标签被转义后只剩文字，不会生成可触发事件属性的元素
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;img src=x onerror=alert(2)&gt;')
  })

  it('Markdown 正常渲染：标题、代码块、列表', () => {
    const html = render([
      makeMessage({ content: '# 小标题\n\n- a\n- b\n\n```js\nconst x = 1\n```' })
    ])
    expect(html).toContain('<h1>小标题</h1>')
    expect(html).toContain('<li>a</li>')
    expect(html).toContain('language-js')
  })

  it('file: 图片降级为占位，data: 图片保留', () => {
    const html = render([
      makeMessage({
        content: [
          { type: 'text', text: '![截图](file:abc123)' },
          { type: 'text', text: '![内联](data:image/png;base64,iVBORw0KGgo=)' }
        ]
      })
    ])
    expect(html).toContain('class="ph"')
    expect(html).toContain('data:image/png;base64,iVBORw0KGgo=')
  })

  it('javascript: 链接被降级为纯文本', () => {
    const html = render([makeMessage({ content: '[点我](javascript:alert(1))' })])
    expect(html).not.toContain('href="javascript:')
    expect(html).toContain('点我')
  })

  it('思考过程与工具调用折叠展示，工具结果走等宽块', () => {
    const html = render([
      makeMessage({
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: '先读文件' },
          { type: 'toolCall', name: 'read_file', args: { path: '/tmp/a.md' } },
          { type: 'text', text: '读完了' }
        ]
      }),
      makeMessage({ role: 'toolResult', content: [{ type: 'text', text: '文件内容' }] })
    ])
    expect(html).toContain('思考过程')
    expect(html).toContain('工具调用 · read_file')
    expect(html).toContain('/tmp/a.md')
    expect(html).toContain('class="msg msg--tool"')
    expect(html).toContain('<pre class="raw"><code>文件内容</code></pre>')
  })

  it('空会话给出占位文案而不是空文档', () => {
    expect(render([])).toContain('该会话没有消息')
  })
})
