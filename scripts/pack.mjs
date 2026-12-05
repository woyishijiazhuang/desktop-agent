#!/usr/bin/env node
/**
 * 本地打包入口：安装包文件名带上打包时间戳。
 *
 * electron-builder 的宏只认 name / version / arch / ext / channel / env.* 与 appInfo 字段，
 * 没有日期。同一个版本号经常重复打包（改一行代码就打一次），只看版本号分不清先后，
 * 所以这里通过 -c.*.artifactName 把时间戳注入文件名。
 *
 * 命名效果：
 *   desktop-agent-1.3.0-20251205-2320-arm64-mac.zip
 *   desktop-agent-1.3.0-20251205-2320.dmg
 *   desktop-agent-1.3.0-20251205-2320-setup.exe
 *
 * CI 发版不走这个脚本（release workflow 直接调用 electron-builder），
 * 资产名保持 desktop-agent-<version>.dmg，latest*.yml 才能与资产对上。
 *
 * 用法：
 *   node scripts/pack.mjs --mac
 *   node scripts/pack.mjs --mac --arm64 -c.directories.output=/tmp/out
 *   node scripts/pack.mjs --win --x64
 *   node scripts/pack.mjs --linux
 * 不传平台参数时按当前系统打 macOS 包。默认 --publish never，避免本地误发。
 */
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** electron-builder 宏：保持字面量，交给它自己展开。 */
const NAME = '${name}'
const VERSION = '${version}'
const ARCH = '${arch}'
const EXT = '${ext}'

/** 本地时区的 YYYYMMDD-HHmm，精确到分钟即可分辨先后。
 * @param {Date} date
 * @returns {string}
 */
function formatStamp(date) {
  /** @param {number} n @returns {string} */
  const pad = (n) => String(n).padStart(2, '0')
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes())
  ].join('')
}

const stamp = formatStamp(new Date())
const userArgs = process.argv.slice(2)
const targetArgs = userArgs.length > 0 ? userArgs : ['--mac']
/** @param {string} flag @returns {boolean} */
const has = (flag) => targetArgs.includes(flag)

const overrides = []
if (has('--mac')) {
  overrides.push(`-c.mac.artifactName=${NAME}-${VERSION}-${stamp}-${ARCH}-mac.${EXT}`)
  overrides.push(`-c.dmg.artifactName=${NAME}-${VERSION}-${stamp}.${EXT}`)
}
if (has('--win')) {
  overrides.push(`-c.nsis.artifactName=${NAME}-${VERSION}-${stamp}-setup.${EXT}`)
}
if (has('--linux')) {
  overrides.push(`-c.appImage.artifactName=${NAME}-${VERSION}-${stamp}.${EXT}`)
  overrides.push(`-c.deb.artifactName=${NAME}-${VERSION}-${stamp}.${EXT}`)
}

const publishArgs = targetArgs.some((a) => a === '--publish' || a.startsWith('--publish='))
  ? []
  : ['--publish', 'never']

const args = [
  require.resolve('electron-builder/out/cli/cli.js'),
  ...targetArgs,
  ...overrides,
  ...publishArgs
]

console.log(`[pack] 时间戳 ${stamp}，产物名将带上它（同名版本可分辨先后）`)
const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' })
if (result.error) {
  console.error('[pack] 启动 electron-builder 失败：', result.error.message)
  process.exit(1)
}
process.exit(result.status ?? 1)
