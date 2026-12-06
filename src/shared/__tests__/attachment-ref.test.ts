import { describe, expect, it } from 'vitest'
import {
  fileRefToKey,
  isLocalFileRef,
  parseImageRefSize,
  toFileRef,
  toImageFileRef
} from '@shared/attachment-ref'

describe('attachment-ref 引用串协议', () => {
  it('普通文件引用往返', () => {
    const ref = toFileRef('s1/a.pdf')
    expect(ref).toBe('file:s1/a.pdf')
    expect(isLocalFileRef(ref)).toBe(true)
    expect(fileRefToKey(ref)).toBe('s1/a.pdf')
    expect(parseImageRefSize(ref)).toBeNull()
  })

  it('图片引用带尺寸，取 key 时自动剥掉 #尺寸', () => {
    const ref = toImageFileRef('s1/a.png', 1000, 1000)
    expect(ref).toBe('file:s1/a.png#1000x1000')
    expect(fileRefToKey(ref)).toBe('s1/a.png')
    expect(parseImageRefSize(ref)).toEqual({ width: 1000, height: 1000 })
  })

  it('尺寸缺失或非法时返回 null（调用方退回保守估算）', () => {
    expect(parseImageRefSize('file:s1/a.png#')).toBeNull()
    expect(parseImageRefSize('file:s1/a.png#0x100')).toBeNull()
    expect(parseImageRefSize('file:s1/a.png#axb')).toBeNull()
    expect(parseImageRefSize('file:s1/a.png')).toBeNull()
  })

  it('非 file: 前缀不算本地引用', () => {
    expect(isLocalFileRef('data:image/png;base64,AAA')).toBe(false)
    expect(isLocalFileRef('https://x/y.png')).toBe(false)
  })
})
