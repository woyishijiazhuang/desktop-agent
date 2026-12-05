import { describe, expect, it } from 'vitest'
import { describeSecretError } from '@main/utils/secret-error'

describe('describeSecretError', () => {
  it('钥匙串授权被拒 → 给出可操作的引导文案', () => {
    const msg = describeSecretError(
      new Error('Error while encrypting the text provided to safeStorage.encryptString'),
      '加密'
    )
    expect(msg).toContain('钥匙串授权被拒绝')
    expect(msg).toContain('加密 API Key')
    expect(msg).toContain('始终允许')
  })

  it('macOS 钥匙串错误域（SecKeychain / errSec）同样识别', () => {
    expect(
      describeSecretError(new Error('SecKeychainSearchCopyNext: errSecAuthFailed'), '解密')
    ).toContain('钥匙串授权被拒绝')
    expect(describeSecretError('user canceled', '解密')).toContain('钥匙串授权被拒绝')
  })

  it('其他错误保留原始信息，压成一行并限长', () => {
    const msg = describeSecretError(new Error('decrypt failed\n  bad padding'), '解密')
    expect(msg).toBe('无法解密 API Key：decrypt failed bad padding')
    const long = describeSecretError(new Error('x'.repeat(500)), '加密')
    expect(long.length).toBeLessThan(230)
  })
})
