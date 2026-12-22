import type { IpcMain } from 'electron'
import type { DomainName } from '@shared/ipc'
import type { DomainModule } from './types'
import * as system from './system'
import * as today from './today'
import * as overview from './overview'
import * as storage from './storage'
import * as backups from './backups'
import * as settings from './settings'
import * as rules from './rules'
import * as hooks from './hooks'
import * as permissions from './permissions'
import * as skills from './skills'
import * as agents from './agents'
import * as commands from './commands'
import * as plugins from './plugins'
import * as mods from './mods'
import * as mcp from './mcp'
import * as projects from './projects'
import * as memory from './memory'
import * as plans from './plans'
import * as history from './history'
import * as search from './search'
import * as limits from './limits'
import * as sessions from './sessions'
import * as connect from './connect'
import * as menubar from './menubar'
import * as profiles from './profiles'
import * as archive from './archive'
import * as context from './context'
import * as team from './team'
import * as optimize from './optimize'
import * as shortcuts from './shortcuts'
import * as desktopShortcuts from './desktopShortcuts'

/** Every domain. Do not edit when adding methods: just implement them in `domains/<name>.ts`. */
export const domainModules: Record<DomainName, DomainModule> = {
  system,
  today,
  overview,
  storage,
  backups,
  settings,
  rules,
  hooks,
  permissions,
  skills,
  agents,
  commands,
  plugins,
  mods,
  mcp,
  projects,
  memory,
  plans,
  history,
  search,
  limits,
  sessions,
  connect,
  menubar,
  profiles,
  archive,
  context,
  team,
  optimize,
  shortcuts,
  desktopShortcuts
}

export function registerAll(ipcMain: IpcMain): void {
  for (const m of Object.values(domainModules)) m.register(ipcMain)
}
