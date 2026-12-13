import { describe, expect, it } from 'vitest'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileUrlToPath } from '@main/utils/file-url'

/**
 * file:// 解析跨平台回归：macOS 上一直没问题，Windows 的盘符 / UNC / 百分号编码
 * 一旦解析错，消息里的本地文件链接就点不开（预览面板报「文件不存在」）。
 */
describe('fileUrlToPath', () => {
  it('解析 POSIX 绝对路径（macOS / Linux）', () => {
    expect(fileUrlToPath('file:///Users/me/output/a%20b.md')).toBe('/Users/me/output/a b.md')
  })

  it('Windows 盘符前的多余 / 必须去掉', () => {
    expect(fileUrlToPath('file:///C:/work/output/a%20b.pdf')).toBe('C:/work/output/a b.pdf')
    expect(fileUrlToPath('file:///E:/code/desktop-agent/README.md')).toBe(
      'E:/code/desktop-agent/README.md'
    )
  })

  it('保留 UNC 主机名', () => {
    expect(fileUrlToPath('file://server/share/a.txt')).toBe('//server/share/a.txt')
  })

  it('兼容 file://~/ 写法（展开到用户主目录）', () => {
    expect(fileUrlToPath('file://~/docs/a%20b.txt')).toBe(join(homedir(), 'docs', 'a b.txt'))
  })

  it('非 file 协议返回 null', () => {
    expect(fileUrlToPath('https://example.com/a.txt')).toBeNull()
    expect(fileUrlToPath('javascript:alert(1)')).toBeNull()
  })
})
