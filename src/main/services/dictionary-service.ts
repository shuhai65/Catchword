import {
  createReadStream,
  createWriteStream,
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { AppError } from '../../shared/errors'
import { DICTIONARIES, findDictionary, type DictionaryCatalogItem } from '../../shared/dictionaries'
import { formatMeaning } from '../../shared/meaning-format'
import type { DictProgress, DictionaryStatus } from '../../shared/types'
import { CsvStreamParser, parseEcdictRow } from './dictionary-csv'
import { httpFetch } from './http'
import { log } from './logger'
import { getPaths } from './paths'

/**
 * 开源词典下载与查询（见 docs/04-contracts.md §9）：
 * - 下载 ECDICT CSV 到 tmp → 流式解析写入 dicts/<id>.db（SQLite：entries(word, phonetic, translation, tag)）
 * - 写入 dicts/<id>.meta.json 记录词条数
 * - lookupWord 供引擎模式查音标与中文释义（未安装词典时返回 null，调用方回退到引擎翻译）
 */

interface DictMeta {
  entries: number
  builtAt: string
}

const downloading = new Set<string>()
const lookupCache = new Map<
  string,
  { db: DatabaseSync; stmt: ReturnType<DatabaseSync['prepare']> }
>()
/** 已清洗释义的结果缓存（含未命中的 null），避免重复 formatMeaning / 查询；上限 5000 条 */
const resultCache = new Map<string, DictionaryEntry | null>()
const RESULT_CACHE_LIMIT = 5000

function cacheResult(key: string, value: DictionaryEntry | null): DictionaryEntry | null {
  if (resultCache.size >= RESULT_CACHE_LIMIT) {
    const oldest = resultCache.keys().next().value
    if (oldest !== undefined) resultCache.delete(oldest)
  }
  resultCache.set(key, value)
  return value
}

function dictDir(): string {
  return getPaths().dicts
}

function dbPath(id: string): string {
  return join(dictDir(), `${id}.db`)
}

function metaPath(id: string): string {
  return join(dictDir(), `${id}.meta.json`)
}

function readMeta(id: string): DictMeta | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(metaPath(id), 'utf8'))
    if (parsed && typeof parsed === 'object') {
      const meta = parsed as Partial<DictMeta>
      if (typeof meta.entries === 'number' && Number.isFinite(meta.entries)) {
        return {
          entries: meta.entries,
          builtAt: typeof meta.builtAt === 'string' ? meta.builtAt : '',
        }
      }
    }
  } catch {
    // 无 meta 或损坏：下面用数据库计数兜底
  }
  return null
}

function countEntries(id: string): number {
  try {
    const db = new DatabaseSync(dbPath(id), { readOnly: true })
    try {
      const row = db.prepare('SELECT COUNT(*) AS n FROM entries').get() as
        { n?: number } | undefined
      return row?.n ?? 0
    } finally {
      db.close()
    }
  } catch {
    return 0
  }
}

function statusOf(item: DictionaryCatalogItem): DictionaryStatus {
  const file = dbPath(item.id)
  const installed = existsSync(file)
  let entries = 0
  let sizeBytes = 0
  if (installed) {
    try {
      sizeBytes = statSync(file).size
    } catch {
      sizeBytes = 0
    }
    entries = readMeta(item.id)?.entries ?? countEntries(item.id)
  }
  return {
    id: item.id,
    name: item.name,
    description: item.description,
    license: item.license,
    homepage: item.homepage,
    approxSizeMb: item.approxSizeMb,
    installed,
    entries,
    sizeBytes,
    downloading: downloading.has(item.id),
  }
}

export function listDictionaries(): DictionaryStatus[] {
  return DICTIONARIES.map(statusOf)
}

function emitProgress(
  onProgress: (progress: DictProgress) => void,
  id: string,
  phase: DictProgress['phase'],
  received: number,
  total: number,
): void {
  const percent = total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0
  onProgress({ id, phase, received, total, percent })
}

