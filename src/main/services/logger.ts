import log from 'electron-log/main'
import { join } from 'node:path'

export function initLogger(userData: string): void {
  log.initialize({ preload: false })
  log.transports.file.resolvePathFn = () => {
    const day = new Date().toISOString().slice(0, 10)
    return join(userData, 'logs', `main-${day}.log`)
  }
  log.transports.file.level = 'info'
  log.transports.console.level = 'info'
}

export { log }
