import { encodeWavPcm16 } from '../../../shared/podcast/asr-audio'
import { ASR_SAMPLE_RATE } from '../../../shared/podcast/asr-models'

/** 取单集音频 → Chromium 解码 → 重采样 16k 单声道 → 16bit WAV 字节 */
export async function prepareLocalAsrWav(episodeId: string): Promise<Uint8Array> {
  const response = await window.api.podcast.asrAudio(episodeId)
  if (!response.ok) throw new Error(response.error.message)
  const bytes = response.data.bytes
  const copy = new Uint8Array(bytes.byteLength)
  copy.set(bytes)

  const context = new AudioContext()
  let decoded: AudioBuffer
  try {
    decoded = await context.decodeAudioData(copy.buffer)
  } catch {
    throw new Error('音频解码失败，可能格式不受支持')
  } finally {
    await context.close().catch(() => undefined)
  }

  const length = Math.max(1, Math.ceil(decoded.duration * ASR_SAMPLE_RATE))
  const offline = new OfflineAudioContext(1, length, ASR_SAMPLE_RATE)
  const source = offline.createBufferSource()
  source.buffer = decoded
  source.connect(offline.destination)
  source.start()
  const rendered = await offline.startRendering()
  return encodeWavPcm16(rendered.getChannelData(0), ASR_SAMPLE_RATE)
}
