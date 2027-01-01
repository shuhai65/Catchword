/** 只展示 API Key 的首尾字符，其余打码（见 docs/04-contracts.md §1.1） */
export function maskApiKey(key: string): string {
  if (key.length === 0) return ''
  if (key.length <= 8) return '****'
  return `${key.slice(0, 3)}****${key.slice(-4)}`
}
