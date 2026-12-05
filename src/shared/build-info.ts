/**
 * 构建时间（编译期注入）。
 *
 * 打包后同一版本号可能有很多份产物（改一行代码就打一次包），只看 vX.Y.Z
 * 分不清手上这个包是新是旧。构建时把时间戳烧进产物，「设置 → 关于」直接显示，
 * 排查「这个包到底是不是刚打的」时不用再翻文件名。
 *
 * 注入点在 electron.vite.config.ts 的 define（main / preload / renderer 三端共享），
 * 值是 UTC ISO 字符串；展示时再转本地时区，避免 CI（UTC）打出来的时间比实际差 8 小时。
 *
 * 未注入的环境（vitest 单测、纯 Node 脚本）走空串兜底，界面据此不渲染这一行。
 */
declare const __BUILD_TIME__: string

export const BUILD_TIME_ISO: string = typeof __BUILD_TIME__ === 'string' ? __BUILD_TIME__ : ''

/** 本地时区 YYYY-MM-DD HH:mm；空值或非法时间返回空串（调用方据此隐藏）。 */
export function formatBuildTime(iso: string): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(
    date.getHours()
  )}:${pad(date.getMinutes())}`
}
