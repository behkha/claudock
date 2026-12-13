import fsp from 'node:fs/promises'
import path from 'node:path'
import type { DkPending } from '@shared/api/desktopShortcuts'
import type { AlertPrefs } from '@shared/api/sessions'
import { THEME_PREFS, type ThemePref } from '@shared/types'
import { DEFAULT_ALERT_PREFS, normalizeAlertPrefs } from './connect/sessionModel'
import { userDataDir } from './paths'

/** App preferences (NOT the Claude config): <userData>/prefs.json. */
interface Prefs {
  theme: ThemePref
  /** The "needs me" alert rule (src/main/domains/sessions.ts). */
  alerts: AlertPrefs
  /** The menu bar item (the tray icon on Windows and Linux) is shown. On by default, except on Windows, where Connect
   *  (sessions and live limits) isn't available yet and the icon would show nothing but its tooltip. */
  menuBar: boolean
  /** The first-run reveal was left (Connect, Not now, Continue, a navigation, or an error in it), so it never shows again (src/main/firstRun.ts). */
  revealed: boolean
  /** The version whose What's new was last shown or skipped (src/main/update.ts); null before 0.6.0 and on a first install. */
  seenVersion: string | null
  /** Shortcuts › Desktop app (src/main/domains/desktopShortcuts.ts): the Claude folder last picked, and per Claude folder the
   *  changes that wait for that Claude to close. */
  desktopShortcuts: { folder: string | null; pending: Record<string, DkPending> }
}

const DEFAULTS: Prefs = { theme: 'system', alerts: DEFAULT_ALERT_PREFS, menuBar: process.platform !== 'win32', revealed: false, seenVersion: null, desktopShortcuts: { folder: null, pending: {} } }
let cache: Prefs | null = null
/** prefs.json was there when first read: this copy ran before. */
let existed = false

const file = (): string => path.join(userDataDir(), 'prefs.json')

export async function loadPrefs(): Promise<Prefs> {
  if (cache) return cache
  try {
    const raw = JSON.parse(await fsp.readFile(file(), 'utf8')) as Partial<Prefs>
    cache = {
      ...DEFAULTS,
      ...(THEME_PREFS.includes(raw.theme as ThemePref) ? { theme: raw.theme as ThemePref } : {}),
      alerts: normalizeAlertPrefs(raw.alerts),
      ...(typeof raw.menuBar === 'boolean' ? { menuBar: raw.menuBar } : {}),
      ...(raw.revealed === true ? { revealed: true } : {}),
      ...(typeof raw.seenVersion === 'string' ? { seenVersion: raw.seenVersion } : {}),
      desktopShortcuts: normalizeDesktop(raw.desktopShortcuts)
    }
    existed = true
  } catch {
    cache = { ...DEFAULTS }
  }
  return cache
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)

/** Whatever prefs.json holds, as the shape the code expects: anything odd is dropped, never trusted. */
function normalizeDesktop(v: unknown): Prefs['desktopShortcuts'] {
  const out: Prefs['desktopShortcuts'] = { folder: null, pending: {} }
  if (!isObj(v)) return out
  if (typeof v.folder === 'string') out.folder = v.folder
  if (!isObj(v.pending)) return out
  for (const [folder, p] of Object.entries(v.pending)) {
    if (!isObj(p)) continue
    const shortcuts: DkPending['shortcuts'] = {}
    if (isObj(p.shortcuts)) for (const [id, x] of Object.entries(p.shortcuts)) if (typeof x === 'string' || x === null || x === false) shortcuts[id] = x
    const prefs: DkPending['prefs'] = {}
    if (isObj(p.prefs))
      for (const k of ['quickEntryShortcut', 'quickEntryDictationShortcut'] as const) {
        const x = p.prefs[k]
        if (typeof x === 'string' || x === false || (isObj(x) && typeof x.accelerator === 'string')) prefs[k] = x as DkPending['prefs'][typeof k]
      }
    if (Object.keys(shortcuts).length || Object.keys(prefs).length) out.pending[folder] = { shortcuts, prefs }
  }
  return out
}

/** prefs.json existed before this run touched it: Claudock ran here before (an update, not a first install). */
export async function ranBefore(): Promise<boolean> {
  await loadPrefs()
  return existed
}

export async function savePrefs(patch: Partial<Prefs>): Promise<Prefs> {
  const next = { ...(await loadPrefs()), ...patch }
  cache = next
  await fsp.mkdir(path.dirname(file()), { recursive: true })
  // a name of its own per save: two saves at once (theme and alerts) must not rename each other's file
  const tmp = `${file()}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  await fsp.writeFile(tmp, JSON.stringify(next, null, 2) + '\n')
  await fsp.rename(tmp, file())
  return next
}
