import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'

export interface AppPaths {
  root: string
  data: string
  screenshots: string
  tmp: string
  logs: string
  dicts: string
  asr: string
}

let current: AppPaths | null = null

export function ensureDirs(root: string): AppPaths {
  const paths: AppPaths = {
    root,
    data: join(root, 'data'),
    screenshots: join(root, 'screenshots'),
    tmp: join(root, 'tmp'),
    logs: join(root, 'logs'),
    dicts: join(root, 'dicts'),
    asr: join(root, 'asr'),
  }
  for (const dir of Object.values(paths)) {
    mkdirSync(dir, { recursive: true })
  }
  cleanTmp(paths.tmp)
  current = paths
  return paths
}

/** 获取启动时初始化的目录（必须在 ensureDirs 之后调用） */
export function getPaths(): AppPaths {
  if (!current) throw new Error('paths not initialized')
  return current
}

/**
 * 旧版数据目录迁移（zhaici → catchword，见 docs/03-data-model.md §1）：
 * 新版目录不存在而旧目录存在时，把旧目录整体改名为 catchword（改名失败则递归复制），
 * 并把 data/zhaici.db（含 -wal/-shm）改名为 catchword.db。返回是否发生了迁移。
 */
export function migrateLegacyUserData(appDataDir: string): boolean {
  const legacy = join(appDataDir, 'zhaici')
  const target = join(appDataDir, 'catchword')
  if (!existsSync(legacy) || existsSync(target)) return false
  try {
    renameSync(legacy, target)
  } catch {
    cpSync(legacy, target, { recursive: true })
  }
  const legacyDb = join(target, 'data', 'zhaici.db')
  if (existsSync(legacyDb)) {
    const newDb = join(target, 'data', 'catchword.db')
    renameSync(legacyDb, newDb)
    for (const suffix of ['-wal', '-shm']) {
      if (existsSync(legacyDb + suffix)) renameSync(legacyDb + suffix, newDb + suffix)
    }
  }
  return true
}

/** 启动时清空截屏临时文件，返回清理数量 */
export function cleanTmp(tmpDir: string): number {
  if (!existsSync(tmpDir)) return 0
  let removed = 0
  for (const name of readdirSync(tmpDir)) {
    try {
      rmSync(join(tmpDir, name), { force: true })
      removed += 1
    } catch {
      // 被占用的文件留给下次启动清理
    }
  }
  return removed
}

/**
 * 递归删除 rootDir 下未被引用的 .png 文件（孤儿截图），返回删除数量。
 * 只处理 rootDir 目录内的文件；referenced 需为绝对路径集合
 */
export function removeOrphanPngs(rootDir: string, referenced: ReadonlySet<string>): number {
  const root = resolve(rootDir)
  if (!existsSync(root)) return 0
  let removed = 0
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.png')) continue
      const target = resolve(full)
      if (target !== root && !target.startsWith(root + sep)) continue
      if (referenced.has(target)) continue
      try {
        statSync(target)
        rmSync(target, { force: true })
        removed += 1
      } catch {
        // 删除失败忽略，下次再清理
      }
    }
  }
  walk(root)
  return removed
}
