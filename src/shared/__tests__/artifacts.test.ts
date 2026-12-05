import { describe, expect, it } from 'vitest'
import {
  ARTIFACT_DIR_NAME,
  MAX_ARTIFACT_CARDS,
  collectArtifacts,
  extractFileLinkPaths,
  isArtifactPath,
  isPathInside,
  localPathFromFileUrl,
  normalizeLocalPath,
  outputDirOf,
  sameFileInfo
} from '../artifacts'

describe('normalizeLocalPath', () => {
  it('反斜杠转正斜杠并去掉末尾分隔符', () => {
    expect(normalizeLocalPath('C:\\work\\a\\')).toBe('C:/work/a')
    expect(normalizeLocalPath('/work/a///')).toBe('/work/a')
  })

  it('根目录保留', () => {
    expect(normalizeLocalPath('/')).toBe('/')
  })
})

describe('outputDirOf', () => {
  it('拼出 output 子目录', () => {
    expect(outputDirOf('/work/demo')).toBe(`/work/demo/${ARTIFACT_DIR_NAME}`)
    expect(outputDirOf('/work/demo/')).toBe('/work/demo/output')
  })

  it('无工作区返回空串', () => {
    expect(outputDirOf(null)).toBe('')
    expect(outputDirOf(undefined)).toBe('')
    expect(outputDirOf('')).toBe('')
  })
})

describe('isPathInside', () => {
  it('子路径算内部，自身与会拼前缀的兄弟目录不算', () => {
    expect(isPathInside('/work/demo/output/a.docx', '/work/demo/output')).toBe(true)
    expect(isPathInside('/work/demo/output/sub/a.png', '/work/demo/output')).toBe(true)
    expect(isPathInside('/work/demo/output', '/work/demo/output')).toBe(false)
    // 前缀相同但不是子目录（output2）
    expect(isPathInside('/work/demo/output2/a.docx', '/work/demo/output')).toBe(false)
    // 父级
    expect(isPathInside('/work/demo/a.txt', '/work/demo/output')).toBe(false)
  })

  it('Windows 路径大小写不敏感', () => {
    expect(isPathInside('C:\\Work\\Demo\\Output\\a.docx', 'c:/work/demo/output')).toBe(true)
  })

  it('POSIX 路径大小写敏感（不误判）', () => {
    expect(isPathInside('/work/demo/Output/a.docx', '/work/demo/output')).toBe(false)
  })

  it('折叠 .. 后再比较：不能靠 ../ 跳出产物目录', () => {
    expect(isPathInside('/work/demo/output/../../../.ssh/id_rsa', '/work/demo/output')).toBe(false)
    expect(isPathInside('/work/demo/output/sub/../a.md', '/work/demo/output')).toBe(true)
    // 词法折叠不能让根目录被弹掉
    expect(isPathInside('/../etc/passwd', '/work/demo/output')).toBe(false)
    expect(isPathInside('/work/demo/output/../output/x.md', '/work/demo/output')).toBe(true)
  })
})

describe('isArtifactPath', () => {
  it('只认 output 下的文件', () => {
    expect(isArtifactPath('/work/demo/output/r.md', '/work/demo')).toBe(true)
    expect(isArtifactPath('/work/demo/src/a.ts', '/work/demo')).toBe(false)
    expect(isArtifactPath('/other/output/a.md', '/work/demo')).toBe(false)
  })

  it('无工作区一律 false', () => {
    expect(isArtifactPath('/work/demo/output/a.md', null)).toBe(false)
  })
})

