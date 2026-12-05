import { describe, expect, it } from 'vitest'
import { aggregateSessionFiles, type FileChangeLike } from '../sessionFiles'

/** 构造一条文件变更记录（默认 applied、非新建）。 */
function rec(path: string, at: number, extra: Partial<FileChangeLike> = {}): FileChangeLike {
  return {
    path,
    created: false,
    bytes: 100,
    createdAt: at,
    status: 'applied',
    ...extra
  }
}

describe('aggregateSessionFiles', () => {
  it('空记录返回空清单', () => {
    expect(aggregateSessionFiles([])).toEqual([])
  })

  it('同路径多条记录合并成一条：次数累加、大小与状态取最新', () => {
    const out = aggregateSessionFiles([
      rec('/w/a.md', 1, { created: true, bytes: 10 }),
      rec('/w/a.md', 2, { bytes: 20 }),
      rec('/w/a.md', 3, { bytes: 30, status: 'undone' })
    ])
    expect(out).toHaveLength(1)
    expect(out[0]).toMatchObject({
      path: '/w/a.md',
      name: 'a.md',
      created: true,
      changes: 3,
      bytes: 30,
      lastAt: 3,
      status: 'undone'
    })
  })

  it('新建取首次记录：首次新建、后续覆盖编辑仍算新建', () => {
    const out = aggregateSessionFiles([
      rec('/w/new.txt', 1, { created: true }),
      rec('/w/new.txt', 2)
    ])
    expect(out[0].created).toBe(true)
  })

  it('首次是编辑（文件已存在）则不算新建', () => {
    const out = aggregateSessionFiles([
      rec('/w/old.txt', 1),
      rec('/w/old.txt', 2, { created: true })
    ])
    expect(out[0].created).toBe(false)
  })

  it('按最近变更时间倒序', () => {
    const out = aggregateSessionFiles([
      rec('/w/a.txt', 10),
      rec('/w/b.txt', 30),
      rec('/w/c.txt', 20)
    ])
    expect(out.map((f) => f.name)).toEqual(['b.txt', 'c.txt', 'a.txt'])
  })

  it('文件名取路径末段（兼容 Windows 反斜杠）', () => {
    const out = aggregateSessionFiles([rec('C:\\w\\sub\\x.ts', 1)])
    expect(out[0].name).toBe('x.ts')
  })

  it('路径只有文件名（无分隔符）时原样作为文件名', () => {
    const out = aggregateSessionFiles([rec('note.md', 1)])
    expect(out[0].name).toBe('note.md')
  })

  it('多次改动后 lastAt 取最后一条，排序按最后改动时间', () => {
    const out = aggregateSessionFiles([
      rec('/w/a.txt', 10),
      rec('/w/b.txt', 20),
      rec('/w/a.txt', 40)
    ])
    expect(out.map((f) => f.name)).toEqual(['a.txt', 'b.txt'])
    expect(out[0].lastAt).toBe(40)
    expect(out[0].changes).toBe(2)
  })
})
