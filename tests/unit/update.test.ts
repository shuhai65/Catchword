import { describe, expect, it } from 'vitest'
import {
  compareVersions,
  createInitialUpdateState,
  describeUpdateError,
  formatBytes,
  isNewerVersion,
  normalizeReleaseNotes,
  normalizeTag,
  reduceUpdateState,
} from '../../src/shared/update'
import type { UpdateState } from '../../src/shared/update'

const NOW = Date.UTC(2027, 0, 1, 2, 0, 0)

function packagedState(): UpdateState {
  return createInitialUpdateState('0.1.0', true, true)
}

describe('软件更新：版本比较', () => {
  it('按数字段比较（0.10.0 > 0.9.0），支持 v 前缀与 build 元数据', () => {
    expect(compareVersions('0.2.0', '0.1.0')).toBe(1)
    expect(compareVersions('0.1.0', '0.2.0')).toBe(-1)
    expect(compareVersions('v0.2.0', '0.2.0')).toBe(0)
    expect(compareVersions('0.10.0', '0.9.0')).toBe(1)
    expect(compareVersions('1.0.0+build.5', '1.0.0')).toBe(0)
    expect(compareVersions('0.1', '0.1.0')).toBe(0)
  })

  it('预发布版本低于正式版本', () => {
    expect(compareVersions('1.0.0', '1.0.0-beta.1')).toBe(1)
    expect(compareVersions('1.0.0-beta.2', '1.0.0-beta.1')).toBe(1)
    expect(compareVersions('1.0.0-alpha', '1.0.0-beta')).toBe(-1)
    expect(compareVersions('1.0.0-beta.10', '1.0.0-beta.2')).toBe(1)
  })

  it('非法版本号按不更新处理', () => {
    expect(compareVersions('abc', '0.1.0')).toBe(0)
    expect(isNewerVersion('abc', '0.1.0')).toBe(false)
    expect(isNewerVersion('0.1.1', '0.1.0')).toBe(true)
    expect(isNewerVersion('0.1.0', '0.1.0')).toBe(false)
    expect(isNewerVersion('0.0.9', '0.1.0')).toBe(false)
    expect(normalizeTag('v0.2.0')).toBe('0.2.0')
    expect(normalizeTag('0.2.0')).toBe('0.2.0')
  })
})