async function downloadToFile(
  url: string,
  target: string,
  id: string,
  onProgress: (progress: DictProgress) => void,
): Promise<void> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15 * 60_000)
  let response: Response
  try {
    response = await httpFetch(url, { signal: controller.signal })
  } catch (err) {
    clearTimeout(timer)
    if (err instanceof Error && err.name === 'AbortError') {
      throw new AppError('E_DICT_FAILED', '词典下载超时，请检查网络后重试')
    }
    log.warn('dictionary download network error', { id, err: String(err) })
    throw new AppError('E_LLM_NETWORK')
  }
  try {
    if (!response.ok) {
      log.warn('dictionary download http error', { id, status: response.status })
      throw new AppError(
        'E_DICT_FAILED',
        `词典下载失败（HTTP ${response.status}），请检查网络后重试`,
      )
    }
    const total = Number(response.headers.get('content-length') ?? '0') || 0
    const out = createWriteStream(target)
    let received = 0
    let lastEmit = 0
    try {
      if (response.body) {
        const reader = response.body.getReader()
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          if (value) {
            received += value.byteLength
            if (!out.write(value)) {
              await new Promise<void>((resolve) => out.once('drain', () => resolve()))
            }
            const now = Date.now()
            if (now - lastEmit >= 200) {
              lastEmit = now
              emitProgress(onProgress, id, 'download', received, total)
            }
          }
        }
      } else {
        const buf = Buffer.from(await response.arrayBuffer())
        received = buf.byteLength
        out.write(buf)
      }
      await new Promise<void>((resolve, reject) => {
        out.end(() => resolve())
        out.on('error', reject)
      })
    } catch (err) {
      out.destroy()
      throw err
    }
    emitProgress(onProgress, id, 'download', received, total || received)
  } finally {
    clearTimeout(timer)
  }
}

async function buildDatabase(
  csvPath: string,
  targetDb: string,
  id: string,
  onProgress: (progress: DictProgress) => void,
): Promise<number> {
  const tmpDb = `${targetDb}.tmp`
  rmSync(tmpDb, { force: true })
  const db = new DatabaseSync(tmpDb)
  let entries = 0
  try {
    db.exec('PRAGMA journal_mode = OFF')
    db.exec('PRAGMA synchronous = OFF')
    db.exec(
      "CREATE TABLE entries (word TEXT PRIMARY KEY, phonetic TEXT NOT NULL DEFAULT '', translation TEXT NOT NULL DEFAULT '', tag TEXT NOT NULL DEFAULT '')",
    )
    const insert = db.prepare(
      'INSERT OR REPLACE INTO entries (word, phonetic, translation, tag) VALUES (?, ?, ?, ?)',
    )
    const parser = new CsvStreamParser()
    const totalBytes = statSync(csvPath).size
    let processedBytes = 0
    let lastEmit = 0
    let inTransaction = false

    const flush = (rows: string[][]): void => {
      for (const row of rows) {
        const entry = parseEcdictRow(row)
        if (!entry) continue
        insert.run(entry.word, entry.phonetic, entry.translation, entry.tag)
        entries += 1
      }
    }

    db.exec('BEGIN')
    inTransaction = true
    const stream = createReadStream(csvPath, { encoding: 'utf8', highWaterMark: 1024 * 1024 })
    for await (const chunk of stream) {
      const text = typeof chunk === 'string' ? chunk : String(chunk)
      processedBytes += Buffer.byteLength(text)
      flush(parser.push(text))
      const now = Date.now()
      if (now - lastEmit >= 250) {
        lastEmit = now
        emitProgress(onProgress, id, 'index', processedBytes, totalBytes)
      }
    }
    flush(parser.end())
    if (inTransaction) {
      db.exec('COMMIT')
      inTransaction = false
    }
    emitProgress(onProgress, id, 'index', totalBytes, totalBytes)
  } catch (err) {
    try {
      db.exec('ROLLBACK')
    } catch {
      // 忽略回滚失败
    }
    db.close()
    rmSync(tmpDb, { force: true })
    throw err
  }
  db.close()
  renameSync(tmpDb, targetDb)
  return entries
}

