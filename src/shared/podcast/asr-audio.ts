import { ASR_SAMPLE_RATE } from './asr-models'

export interface WavInfo {
  audioFormat: number
  channels: number
  sampleRate: number
  bitsPerSample: number
  dataOffset: number
  dataSize: number
  durationSec: number
}

function writeAscii(bytes: Uint8Array, offset: number, text: string): void {
  for (let index = 0; index < text.length; index++) bytes[offset + index] = text.charCodeAt(index)
}

/** Float32 PCM → 16bit 单声道 WAV（默认 16k）；纯函数，供渲染层与单测复用 */
export function encodeWavPcm16(samples: Float32Array, sampleRate = ASR_SAMPLE_RATE): Uint8Array {
  const dataSize = samples.length * 2
  const bytes = new Uint8Array(44 + dataSize)
  const view = new DataView(bytes.buffer)
  writeAscii(bytes, 0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeAscii(bytes, 8, 'WAVE')
  writeAscii(bytes, 12, 'fmt ')
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, 1, true)
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true)
  view.setUint16(32, 2, true)
  view.setUint16(34, 16, true)
  writeAscii(bytes, 36, 'data')
  view.setUint32(40, dataSize, true)
  for (let index = 0; index < samples.length; index++) {
    const clamped = Math.max(-1, Math.min(1, samples[index] ?? 0))
    const value = Math.round(clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff)
    view.setInt16(44 + index * 2, value, true)
  }
  return bytes
}

/** 解析 WAV fmt/data 块；不是合法 PCM WAV 时返回 null */
export function parseWav(bytes: Uint8Array): WavInfo | null {
  if (bytes.byteLength < 44 || bytes.byteOffset + bytes.byteLength > bytes.buffer.byteLength)
    return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (readAscii(bytes, 0, 4) !== 'RIFF' || readAscii(bytes, 8, 4) !== 'WAVE') return null
  let audioFormat = 0
  let channels = 0
  let sampleRate = 0
  let bitsPerSample = 0
  let dataOffset = -1
  let dataSize = 0
  let offset = 12
  while (offset + 8 <= bytes.byteLength) {
    const id = readAscii(bytes, offset, 4)
    const size = view.getUint32(offset + 4, true)
    const body = offset + 8
    if (body + size > bytes.byteLength) return null
    if (id === 'fmt ') {
      if (size < 16) return null
      audioFormat = view.getUint16(body, true)
      channels = view.getUint16(body + 2, true)
      sampleRate = view.getUint32(body + 4, true)
      bitsPerSample = view.getUint16(body + 14, true)
    } else if (id === 'data') {
      dataOffset = body
      dataSize = size
    }
    offset = body + size + (size % 2)
  }
  if (
    audioFormat === 0 ||
    channels === 0 ||
    sampleRate === 0 ||
    bitsPerSample === 0 ||
    dataOffset < 0
  ) {
    return null
  }
  const byteRate = (sampleRate * channels * bitsPerSample) / 8
  return {
    audioFormat,
    channels,
    sampleRate,
    bitsPerSample,
    dataOffset,
    dataSize,
    durationSec: byteRate > 0 ? dataSize / byteRate : 0,
  }
}

/** 校验本机 ASR 输入必须是 16k / 单声道 / 16bit PCM WAV */
export function parseAsrWav(bytes: Uint8Array): WavInfo | null {
  const info = parseWav(bytes)
  if (!info) return null
  if (info.audioFormat !== 1 || info.channels !== 1 || info.bitsPerSample !== 16) return null
  if (info.sampleRate !== ASR_SAMPLE_RATE || info.dataSize <= 0) return null
  return info
}

function readAscii(bytes: Uint8Array, offset: number, length: number): string {
  let out = ''
  for (let index = offset; index < offset + length; index++)
    out += String.fromCharCode(bytes[index] ?? 0)
  return out
}
