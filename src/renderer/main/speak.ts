/**
 * 单词朗读：调用系统 Web Speech API（Chromium speechSynthesis），不引入依赖、不联网。
 * 无可用语音或调用失败时静默返回 false。
 */
export function speakEnglish(text: string, rate = 0.95): boolean {
  const word = text.trim()
  if (word === '') return false
  try {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return false
    const synth = window.speechSynthesis
    synth.cancel()
    const utterance = new SpeechSynthesisUtterance(word)
    utterance.lang = 'en-US'
    utterance.rate = rate
    const voices = synth.getVoices()
    const preferred =
      voices.find((voice) => /^en[-_]US/i.test(voice.lang)) ??
      voices.find((voice) => /^en[-_](GB|AU|CA)/i.test(voice.lang)) ??
      voices.find((voice) => /^en/i.test(voice.lang))
    if (preferred) utterance.voice = preferred
    synth.speak(utterance)
    return true
  } catch {
    return false
  }
}