describe('localPathFromFileUrl', () => {
  it('解码空格与中文', () => {
    expect(localPathFromFileUrl('file:///Users/me/output/%E6%8A%A5%E5%91%8A%20v2.docx')).toBe(
      '/Users/me/output/报告 v2.docx'
    )
  })

  it('去 Windows 盘符前的多余斜杠', () => {
    expect(localPathFromFileUrl('file:///C:/work/output/a.pdf')).toBe('C:/work/output/a.pdf')
  })

  it('兼容未编码的空格与 localhost', () => {
    expect(localPathFromFileUrl('file:///Users/me/output/a b.md')).toBe('/Users/me/output/a b.md')
    expect(localPathFromFileUrl('file://localhost/Users/me/a.md')).toBe('/Users/me/a.md')
  })

  it('非 file 协议返回 null', () => {
    expect(localPathFromFileUrl('https://example.com/a.md')).toBeNull()
    expect(localPathFromFileUrl('javascript:alert(1)')).toBeNull()
  })
})

describe('extractFileLinkPaths', () => {
  it('提取 markdown 链接与尖括号链接，去重', () => {
    const text = [
      '见 [报告](file:///w/output/report.docx) 和 <file:///w/output/chart.png>。',
      '再看一次 [报告](file:///w/output/report.docx)。'
    ].join('\n')
    expect(extractFileLinkPaths(text)).toEqual(['/w/output/report.docx', '/w/output/chart.png'])
  })

  it('忽略非本地链接', () => {
    expect(extractFileLinkPaths('[官网](https://example.com) 与 [x](javascript:alert(1))')).toEqual(
      []
    )
  })

  it('中文文件名与空格', () => {
    expect(extractFileLinkPaths('[周报](file:///w/output/%E5%91%A8%E6%8A%A5.pdf)')).toEqual([
      '/w/output/周报.pdf'
    ])
  })
})

describe('collectArtifacts', () => {
  it('只保留 output 下的路径，路径与链接合并去重', () => {
    const out = collectArtifacts({
      workdir: '/w/demo',
      paths: ['/w/demo/output/a.md', '/w/demo/src/main.ts', '/w/demo/output/a.md'],
      links: ['file:///w/demo/output/a.md', 'file:///w/demo/output/b.xlsx']
    })
    expect(out).toEqual(['/w/demo/output/a.md', '/w/demo/output/b.xlsx'])
  })

  it('路径优先于链接（保持写入顺序）', () => {
    const out = collectArtifacts({
      workdir: '/w/demo',
      paths: ['/w/demo/output/first.md'],
      links: ['file:///w/demo/output/second.md']
    })
    expect(out).toEqual(['/w/demo/output/first.md', '/w/demo/output/second.md'])
  })

  it('无工作区返回空数组', () => {
    expect(collectArtifacts({ workdir: null, paths: ['/w/output/a.md'] })).toEqual([])
  })

  it('数量上限', () => {
    const paths = Array.from({ length: 20 }, (_, i) => `/w/output/${i}.md`)
    expect(collectArtifacts({ workdir: '/w', paths })).toHaveLength(MAX_ARTIFACT_CARDS)
  })

  it('Windows 工作区同样生效', () => {
    const out = collectArtifacts({
      workdir: 'C:\\Work\\Demo',
      paths: ['C:\\Work\\Demo\\output\\a.docx']
    })
    expect(out).toEqual(['C:/Work/Demo/output/a.docx'])
  })
})

describe('sameFileInfo', () => {
  const base = {
    path: '/w/output/report.md',
    name: 'report.md',
    exists: true,
    size: 1024,
    kind: 'text' as const,
    modifiedAt: 1000
  }

  it('展示字段完全一致视为无变化', () => {
    expect(sameFileInfo(base, { ...base })).toBe(true)
  })

  it('大小或修改时间变化触发刷新', () => {
    expect(sameFileInfo(base, { ...base, size: 2048 })).toBe(false)
    expect(sameFileInfo(base, { ...base, modifiedAt: 2000 })).toBe(false)
    expect(sameFileInfo(base, { ...base, kind: 'image' })).toBe(false)
  })

  it('存在 / 不存在之间的切换视为变化', () => {
    expect(sameFileInfo(base, null)).toBe(false)
    expect(sameFileInfo(null, base)).toBe(false)
    expect(sameFileInfo(null, null)).toBe(true)
    expect(sameFileInfo(undefined, undefined)).toBe(true)
  })
})
