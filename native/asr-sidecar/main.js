'use strict'

const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')

const CHUNK_SECONDS = 25
const SAMPLE_RATE = 16000
const MODELS = new Set(['tiny', 'base', 'small'])
const runtimeDir = process.env.CATCHWORD_ASR_RUNTIME || ''
const modelsRoot = process.env.CATCHWORD_ASR_MODELS || ''

console.log = (...args) => console.error(...args)
console.info = (...args) => console.error(...args)
console.warn = (...args) => console.error(...args)

function send(payload) {
  process.stdout.write(`${JSON.stringify(payload)}\n`)
}

function sendError(code, message) {
  send({ type: 'error', code, message })
}

let sherpa
try {
  if (runtimeDir === '') throw new Error('runtime directory is missing')
  sherpa = require(path.join(runtimeDir, 'node_modules', 'sherpa-onnx-node'))
} catch {
  sendError('E_RUNTIME', '本机 ASR 运行时加载失败，请重新安装运行时')
  process.exit(1)
}

function modelPaths(model) {
  const prefix = `${model}.en`
  const dir = path.join(modelsRoot, model)
  return {
    encoder: path.join(dir, `${prefix}-encoder.int8.onnx`),
    decoder: path.join(dir, `${prefix}-decoder.int8.onnx`),
    tokens: path.join(dir, `${prefix}-tokens.txt`),
  }
}

function assertModel(model) {
  if (!MODELS.has(model)) throw Object.assign(new Error('模型无效'), { code: 'E_MODEL' })
  const files = modelPaths(model)
  for (const file of [files.encoder, files.decoder, files.tokens]) {
    if (!fs.existsSync(file)) {
      throw Object.assign(new Error('本机 ASR 模型文件缺失，请到设置重新下载'), { code: 'E_MODEL_MISSING' })
    }
  }
  return files
}

function transcribe(payload) {
  const model = String(payload.model || '')
  const language = payload.language === 'zh' ? 'zh' : 'en'
  const wavPath = String(payload.wavPath || '')
  const files = assertModel(model)
  let wave
  try {
    wave = sherpa.readWave(wavPath)
  } catch {
    throw Object.assign(new Error('临时 WAV 无法读取，请重试'), { code: 'E_WAV_INVALID' })
  }
  if (
    !wave ||
    wave.sampleRate !== SAMPLE_RATE ||
    !wave.samples ||
    typeof wave.samples.length !== 'number' ||
    wave.samples.length === 0
  ) {
    throw Object.assign(new Error('音频必须是 16kHz 单声道 WAV'), { code: 'E_WAV_INVALID' })
  }

  let recognizer
  try {
    recognizer = new sherpa.OfflineRecognizer({
      featConfig: { sampleRate: SAMPLE_RATE, featureDim: 80 },
      modelConfig: {
        whisper: {
          encoder: files.encoder,
          decoder: files.decoder,
          language,
          task: 'transcribe',
        },
        tokens: files.tokens,
        numThreads: 2,
        provider: 'cpu',
        debug: 0,
      },
    })
  } catch {
    throw Object.assign(new Error('本机 Whisper 模型加载失败，请重试或换更小模型'), {
      code: 'E_MODEL_LOAD',
    })
  }

  const chunkLength = CHUNK_SECONDS * wave.sampleRate
  const total = Math.ceil(wave.samples.length / chunkLength)
  const cues = []
  send({ type: 'progress', done: 0, total })
  for (let index = 0; index < total; index++) {
    const start = index * chunkLength
    const end = Math.min(wave.samples.length, start + chunkLength)
    const chunk = new Float32Array(end - start)
    if (typeof wave.samples.subarray === 'function') {
      chunk.set(wave.samples.subarray(start, end))
    } else {
      for (let cursor = start; cursor < end; cursor++) chunk[cursor - start] = wave.samples[cursor]
    }
    try {
      const stream = recognizer.createStream()
      stream.acceptWaveform({ sampleRate: wave.sampleRate, samples: chunk })
      recognizer.decode(stream)
      const text = String(recognizer.getResult(stream).text || '').trim()
      if (text !== '') {
        cues.push({
          startMs: Math.round((start / wave.sampleRate) * 1000),
          endMs: Math.round((end / wave.sampleRate) * 1000),
          text,
        })
      }
    } catch {
      throw Object.assign(new Error('本机 Whisper 识别失败，请重试或换更小模型'), {
        code: 'E_DECODE',
      })
    }
    send({ type: 'progress', done: index + 1, total })
  }
  return cues
}

let busy = false
const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })

input.on('line', (line) => {
  let payload
  try {
    payload = JSON.parse(line)
  } catch {
    sendError('E_PROTOCOL', '本机 ASR 请求格式异常')
    return
  }
  if (payload && payload.cmd === 'exit') {
    process.exit(0)
  }
  if (!payload || payload.cmd !== 'transcribe') {
    sendError('E_PROTOCOL', '本机 ASR 不支持该命令')
    return
  }
  if (busy) {
    sendError('E_BUSY', '本机 ASR 正忙，请稍后重试')
    return
  }
  busy = true
  try {
    const cues = transcribe(payload)
    send({ type: 'result', cues })
  } catch (err) {
    sendError(err && err.code ? String(err.code) : 'E_ASR', (err && err.message) || '本机语音识别失败')
  } finally {
    busy = false
  }
})

input.on('close', () => process.exit(0))
send({ type: 'ready', version: `2.0.4 / Node ${process.versions.node}` })
