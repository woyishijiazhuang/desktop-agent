import type { AgentEvent } from '@earendil-works/pi-agent-core'
import { describe, expect, it, vi } from 'vitest'
import { LoopDetector } from '../loop-detector'

let callSeq = 0

function toolCall(name: string, args: Record<string, unknown>): unknown {
  return { type: 'toolCall', id: `call_${++callSeq}`, name, arguments: args }
}

/** 构造 turn_end 事件：只关心 message.content 里的工具调用，其余字段走最小占位。 */
function turnEnd(calls: unknown[]): AgentEvent {
  return {
    type: 'turn_end',
    message: {
      role: 'assistant',
      content: calls,
      api: 'openai-responses',
      provider: 'openai',
      model: 'test-model',
      usage: {},
      stopReason: 'stop',
      timestamp: 0
    },
    toolResults: []
  } as unknown as AgentEvent
}

function bash(command: string, reason = '执行命令'): unknown {
  return toolCall('bash', { command, reason })
}

function readFile(path: string): unknown {
  return toolCall('read_file', { path })
}

/** 逐轮喂入，返回首次触发的结果（未触发则为最后一次的 detected:false）。 */
function runTurns(
  detector: LoopDetector,
  turns: unknown[][]
): ReturnType<LoopDetector['feedEvent']> {
  let last = detector.feedEvent(turnEnd([]))
  for (const calls of turns) {
    last = detector.feedEvent(turnEnd(calls))
    if (last.detected) return last
  }
  return last
}

describe('LoopDetector 工具调用判定', () => {
  it('连续 6 条完全不同的 bash 命令不判循环', () => {
    const detector = new LoopDetector()
    const result = runTurns(detector, [
      [bash('pwd')],
      [bash('ls -la')],
      [bash('git status --short')],
      [bash('pnpm run lint')],
      [bash('grep -rn "foo" src')],
      [bash('node -e "console.log(1)"')]
    ])
    expect(result.detected).toBe(false)
    expect(detector.wasTriggered).toBe(false)
  })

  it('同一命令连续 5 次判定为循环并中止', () => {
    const abort = vi.fn()
    const detector = new LoopDetector()
    detector.setAbortFn(abort)
    const result = runTurns(detector, [
      [bash('pnpm run test')],
      [bash('pnpm run test')],
      [bash('pnpm run test')],
      [bash('pnpm run test')],
      [bash('pnpm run test')]
    ])
    expect(result.detected).toBe(true)
    expect(result.kind).toBe('same_tool_repeat')
    expect(result.message).toContain('pnpm run test')
    expect(abort).toHaveBeenCalledTimes(1)
  })

  it('命令相同但 reason 措辞不同，仍算重复（说明字段不参与指纹）', () => {
    const detector = new LoopDetector()
    const result = runTurns(detector, [
      [bash('pnpm build', '先跑一次构建')],
      [bash('pnpm build', '验证上次的改动')],
      [bash('pnpm build', '再确认下产物')],
      [bash('pnpm build', '构建失败后重试')],
      [bash('pnpm build', '最后一次尝试')]
    ])
    expect(result.detected).toBe(true)
    expect(result.kind).toBe('same_tool_repeat')
  })

  it('同一工具、不同参数（逐项读取多个文件）不判循环', () => {
    const detector = new LoopDetector()
    const result = runTurns(detector, [
      [readFile('/a.ts')],
      [readFile('/b.ts')],
      [readFile('/c.ts')],
      [readFile('/d.ts')],
      [readFile('/e.ts')],
      [readFile('/f.ts')]
    ])
    expect(result.detected).toBe(false)
  })

  it('多步序列 A→B 连续 3 次（参数全同）判定为序列循环', () => {
    const detector = new LoopDetector()
    const pair = (): unknown[] => [readFile('/same.ts'), bash('pnpm run test')]
    const result = runTurns(detector, [pair(), pair(), pair()])
    expect(result.detected).toBe(true)
    expect(result.kind).toBe('tool_call_loop')
  })

  it('多步序列只重复 2 次不判循环', () => {
    const detector = new LoopDetector()
    const pair = (): unknown[] => [readFile('/same.ts'), bash('pnpm run test')]
    const result = runTurns(detector, [pair(), pair()])
    expect(result.detected).toBe(false)
  })

  it('同名工具交替但参数在推进，不判序列循环', () => {
    const detector = new LoopDetector()
    const result = runTurns(detector, [
      [readFile('/a1.ts'), bash('cat a1.ts')],
      [readFile('/a2.ts'), bash('cat a2.ts')],
      [readFile('/a3.ts'), bash('cat a3.ts')]
    ])
    expect(result.detected).toBe(false)
  })

  it('窗口内同一调用占多数但被其他调用打断，仍判循环', () => {
    const detector = new LoopDetector()
    const result = runTurns(detector, [
      [bash('pnpm run test')],
      [bash('pnpm run test')],
      [bash('pnpm run test')],
      [bash('pnpm run test')],
      [readFile('/progress.ts')],
      [bash('pnpm run test')]
    ])
    expect(result.detected).toBe(true)
    expect(result.kind).toBe('same_tool_repeat')
    expect(result.message).toContain('pnpm run test')
  })

  it('触发后不再重复上报', () => {
    const detector = new LoopDetector()
    const first = runTurns(
      detector,
      Array.from({ length: 5 }, () => [bash('pnpm run test')])
    )
    expect(first.detected).toBe(true)
    const second = detector.feedEvent(turnEnd([bash('pnpm run test')]))
    expect(second.detected).toBe(false)
  })
})
