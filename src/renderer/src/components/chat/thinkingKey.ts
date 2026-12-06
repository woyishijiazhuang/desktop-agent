import type { ProcessItem } from './processTypes'

/**
 * 思考块的展开状态键（唯一真源，纯函数便于测试）。
 *
 * 键必须**在流式追加时保持恒定**：思考文字每个 token 都在变长，只要键里带上长度或
 * 「比当前文本还长的前缀」，用户刚点开的行就会在下一个 token 到达时被当成另一段文字
 * 而关掉 —— 用户看到的就是「点开闪一下又关闭」，且必现，与内容多少无关。
 *
 * 所以键 = 「下标 + 首字」：
 * - 下标区分同一条消息里的多段思考（过程项重建时整体后移，下标变化即失效，退回收起
 *   而不是把展开态错位到另一段文字上）；
 * - 首字是内容指纹，从第一个字出现起就不再变化（空思考在 processTypes 里已被过滤，
 *   渲染出来的行一定有首字）；文字被整体替换（重新生成、压缩重放、换模型重跑）时
 *   首字通常也变，键随之失效，展开态自然退回。
 *
 * 为什么不是更长的前缀：`slice(0, 16)` 在文本不足 16 字时等于全文，照样逐 token 变化，
 * 修不好这个 bug（这正是第一版实现踩的坑，见 thinkingKey.test.ts 的回归用例）。
 */
export function thinkingKey(items: ProcessItem[], index: number): string {
  const item = items[index]
  const text = item?.kind === 'thinking' ? item.text : ''
  return `${index}:${text.slice(0, 1)}`
}