describe('软件更新：状态机', () => {
  it('初始状态：打包版 idle，开发模式 unsupported', () => {
    const packaged = createInitialUpdateState('0.1.0', true, true)
    expect(packaged.phase).toBe('idle')
    expect(packaged.packaged).toBe(true)
    expect(packaged.autoCheck).toBe(true)
    expect(packaged.percent).toBe(0)

    const dev = createInitialUpdateState('0.1.0', false, false)
    expect(dev.phase).toBe('unsupported')
    expect(dev.packaged).toBe(false)
    expect(dev.autoCheck).toBe(false)
  })

  it('检查 → 发现新版本 → 下载进度 → 下载完成', () => {
    let state = reduceUpdateState(packagedState(), { type: 'checking' }, NOW)
    expect(state.phase).toBe('checking')

    state = reduceUpdateState(
      state,
      { type: 'available', version: '0.2.0', releaseName: 'Catchword 0.2.0' },
      NOW,
    )
    expect(state.phase).toBe('available')
    expect(state.latestVersion).toBe('0.2.0')
    expect(state.checkedAt).toBe(new Date(NOW).toISOString())
    expect(state.releaseName).toBe('Catchword 0.2.0')

    state = reduceUpdateState(
      state,
      { type: 'progress', percent: 42.36, transferred: 1000, total: 2000, bytesPerSecond: 512 },
      NOW,
    )
    expect(state.phase).toBe('downloading')
    expect(state.percent).toBe(42.4)
    expect(state.transferred).toBe(1000)
    expect(state.bytesPerSecond).toBe(512)

    state = reduceUpdateState(state, { type: 'downloaded', version: '0.2.0' }, NOW + 5000)
    expect(state.phase).toBe('downloaded')
    expect(state.percent).toBe(100)
    expect(state.downloadedAt).toBe(new Date(NOW + 5000).toISOString())
    expect(state.error).toBeNull()
  })

  it('进度百分比钳制到 0–100', () => {
    let state = packagedState()
    state = reduceUpdateState(
      state,
      { type: 'progress', percent: 150, transferred: 1, total: 1, bytesPerSecond: 0 },
      NOW,
    )
    expect(state.percent).toBe(100)
    state = reduceUpdateState(
      state,
      { type: 'progress', percent: -8, transferred: 0, total: 0, bytesPerSecond: 0 },
      NOW,
    )
    expect(state.percent).toBe(0)
  })

  it('取消下载回到 available（保留版本），无版本信息时回 idle', () => {
    const available = reduceUpdateState(packagedState(), { type: 'available', version: '0.2.0' }, NOW)
    const downloading = reduceUpdateState(
      available,
      { type: 'progress', percent: 30, transferred: 30, total: 100, bytesPerSecond: 10 },
      NOW,
    )
    const cancelled = reduceUpdateState(downloading, { type: 'cancelled' }, NOW)
    expect(cancelled.phase).toBe('available')
    expect(cancelled.latestVersion).toBe('0.2.0')
    expect(cancelled.percent).toBe(0)
    expect(cancelled.transferred).toBe(0)

    const noVersion = reduceUpdateState(packagedState(), { type: 'cancelled' }, NOW)
    expect(noVersion.phase).toBe('idle')
  })

  it('错误记录失败阶段：检查失败为 check，下载失败为 download，显式 stage 优先', () => {
    const checking = reduceUpdateState(packagedState(), { type: 'checking' }, NOW)
    const checkFailed = reduceUpdateState(checking, { type: 'error', message: '无法连接 GitHub' }, NOW)
    expect(checkFailed.phase).toBe('error')
    expect(checkFailed.error).toBe('无法连接 GitHub')
    expect(checkFailed.errorStage).toBe('check')

    const downloading = reduceUpdateState(
      reduceUpdateState(packagedState(), { type: 'available', version: '0.2.0' }, NOW),
      { type: 'progress', percent: 10, transferred: 1, total: 10, bytesPerSecond: 1 },
      NOW,
    )
    const downloadFailed = reduceUpdateState(
      downloading,
      { type: 'error', message: '安装包校验失败', stage: 'download' },
      NOW,
    )
    expect(downloadFailed.phase).toBe('error')
    expect(downloadFailed.errorStage).toBe('download')
    expect(downloadFailed.latestVersion).toBe('0.2.0')
    expect(downloadFailed.percent).toBe(0)

    // 重新检查清除错误
    const retried = reduceUpdateState(downloadFailed, { type: 'checking' }, NOW)
    expect(retried.phase).toBe('checking')
    expect(retried.error).toBeNull()
    expect(retried.errorStage).toBeNull()
  })

  it('已是最新版本清空版本信息；检查中忽略重复 checking；下载中忽略 checking', () => {
    let state = reduceUpdateState(packagedState(), { type: 'available', version: '0.2.0' }, NOW)
    state = reduceUpdateState(state, { type: 'not-available', version: '0.1.0' }, NOW + 1000)
    expect(state.phase).toBe('not-available')
    expect(state.latestVersion).toBe('0.1.0')
    expect(state.releaseNotes).toBeNull()
    expect(state.checkedAt).toBe(new Date(NOW + 1000).toISOString())

    const checking = reduceUpdateState(packagedState(), { type: 'checking' }, NOW)
    expect(reduceUpdateState(checking, { type: 'checking' }, NOW)).toBe(checking)

    const downloading = reduceUpdateState(
      state,
      { type: 'progress', percent: 5, transferred: 5, total: 100, bytesPerSecond: 1 },
      NOW,
    )
    expect(reduceUpdateState(downloading, { type: 'checking' }, NOW)).toBe(downloading)
  })

  it('Release 说明（meta）合并到可用 / 下载 / 已下载 / 失败状态，其他阶段忽略', () => {
    const idle = packagedState()
    expect(
      reduceUpdateState(idle, { type: 'meta', releaseNotes: '说明', releaseUrl: 'https://x' }, NOW),
    ).toBe(idle)

    let state = reduceUpdateState(
      idle,
      { type: 'available', version: '0.2.0', releaseUrl: 'https://github.com/shuhai65/Catchword/releases/tag/v0.2.0' },
      NOW,
    )
    state = reduceUpdateState(
      state,
      {
        type: 'meta',
        releaseName: 'Catchword 0.2.0',
        releaseNotes: '## 更新\r\n- 修复若干问题',
        releaseUrl: 'https://github.com/shuhai65/Catchword/releases/tag/v0.2.0',
        publishedAt: '2027-01-01T00:00:00Z',
      },
      NOW,
    )
    expect(state.releaseName).toBe('Catchword 0.2.0')
    expect(state.releaseNotes).toBe('## 更新\n- 修复若干问题')
    expect(state.publishedAt).toBe('2027-01-01T00:00:00Z')

    // 后续 meta 缺字段时不覆盖已有值
    state = reduceUpdateState(state, { type: 'meta', releaseName: null }, NOW)
    expect(state.releaseName).toBe('Catchword 0.2.0')
  })

  it('自动检查开关事件同步 autoCheck', () => {
    const off = reduceUpdateState(packagedState(), { type: 'autoCheck', enabled: false }, NOW)
    expect(off.autoCheck).toBe(false)
    expect(off.phase).toBe('idle')
  })
})

