/** vitest 环境下的 electron-log 替身（单测不依赖 Electron 运行时） */
const noop = (): void => {}

export default {
  initialize: noop,
  info: noop,
  warn: noop,
  error: noop,
  transports: {
    file: { resolvePathFn: undefined as unknown, level: 'info' },
    console: { level: 'info' },
  },
}
