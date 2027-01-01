import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { migrateLegacyUserData } from '../../src/main/services/paths'

describe('migrateLegacyUserData（zhaici → catchword）', () => {
  it('把旧版数据目录迁移为 catchword，并重命名数据库与 WAL 文件', () => {
    const root = mkdtempSync(join(tmpdir(), 'catchword-legacy-'))
    try {
      mkdirSync(join(root, 'zhaici', 'data'), { recursive: true })
      writeFileSync(join(root, 'zhaici', 'data', 'zhaici.db'), 'db')
      writeFileSync(join(root, 'zhaici', 'data', 'zhaici.db-wal'), 'wal')
      writeFileSync(join(root, 'zhaici', 'config.json'), '{"version":2}')

      expect(migrateLegacyUserData(root)).toBe(true)
      expect(existsSync(join(root, 'zhaici'))).toBe(false)
      expect(readFileSync(join(root, 'catchword', 'config.json'), 'utf8')).toBe('{"version":2}')
      expect(readFileSync(join(root, 'catchword', 'data', 'catchword.db'), 'utf8')).toBe('db')
      expect(readFileSync(join(root, 'catchword', 'data', 'catchword.db-wal'), 'utf8')).toBe('wal')
      expect(existsSync(join(root, 'catchword', 'data', 'zhaici.db'))).toBe(false)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('新版目录已存在或旧目录不存在时不迁移', () => {
    const root = mkdtempSync(join(tmpdir(), 'catchword-legacy-'))
    try {
      expect(migrateLegacyUserData(root)).toBe(false)
      mkdirSync(join(root, 'catchword'), { recursive: true })
      mkdirSync(join(root, 'zhaici'), { recursive: true })
      expect(migrateLegacyUserData(root)).toBe(false)
      expect(existsSync(join(root, 'zhaici'))).toBe(true)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
