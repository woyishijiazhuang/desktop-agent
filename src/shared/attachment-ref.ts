/**
 * 本地附件引用（file: 前缀）的字符串协议，main / renderer / 测试共用的纯函数。
 *
 * 形态：
 *   file:{sessionId}/{file}              普通文件附件
 *   file:{sessionId}/{file}#{w}x{h}      图片附件（附带像素尺寸）
 *
 * 尺寸编码进引用串而不是 content block 字段：pi-ai 的 ImageContent 只有
 * type / data / mimeType 三个字段，额外字段在转发给提供方时行为不确定；
 * 而 token 估算（按 ⌈w/28⌉×⌈h/28⌉ 视觉图块）必须在没有图片本体时也能算准，
 * 纯字符串解析即可（算法见 @shared/token 的 estimateContentTokens）。
 *
 * 放在 shared 而不是 main：token 估算在主进程、附件展示在渲染层，两边都要解析，
 * 且 token.ts 属于底层工具，不该反向依赖 agent/context（那里会引入 db 与 electron）。
 */

const FILE_REF_PREFIX = 'file:'

/** data 是否为本地附件引用。 */
export function isLocalFileRef(data: string): boolean {
  return data.startsWith(FILE_REF_PREFIX)
}

/** 从 file 引用提取相对 key（{sessionId}/{file}），自动剥掉 `#尺寸` 后缀。 */
export function fileRefToKey(data: string): string {
  const raw = data.slice(FILE_REF_PREFIX.length)
  const hash = raw.indexOf('#')
  return hash >= 0 ? raw.slice(0, hash) : raw
}

/** 从 file 引用读取图片像素尺寸；缺省/非法返回 null。 */
export function parseImageRefSize(data: string): { width: number; height: number } | null {
  const hash = data.indexOf('#')
  if (hash < 0) return null
  const m = /^(\d{1,5})x(\d{1,5})$/.exec(data.slice(hash + 1))
  if (!m) return null
  const width = Number(m[1])
  const height = Number(m[2])
  return width > 0 && height > 0 ? { width, height } : null
}

/** 构造普通文件引用。 */
export function toFileRef(key: string): string {
  return `${FILE_REF_PREFIX}${key}`
}

/** 构造带尺寸的图片引用。 */
export function toImageFileRef(key: string, width: number, height: number): string {
  return `${FILE_REF_PREFIX}${key}#${width}x${height}`
}
