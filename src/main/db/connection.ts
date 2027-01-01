import { DatabaseSync } from 'node:sqlite'
import { migrations } from './migrations'
import { log } from '../services/logger'

let db: DatabaseSync | null = null

/** 打开数据库并执行未应用的迁移；传 ':memory:' 用于单测 */
export function initDb(dbPath: string): DatabaseSync {
  closeDb()
  const conn = new DatabaseSync(dbPath)
  conn.exec('PRAGMA journal_mode = WAL')
  conn.exec('PRAGMA foreign_keys = ON')
  migrate(conn)
  db = conn
  return conn
}

function migrate(conn: DatabaseSync): void {
  const row = conn.prepare('PRAGMA user_version').get() as unknown as { user_version?: number } | undefined
  let current = typeof row?.user_version === 'number' ? row.user_version : 0
  for (const migration of migrations) {
    if (migration.version <= current) continue
    conn.exec('BEGIN')
    try {
      conn.exec(migration.up)
      conn.exec(`PRAGMA user_version = ${migration.version}`)
      conn.exec('COMMIT')
    } catch (err) {
      conn.exec('ROLLBACK')
      throw err
    }
    current = migration.version
    log.info('db migrated', { version: migration.version })
  }
}

export function getDb(): DatabaseSync {
  if (!db) throw new Error('db not initialized')
  return db
}

export function closeDb(): void {
  if (!db) return
  try {
    db.close()
  } catch {
    // 关闭失败忽略
  }
  db = null
}
