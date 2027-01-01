import { ipcMain } from 'electron'
import { IPC } from '../../shared/ipc'
import { ok } from '../../shared/errors'
import type { IpcResult } from '../../shared/errors'
import type { UpdateState } from '../../shared/update'
import {
  cancelDownload,
  checkForUpdates,
  downloadUpdate,
  getUpdateState,
  installUpdate,
  openReleasePage,
} from '../services/update-service'
import { toFailure } from './helpers'

/** 软件更新 IPC（M11，见 docs/04-contracts.md §12） */
export function registerUpdateIpc(): void {
  ipcMain.handle(IPC.updateGetState, (): IpcResult<UpdateState> => ok(getUpdateState()))

  ipcMain.handle(IPC.updateCheck, async (): Promise<IpcResult<UpdateState>> => {
    try {
      return ok(await checkForUpdates(true))
    } catch (err) {
      return toFailure(err, 'update:check')
    }
  })

  ipcMain.handle(IPC.updateDownload, async (): Promise<IpcResult<UpdateState>> => {
    try {
      return ok(await downloadUpdate())
    } catch (err) {
      return toFailure(err, 'update:download')
    }
  })

  ipcMain.handle(IPC.updateCancelDownload, (): IpcResult<UpdateState> => ok(cancelDownload()))

  ipcMain.handle(IPC.updateInstall, (): IpcResult<{ installing: boolean }> => {
    try {
      return ok(installUpdate())
    } catch (err) {
      return toFailure(err, 'update:install')
    }
  })

  ipcMain.handle(IPC.updateOpenReleasePage, async (): Promise<IpcResult<{ opened: true }>> => {
    try {
      await openReleasePage()
      return ok({ opened: true })
    } catch (err) {
      return toFailure(err, 'update:openReleasePage')
    }
  })
}
