import { describe, expect, it } from 'vitest'
import {
  extOf,
  formatPreviewSize,
  fromPreviewUrl,
  isPreviewable,
  parseSvgIntrinsicSize,
  previewKindOf,
  previewSizeLimit,
  toPreviewUrl,
  PREVIEW_LIMITS
} from '@shared/preview'

describe('extOf', () => {
  it('取小写扩展名', () => {
    expect(extOf('a/b/Report.DOCX')).toBe('.docx')
    expect(extOf('a.tar.gz')).toBe('.gz')
  })

  it('点开头的文件名不算扩展名', () => {
    expect(extOf('.gitignore')).toBe('')
    expect(extOf('/home/u/.npmrc')).toBe('')
  })

  it('无扩展名返回空串', () => {
    expect(extOf('Makefile')).toBe('')
  })
})

describe('previewKindOf', () => {
  it('图片 / 网页 / Markdown / PDF / Office / 文本各归其类', () => {
    expect(previewKindOf('chart.png')).toBe('image')
    expect(previewKindOf('report.HTML')).toBe('html')
    expect(previewKindOf('周报.md')).toBe('markdown')
    expect(previewKindOf('manual.pdf')).toBe('pdf')
    expect(previewKindOf('财报.xlsx')).toBe('office')
    expect(previewKindOf('notes.txt')).toBe('text')
    expect(previewKindOf('main.ts')).toBe('text')
  })

  it('SVG 按图片预览（走 img，不执行脚本）', () => {
    expect(previewKindOf('icon.svg')).toBe('image')
  })

  it('旧版 Office 二进制格式不支持解析', () => {
    expect(previewKindOf('legacy.doc')).toBe('unsupported')
    expect(previewKindOf('legacy.ppt')).toBe('unsupported')
  })

  it('无扩展名的常见文本文件仍按文本预览', () => {
    expect(previewKindOf('Dockerfile')).toBe('text')
    expect(previewKindOf('/repo/LICENSE')).toBe('text')
  })

  it('未知类型返回 unsupported', () => {
    expect(previewKindOf('app.bin')).toBe('unsupported')
    expect(previewKindOf('archive.zip')).toBe('unsupported')
  })

  it('Windows 路径同样识别（反斜杠分隔）', () => {
    expect(previewKindOf('C:\\out\\report.html')).toBe('html')
  })
})

describe('PREVIEW 上限', () => {
  it('图片上限大于文本，文档上限最大', () => {
    expect(previewSizeLimit('image')).toBe(PREVIEW_LIMITS.imageBytes)
    expect(previewSizeLimit('text')).toBe(PREVIEW_LIMITS.textBytes)
    expect(previewSizeLimit('office')).toBe(PREVIEW_LIMITS.documentBytes)
    expect(previewSizeLimit('text')).toBeLessThan(previewSizeLimit('image'))
    expect(previewSizeLimit('image')).toBeLessThan(previewSizeLimit('office'))
  })

  it('unsupported 不设上限（不读文件）', () => {
    expect(previewSizeLimit('unsupported')).toBe(0)
    expect(isPreviewable('unsupported')).toBe(false)
    expect(isPreviewable('text')).toBe(true)
  })
})

describe('toPreviewUrl / fromPreviewUrl', () => {
  it('空格 / 中文 / # / ? 都能安全往返', () => {
    const p = '/Users/me/我的 产物/报告 #1?.md'
    expect(fromPreviewUrl(toPreviewUrl(p))).toBe(p)
  })

  it('URL 结构保留目录层级（页面内相对引用可解析）', () => {
    expect(toPreviewUrl('/a/b/c.html')).toBe('appfile://local/a/b/c.html')
  })

  it('Windows 盘符路径往返（去掉前导斜杠）', () => {
    const p = 'C:\\Users\\me\\out\\r.html'
    const url = toPreviewUrl(p)
    expect(url.startsWith('appfile://local/C%3A/')).toBe(true)
    expect(fromPreviewUrl(url)).toBe('C:/Users/me/out/r.html')
  })
})

describe('formatPreviewSize', () => {
  it('按量级切换单位', () => {
    expect(formatPreviewSize(512)).toBe('512 B')
    expect(formatPreviewSize(2048)).toBe('2.0 KB')
    expect(formatPreviewSize(5 * 1024 * 1024)).toBe('5.0 MB')
  })
})

describe('parseSvgIntrinsicSize', () => {
  it('优先用宽高属性', () => {
    expect(parseSvgIntrinsicSize('<svg width="24" height="18" viewBox="0 0 48 36">')).toEqual({
      width: 24,
      height: 18
    })
  })

  it('只有 viewBox 时用 viewBox 尺寸', () => {
    expect(parseSvgIntrinsicSize('<svg viewBox="0 0 24 24">')).toEqual({ width: 24, height: 24 })
    expect(parseSvgIntrinsicSize("<svg viewBox='0 0 120 60'>")).toEqual({ width: 120, height: 60 })
  })

  it('只给一边宽高时按 viewBox 比例补另一边', () => {
    expect(parseSvgIntrinsicSize('<svg width="48" viewBox="0 0 24 12">')).toEqual({
      width: 48,
      height: 24
    })
  })

  it('百分比宽高等无法换算的返回 null', () => {
    expect(parseSvgIntrinsicSize('<svg width="100%" height="100%">')).toBeNull()
    expect(parseSvgIntrinsicSize('<svg>')).toBeNull()
    expect(parseSvgIntrinsicSize('not an svg')).toBeNull()
  })
})
