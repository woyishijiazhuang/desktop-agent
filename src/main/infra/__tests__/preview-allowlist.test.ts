import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { allowPreviewDir, isPreviewAllowed, resetPreviewRoots } from '@main/infra/preview-allowlist'

/**
 * appfile:// 的授权目录校验是「读任意本地文件」的最后一道闸：
 * 渲染层能拼 URL，但拼不出已授权目录之外的路径。这里锁住四条边界。
 */

const dirs: string[] = []

function tempDir(prefix = 'preview-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // 清理失败不影响断言
    }
  }
  resetPreviewRoots([])
})

describe('preview-allowlist', () => {
  it('未授权时一律拒绝（默认拒绝是安全底线）', () => {
    const dir = tempDir()
    const file = join(dir, 'a.html')
    writeFileSync(file, '<h1>hi</h1>')
    resetPreviewRoots([])
    expect(isPreviewAllowed(file)).toBe(false)
  })

  it('授权目录后其内部文件放行（含子目录）', () => {
    const root = tempDir()
    mkdirSync(join(root, 'assets'))
    const deep = join(root, 'assets', 'img', 'a.png')
    mkdirSync(join(root, 'assets', 'img'))
    writeFileSync(deep, 'x')
    allowPreviewDir(root)
    expect(isPreviewAllowed(deep)).toBe(true)
    expect(isPreviewAllowed(root)).toBe(true)
  })

  it('前缀相似的兄弟目录不被误放（/x/ab 不能因 /x/a 被授权）', () => {
    const parent = tempDir()
    const allowed = join(parent, 'work')
    const sibling = join(parent, 'work-secret')
    mkdirSync(allowed)
    mkdirSync(sibling)
    const file = join(sibling, 'id_rsa')
    writeFileSync(file, 'secret')
    allowPreviewDir(allowed)
    expect(isPreviewAllowed(file)).toBe(false)
  })

  it('授权目录内指向外部的符号链接不能逃逸', (ctx) => {
    const root = tempDir()
    const outside = tempDir('outside-')
    const secret = join(outside, 'secret.txt')
    writeFileSync(secret, 'top secret')
    const link = join(root, 'link.txt')
    try {
      symlinkSync(secret, link)
    } catch (err) {
      // Windows 默认需要开发者模式 / 管理员权限才能创建符号链接；
      // 这项能力缺失时跳过（逻辑本身仍由 realpath 校验兜底）。
      if ((err as NodeJS.ErrnoException).code === 'EPERM') return ctx.skip()
      throw err
    }
    allowPreviewDir(root)
    // realpath 后指向外部 → 拒绝
    expect(isPreviewAllowed(link)).toBe(false)
  })
})
