import { describe, expect, it } from 'vitest'
import { buildSystemCapabilitySections } from '../types'

describe('buildSystemCapabilitySections', () => {
  it('包含产物交付约定并给出工作区 output 目录', () => {
    const text = buildSystemCapabilitySections('/work/demo', 'bash')
    expect(text).toContain('## 产物交付')
    expect(text).toContain('/work/demo/output')
    // 模型必须给出可点击的 file:// 链接，产物卡片的那一路来源才拿得到路径
    expect(text).toContain('[文件名](file:///绝对路径)')
  })

  it('其它固定段落仍在（新增段落不挤掉既有指引）', () => {
    const text = buildSystemCapabilitySections('/w', 'bash')
    for (const section of ['## 当前环境', '## 工作方式', '## 回答风格', '## 图表输出']) {
      expect(text).toContain(section)
    }
  })
})
