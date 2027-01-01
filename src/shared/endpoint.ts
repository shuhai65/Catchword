/** 判断 baseUrl 是否指向本机或局域网（本地模型服务，如 Ollama / LM Studio，可不填 API Key） */
export function isLocalBaseUrl(baseUrl: string): boolean {
  let url: URL
  try {
    url = new URL(baseUrl)
  } catch {
    return false
  }
  const host = url.hostname.toLowerCase()
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1') return true
  if (host.endsWith('.localhost')) return true

  const parts = host.split('.')
  if (parts.length === 4 && parts.every((p) => /^\d{1,3}$/.test(p))) {
    const nums = parts.map(Number)
    if (nums.some((n) => n > 255)) return false
    const [a, b] = nums
    if (a === 10) return true
    if (a === 192 && b === 168) return true
    if (a === 172 && b >= 16 && b <= 31) return true
  }
  return false
}
