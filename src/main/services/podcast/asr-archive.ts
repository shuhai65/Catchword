import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import { gunzipSync } from 'node:zlib'

const BLOCK_SIZE = 512

function readString(buffer: Buffer, offset: number, length: number): string {
  const end = buffer.indexOf(0, offset)
  const limit = offset + length
  return buffer.toString('utf8', offset, end === -1 || end > limit ? limit : end)
}

function parseOctal(buffer: Buffer, offset: number, length: number): number {
  const raw = readString(buffer, offset, length).trim()
  if (raw === '') return 0
  if (!/^[0-7]+$/.test(raw)) throw new Error('unsupported tar size')
  return Number.parseInt(raw, 8)
}

function isInside(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function safeRelativePath(raw: string, stripPrefix: string): string | null {
  if (raw.startsWith('/') || raw.startsWith('\\') || /^[A-Za-z]:/.test(raw)) {
    throw new Error('unsafe tar path')
  }
  let name = raw.replace(/\\/g, '/').replace(/^(\.\/)+/, '')
  if (stripPrefix !== '' && name.startsWith(`${stripPrefix}/`)) {
    name = name.slice(stripPrefix.length + 1)
  }
  if (name === '' || name === '.') return null
  const parts = name.split('/').filter((part) => part !== '' && part !== '.')
  if (parts.length === 0) return null
  if (parts.some((part) => part === '..' || part.includes(':'))) throw new Error('unsafe tar path')
  return parts.join(sep)
}

/**
 * 安全解压 tar（npm tarball 顶层统一为 package/）：
 * 仅接受普通文件与目录，拒绝绝对路径、盘符、..、符号链接和未知特殊项。
 */
export function extractTarBuffer(
  archive: Buffer,
  destination: string,
  stripPrefix = 'package',
): number {
  const root = resolve(destination)
  mkdirSync(root, { recursive: true })
  let offset = 0
  let files = 0
  while (offset + BLOCK_SIZE <= archive.length) {
    const header = archive.subarray(offset, offset + BLOCK_SIZE)
    if (header.every((value) => value === 0)) break
    const name = readString(header, 0, 100)
    const prefix = readString(header, 345, 155)
    const fullName = prefix === '' ? name : `${prefix}/${name}`
    const size = parseOctal(header, 124, 12)
    const type = String.fromCharCode(header[156] ?? 0)
    const rel = safeRelativePath(fullName, stripPrefix)
    const dataStart = offset + BLOCK_SIZE
    const dataEnd = dataStart + size
    if (dataEnd > archive.length) throw new Error('truncated tar archive')
    if (rel === null) {
      offset = dataStart + Math.ceil(size / BLOCK_SIZE) * BLOCK_SIZE
      continue
    }
    const target = resolve(root, rel)
    if (!isInside(root, target)) throw new Error('unsafe tar path')
    if (type === '5') {
      mkdirSync(target, { recursive: true })
    } else if (type === '0' || type === '\0') {
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, archive.subarray(dataStart, dataEnd))
      files += 1
    } else {
      throw new Error(`unsupported tar entry type: ${type}`)
    }
    offset = dataStart + Math.ceil(size / BLOCK_SIZE) * BLOCK_SIZE
  }
  return files
}

export function extractTarGz(
  archivePath: string,
  destination: string,
  stripPrefix = 'package',
): number {
  return extractTarBuffer(gunzipSync(readFileSync(archivePath)), destination, stripPrefix)
}
