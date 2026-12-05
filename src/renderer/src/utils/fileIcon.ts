import {
  CodeSlashOutline,
  DocumentTextOutline,
  EaselOutline,
  GlobeOutline,
  GridOutline,
  ImageOutline
} from '@vicons/ionicons5'
import { extOf, previewKindOf } from '@shared/preview'

/**
 * 文件图标：按预览类型选图标，产物卡片与会话文件清单共用同一套口径。
 *
 * 之前两处各写一遍 `iconOf`，同一个 .md 在两处显示成不同图标，改规则也要改两遍。
 */

/** 代码类扩展名：文本文件里这些用代码图标，其余（.md/.txt/.log）用文档图标。 */
const CODE_EXT = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.vue',
  '.py',
  '.rs',
  '.go',
  '.java',
  '.kt',
  '.c',
  '.cc',
  '.cpp',
  '.h',
  '.hpp',
  '.sh',
  '.zsh',
  '.bash',
  '.sql',
  '.yml',
  '.yaml',
  '.toml',
  '.json',
  '.jsonc',
  '.html',
  '.css',
  '.scss',
  '.less'
])

export function fileIconOf(path: string): typeof DocumentTextOutline {
  const kind = previewKindOf(path)
  if (kind === 'image') return ImageOutline
  if (kind === 'html') return GlobeOutline
  if (kind === 'office') {
    const ext = extOf(path)
    if (ext === '.xlsx' || ext === '.csv') return GridOutline
    if (ext === '.pptx') return EaselOutline
  }
  if (kind === 'text' && CODE_EXT.has(extOf(path))) return CodeSlashOutline
  return DocumentTextOutline
}
