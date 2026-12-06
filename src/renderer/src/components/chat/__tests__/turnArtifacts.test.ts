import { describe, expect, it } from 'vitest'
import { indexTurnArtifacts, type TurnArtifactRow } from '../turnArtifacts'

/**
 * 产物按轮聚合的两条硬要求：
 * 1) 一轮只在**结尾那条 assistant 消息**出现一次（同轮写文件 + 末尾总结不再各出一张）；
 * 2) 只保留工作区 output/ 下的交付文件，源码改动不进产物条。
 * 这两条直接决定用户会不会看到「同一份文件出现三张卡片、两种样式」。
 */

const WORKDIR = '/w'

/** 构造一个 assistant 行；content 直接给 block 数组。 */
function assistant(id: string, content: unknown[]): TurnArtifactRow {
  return { id, message: { role: 'assistant', content } }
}

function user(id: string, text = '做点东西'): TurnArtifactRow {
  return { id, message: { role: 'user', content: [{ type: 'text', text }] } }
}

/** toolCall block（id 用于查文件变更记录）。 */
function call(callId: string): unknown {
  return { type: 'toolCall', id: callId, name: 'write_file' }
}

/** text block（可带 file:// 链接）。 */
function text(value: string): unknown {
  return { type: 'text', text: value }
}

const changePath = (callId: string): string | undefined =>
  callId === 'c1' ? '/w/output/周报.docx' : undefined

describe('indexTurnArtifacts', () => {
  it('同轮：写文件的消息不出卡，只有轮尾 assistant 出一次', () => {
    const idx = indexTurnArtifacts(
      [
        user('u1'),
        // 中间步骤：write_file 落盘了 output/周报.docx
        assistant('a1', [call('c1')]),
        // 轮尾：总结并链接同一个文件
        assistant('a2', [text('报告已生成：[周报.docx](file:///w/output/%E5%91%A8%E6%8A%A5.docx)')])
      ],
      { workdir: WORKDIR, changePath }
    )
    expect(idx.pathsByTailId.has('a1')).toBe(false)
    expect(idx.pathsByTailId.get('a2')).toEqual(['/w/output/周报.docx'])
    expect(idx.allPaths).toEqual(['/w/output/周报.docx'])
  })

  it('轮尾没有链接时，仍按本轮的写文件记录出卡', () => {
    const idx = indexTurnArtifacts(
      [user('u1'), assistant('a1', [call('c1')]), assistant('a2', [text('做好了')])],
      { workdir: WORKDIR, changePath }
    )
    expect(idx.pathsByTailId.get('a2')).toEqual(['/w/output/周报.docx'])
  })

  it('多轮：每轮各出一张，且都进 allPaths', () => {
    const idx = indexTurnArtifacts(
      [
        user('u1'),
        assistant('a1', [call('c1')]),
        user('u2'),
        assistant('a2', [text('[图](file:///w/output/chart.png)')])
      ],
      { workdir: WORKDIR, changePath }
    )
    expect(idx.pathsByTailId.get('a1')).toEqual(['/w/output/周报.docx'])
    expect(idx.pathsByTailId.get('a2')).toEqual(['/w/output/chart.png'])
    expect(idx.allPaths).toEqual(['/w/output/周报.docx', '/w/output/chart.png'])
  })

  it('只认 output/ 下的文件：源码改动不进产物条（留给会话文件清单）', () => {
    const idx = indexTurnArtifacts(
      [user('u1'), assistant('a1', [text('[源码](file:///w/src/main.ts)')])],
      { workdir: WORKDIR, changePath }
    )
    expect(idx.pathsByTailId.size).toBe(0)
    expect(idx.allPaths).toEqual([])
  })

  it('同轮同一文件被写多次只出一张（去重）', () => {
    const idx = indexTurnArtifacts(
      [
        user('u1'),
        assistant('a1', [text('[a](file:///w/output/a.md)')]),
        assistant('a2', [text('[a](file:///w/output/a.md)')])
      ],
      { workdir: WORKDIR, changePath }
    )
    expect(idx.pathsByTailId.get('a2')).toEqual(['/w/output/a.md'])
    expect(idx.allPaths).toEqual(['/w/output/a.md'])
  })

  it('无 workdir 时不出卡（不能凭猜判产物目录）', () => {
    const idx = indexTurnArtifacts(
      [user('u1'), assistant('a1', [text('[a](file:///w/output/a.md)')])],
      { workdir: null, changePath }
    )
    expect(idx.allPaths).toEqual([])
  })
})