describe('软件更新：格式化与错误映射', () => {
  it('formatBytes', () => {
    expect(formatBytes(0)).toBe('0 B')
    expect(formatBytes(-1)).toBe('0 B')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1024)).toBe('1.0 KB')
    expect(formatBytes(1024 * 1024 * 1.5)).toBe('1.5 MB')
    expect(formatBytes(1024 * 1024 * 160)).toBe('160.0 MB')
  })

  it('normalizeReleaseNotes：字符串 / 数组 / 空值 / 限长', () => {
    expect(normalizeReleaseNotes(null)).toBeNull()
    expect(normalizeReleaseNotes('  ')).toBeNull()
    expect(normalizeReleaseNotes('  hello  ')).toBe('hello')
    expect(normalizeReleaseNotes([{ note: 'a' }, 'b'])).toBe('a\n\nb')
    expect(normalizeReleaseNotes({ note: 'x' })).toBeNull()
    const long = 'x'.repeat(5000)
    const normalized = normalizeReleaseNotes(long)
    expect(normalized).not.toBeNull()
    expect(normalized?.length).toBe(4001)
    expect(normalized?.endsWith('…')).toBe(true)
  })

  it('describeUpdateError：常见错误映射为中文提示', () => {
    expect(describeUpdateError({ code: 'ERR_UPDATER_NO_PUBLISHED_VERSIONS' })).toContain('尚未发布')
    expect(describeUpdateError({ message: 'No published versions on GitHub' })).toContain('尚未发布')
    expect(describeUpdateError({ message: 'Cannot find latest.yml in the latest release artifacts' })).toContain(
      'latest.yml',
    )
    expect(describeUpdateError({ code: 'ERR_UPDATER_INVALID_SIGNATURE' })).toContain('签名')
    expect(describeUpdateError({ message: 'sha512 checksum mismatch' })).toContain('sha512')
    expect(describeUpdateError({ code: 'ERR_UPDATER_INVALID_VERSION' })).toContain('版本号')
    expect(describeUpdateError({ message: 'net::ERR_INTERNET_DISCONNECTED' })).toContain('无法连接 GitHub')
    expect(describeUpdateError({ message: 'request to https://api.github.com failed, reason: ETIMEDOUT' })).toContain(
      '无法连接 GitHub',
    )
    expect(describeUpdateError({ name: 'CancellationError' })).toBe('已取消下载')
    expect(describeUpdateError({ message: 'boom\nstack line' })).toBe('更新失败：boom')
    expect(describeUpdateError({})).toBe('更新失败，请稍后重试')
  })
})