/** 下载并安装词典；完成后返回最新状态列表 */
export async function downloadDictionary(
  id: string,
  onProgress: (progress: DictProgress) => void,
): Promise<DictionaryStatus[]> {
  const item = findDictionary(id)
  if (!item) throw new AppError('E_DICT_NOT_FOUND')
  if (downloading.has(id)) return listDictionaries()

  downloading.add(id)
  const csvPart = join(getPaths().tmp, `${id}.csv.part`)
  const targetDb = dbPath(id)
  try {
    await downloadToFile(item.url, csvPart, id, onProgress)
    const entries = await buildDatabase(csvPart, targetDb, id, onProgress)
    const meta: DictMeta = { entries, builtAt: new Date().toISOString() }
    writeFileSync(metaPath(id), `${JSON.stringify(meta)}\n`, 'utf8')
    resultCache.clear()
    log.info('dictionary installed', { id, entries })
  } catch (err) {
    log.warn('dictionary install failed', { id, err: String(err) })
    if (err instanceof AppError) throw err
    throw new AppError('E_DICT_FAILED')
  } finally {
    downloading.delete(id)
    rmSync(csvPart, { force: true })
  }
  return listDictionaries()
}

/** 关闭所有已打开的词典连接（删除词典、应用退出、单测清理时调用） */
export function closeDictionaryHandles(): void {
  resultCache.clear()
  for (const handle of lookupCache.values()) {
    try {
      handle.db.close()
    } catch {
      // 忽略关闭失败
    }
  }
  lookupCache.clear()
}

export function removeDictionary(id: string): DictionaryStatus[] {
  const item = findDictionary(id)
  if (!item) throw new AppError('E_DICT_NOT_FOUND')
  const cached = lookupCache.get(id)
  if (cached) {
    try {
      cached.db.close()
    } catch {
      // 忽略关闭失败
    }
    lookupCache.delete(id)
  }
  resultCache.clear()
  rmSync(dbPath(id), { force: true })
  rmSync(metaPath(id), { force: true })
  log.info('dictionary removed', { id })
  return listDictionaries()
}

export interface DictionaryEntry {
  phonetic: string
  translation: string
}

function formatPhonetic(raw: string): string {
  const value = raw.trim()
  if (value === '') return ''
  return value.startsWith('/') ? value : `/${value}/`
}

/** 清洗词典释义：去掉 ECDICT 原始格式（字面 \n、词性前缀、[医] 等领域标签），统一标点并限长 80 字 */
export function cleanDictionaryTranslation(raw: string): string {
  return formatMeaning(raw)
}

function openLookup(
  id: string,
): { db: DatabaseSync; stmt: ReturnType<DatabaseSync['prepare']> } | null {
  const cached = lookupCache.get(id)
  if (cached) return cached
  if (!existsSync(dbPath(id))) return null
  try {
    const db = new DatabaseSync(dbPath(id), { readOnly: true })
    const stmt = db.prepare('SELECT phonetic, translation FROM entries WHERE word = ?')
    const handle = { db, stmt }
    lookupCache.set(id, handle)
    return handle
  } catch (err) {
    log.warn('dictionary open failed', { id, err: String(err) })
    return null
  }
}

/** 查询单词（小写原形）；未安装词典、路径未初始化或查不到返回 null */
export function lookupWord(word: string): DictionaryEntry | null {
  const key = word.trim().toLowerCase()
  if (key === '') return null
  if (resultCache.has(key)) return resultCache.get(key) ?? null
  try {
    for (const item of DICTIONARIES) {
      const handle = openLookup(item.id)
      if (!handle) continue
      try {
        const row = handle.stmt.get(key) as { phonetic?: string; translation?: string } | undefined
        if (!row) continue
        const translation = cleanDictionaryTranslation(row.translation ?? '')
        const phonetic = formatPhonetic(row.phonetic ?? '')
        if (translation === '' && phonetic === '') continue
        return cacheResult(key, { phonetic, translation })
      } catch (err) {
        log.warn('dictionary lookup failed', { id: item.id, err: String(err) })
      }
    }
  } catch (err) {
    // 路径尚未初始化（如单测未 ensureDirs）时静默视为无词典
    log.warn('dictionary lookup unavailable', { err: String(err) })
  }
  return cacheResult(key, null)
}

/** 是否有任意词典已安装（供提示/日志） */
export function hasInstalledDictionary(): boolean {
  return DICTIONARIES.some((item) => existsSync(dbPath(item.id)))
}
