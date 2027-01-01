/** 划词文本过滤（纯函数，见 docs/01-product.md §4.3）：选中的文字是否值得弹出翻译图标 */

const MAX_LENGTH = 4000

/**
 * 触发条件：
 * - 去首尾空白后非空、长度 ≤ 4000
 * - 至少含一个英文字母（纯数字、纯符号、纯中文不弹；单个英文单词也允许）
 */
export function isTranslatableSelectionText(text: string): boolean {
  const trimmed = text.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_LENGTH) return false
  return /[A-Za-z]/.test(trimmed)
}
