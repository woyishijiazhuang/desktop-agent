import { describe, expect, it } from 'vitest'
import {
  detectSkillRuntimes,
  runtimeInstallHint,
  runtimeMissingText,
  RUNTIME_DOWNLOAD_URLS,
  RUNTIME_KINDS,
  type SkillFileLike
} from '@shared/runtime-env'

/** 构造技能包文件列表（text 省略即视为二进制/不参与文本扫描）。 */
function pkg(files: Record<string, string | undefined>): SkillFileLike[] {
  return Object.entries(files).map(([path, text]) => ({ path, text }))
}

describe('detectSkillRuntimes', () => {
  it('按脚本扩展名识别：.py → Python，.js → Node', () => {
    expect(detectSkillRuntimes(pkg({ 'SKILL.md': '# x', 'scripts/gen.py': 'print(1)' }))).toEqual([
      'python'
    ])
    expect(detectSkillRuntimes(pkg({ 'SKILL.md': '# x', 'scripts/gen.mjs': 'export {}' }))).toEqual(
      ['node']
    )
  })

  it('按依赖清单文件名识别（无脚本实体也算）', () => {
    expect(
      detectSkillRuntimes(pkg({ 'SKILL.md': '# x', 'requirements.txt': 'python-docx' }))
    ).toEqual(['python'])
    expect(detectSkillRuntimes(pkg({ 'SKILL.md': '# x', 'package.json': '{}' }))).toEqual(['node'])
  })

  it('从说明文档里的命令示例推断（npx / pip install / python3）', () => {
    expect(detectSkillRuntimes(pkg({ 'SKILL.md': '运行 `npx pptxgenjs demo.js` 生成' }))).toEqual([
      'node'
    ])
    expect(detectSkillRuntimes(pkg({ 'SKILL.md': '先 `pip install python-docx` 再执行' }))).toEqual(
      ['python']
    )
    expect(detectSkillRuntimes(pkg({ 'SKILL.md': '执行 python3 scripts/build.py' }))).toEqual([
      'python'
    ])
  })

  it('frontmatter 显式声明优先命中（脚本可能是外部命令，包内无文件）', () => {
    const md = '---\nname: x\nrequires: node\n---\n\n# 技能说明'
    expect(detectSkillRuntimes(pkg({ 'SKILL.md': md }))).toEqual(['node'])
  })

  it('两种运行时都要时按固定顺序返回', () => {
    expect(
      detectSkillRuntimes(
        pkg({ 'SKILL.md': 'npx foo && python3 bar.py', 'a.js': 'x', 'b.py': 'y' })
      )
    ).toEqual(['node', 'python'])
  })

  it('纯说明技能不误报（正文出现 node 一词不算依赖）', () => {
    expect(
      detectSkillRuntimes(pkg({ 'SKILL.md': '本技能讲解 DOM node 遍历与 AST 结构，无需脚本。' }))
    ).toEqual([])
  })

  it('二级目录下的脚本同样识别（skills 包常见 scripts/ 布局）', () => {
    expect(
      detectSkillRuntimes(pkg({ 'SKILL.md': '# x', 'scripts/lib/table.py': 'def f(): pass' }))
    ).toEqual(['python'])
  })

  it('空技能包返回空数组', () => {
    expect(detectSkillRuntimes([])).toEqual([])
  })
})

describe('runtimeInstallHint', () => {
  it('三平台各有可直接粘贴的命令', () => {
    expect(runtimeInstallHint('node', 'darwin')).toBe('brew install node')
    expect(runtimeInstallHint('python', 'darwin')).toBe('brew install python@3.12')
    expect(runtimeInstallHint('node', 'win32')).toContain('winget')
    expect(runtimeInstallHint('python', 'win32')).toContain('winget')
    expect(runtimeInstallHint('node', 'linux')).toContain('apt')
    expect(runtimeInstallHint('python', 'linux')).toContain('apt')
  })
})

describe('runtimeMissingText', () => {
  it('包含缺失项名称、安装命令与「重新检测」引导', () => {
    const text = runtimeMissingText(['python'], 'darwin')
    expect(text).toContain('Python')
    expect(text).toContain('brew install python@3.12')
    expect(text).toContain('重新检测')
  })

  it('多项缺失一次性列全', () => {
    const text = runtimeMissingText(['node', 'python'], 'win32')
    expect(text).toContain('Node.js')
    expect(text).toContain('Python')
  })

  it('无缺失时返回空串（调用方据此决定是否追加提示）', () => {
    expect(runtimeMissingText([], 'darwin')).toBe('')
  })
})

describe('RUNTIME 常量', () => {
  it('每种运行时都有标签与下载页', () => {
    for (const kind of RUNTIME_KINDS) {
      expect(RUNTIME_DOWNLOAD_URLS[kind]).toMatch(/^https:\/\//)
    }
  })
})
