import type { IpcMain } from 'electron'

/** Shape of a domain module. */
export interface DomainModule {
  register(ipcMain: IpcMain): void
}
