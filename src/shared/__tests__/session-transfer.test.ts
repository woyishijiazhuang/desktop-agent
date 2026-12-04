import { describe, expect, it } from 'vitest'
import { SessionImportError, parseSessionTransfer } from '@shared/session-transfer'

/** 一份与真实导出格式一致的最小样本。 */
function sampleExport(): Record<string, unknown> {
  return {
    app: '桌面助手',
    appVersion: '1.2.0',
    exportedAt: '2026-12-01T00:00:00.000Z',
    session: {
      id: 'source-session',
      title: '重构会话压缩',
      status: 'active',
      workdir: '/tmp/project',
      model: 'deepseek-chat',
      thinkingLevel: 'high',
      systemPrompt: '你是助手',
      compressSummary: '旧摘要',
      compressLastIndex: 3,
      plan: '先读代码',
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_100_000,
      lastActiveAt: 1_700_000_100_000
    },
    messages: [
      {
        id: 1,
        role: 'user',
        content: [{ type: 'text', text: '你好' }],
        timestamp: 1_700_000_000_100
      },
      {
        id: 2,
        role: 'assistant',
        content: [{ type: 'text', text: '你好，有什么可以帮你' }],
        timestamp: 1_700_000_000_200,
        metadata: { model: 'deepseek-chat' }
      },
      {
        id: 3,
        role: 'toolResult',
        content: 'ok',
        toolCallId: 'call_1',
        toolName: 'bash',
        timestamp: 1_700_000_000_300
      }
    ]
  }
}

describe('parseSessionTransfer', () => {
  it('解析标准导出文件，保留元信息与消息顺序', () => {
    const data = parseSessionTransfer(sampleExport())
    expect(data.title).toBe('重构会话压缩')
    expect(data.systemPrompt).toBe('你是助手')
    expect(data.thinkingLevel).toBe('high')
    expect(data.plan).toBe('先读代码')
    expect(data.createdAt).toBe(1_700_000_000_000)
    expect(data.messages).toHaveLength(3)
    expect(data.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'toolResult'])
    expect(data.messages[2].toolName).toBe('bash')
    expect(data.warnings).toEqual([])
  })

  it('字符串 content 与缺失字段按兜底处理', () => {
    const data = parseSessionTransfer({
      messages: [{ role: 'user', content: '纯文本' }, { role: 'assistant' }]
    })
    expect(data.title).toBe('导入的会话')
    expect(data.systemPrompt).toBeNull()
    expect(data.messages[0].content).toBe('纯文本')
    expect(data.messages[1].content).toBe('')
    expect(data.messages[1].timestamp).toBeGreaterThan(0)
    expect(data.messages[1].metadata).toBeNull()
  })

  it('跳过 system 与未知角色，并给出告警', () => {
    const data = parseSessionTransfer({
      messages: [
        { role: 'system', content: '旧提示词' },
        { role: 'user', content: 'hi' },
        { role: 'custom-ui', content: 'x' },
        { role: 'tool', content: 'tool output' }
      ]
    })
    expect(data.messages.map((m) => m.role)).toEqual(['user', 'toolResult'])
    expect(data.warnings[0]).toContain('2 条')
  })

  it('全部消息不可用时抛出导入错误', () => {
    expect(() => parseSessionTransfer({ messages: [{ role: 'system', content: 'x' }] })).toThrow(
      SessionImportError
    )
  })

  it('拒绝非对象、缺 messages 与批量格式', () => {
    expect(() => parseSessionTransfer(null)).toThrow('不是有效的 JSON 对象')
    expect(() => parseSessionTransfer({ session: { title: 'x' } })).toThrow('缺少 messages')
    expect(() => parseSessionTransfer({ sessions: [{}], messages: [] })).toThrow('批量导入')
  })

  it('session 内嵌 messages 也可识别（宽松兼容）', () => {
    const data = parseSessionTransfer({
      session: { title: '内嵌', messages: [{ role: 'user', content: 'hi' }] }
    })
    expect(data.title).toBe('内嵌')
    expect(data.messages).toHaveLength(1)
  })
})
