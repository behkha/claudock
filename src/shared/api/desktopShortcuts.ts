/**
 * Shortcuts › Desktop app: the Claude desktop app's own keyboard shortcuts. They live in each Claude data folder's
 * `claude_desktop_config.json` under `preferences.epitaxyPrefs.customShortcuts` (`{ id: "ctrl+alt+shift+cmd+key" | null }`:
 * no entry = the default keys, null = off, one key per action), beside the two Mac-wide keys
 * `preferences.quickEntryShortcut` and `preferences.quickEntryDictationShortcut`.
 * Claude reads that file once and writes the whole of it back from memory, so a change is written only while that
 * folder's Claude is closed; until then Claudock keeps it as pending (main: domains/desktopShortcuts.ts).
 *
 * The key rules below are ported from the installed app (its main process drops a key that breaks them, silently), so
 * Claudock never writes one. No imports: scripts/make-desktop-shortcuts.mjs runs this file through Node's type stripping.
 */

/* ------------------------------------------------------------------ catalogue (bundled, read from the installed app) */

export interface DkAction {
  /** The id Claude stores (`toggle_terminal_pane`, not the editor's `toggleTerminal`). */
  id: string
  name: string
  group: string
  /** Default keys on macOS and elsewhere, in the stored spelling. May hold ranges (`cmd+1…9`), chords, `alt+click`. */
  mac: string[]
  other: string[]
  /** Claude's own editor lets this key change. */
  editable: boolean
}

export interface DkCatalogue {
  format: number
  builtAt: string
  /** The Claude.app version it was read from. */
  appVersion: string
  groups: string[]
  actions: DkAction[]
  /** Keys macOS and Claude keep (the app refuses them as custom keys), mac spelling. */
  reserved: string[]
}

/* ------------------------------------------------------------------ the two Mac-wide keys */

export const MAC_WIDE = ['quickEntryShortcut', 'quickEntryDictationShortcut'] as const
export type MacWidePref = (typeof MAC_WIDE)[number]
/** `{ accelerator }` holds an Electron accelerator (`Control+Alt+Shift+Command+K`). */
export type MacWideValue = string | { accelerator: string }
export const MAC_WIDE_NAMED: Record<MacWidePref, string[]> = {
  quickEntryShortcut: ['double-tap-option', 'off'],
  quickEntryDictationShortcut: ['capslock', 'double-tap-capslock', 'off']
}
export const MAC_WIDE_DEFAULT: Record<MacWidePref, string> = { quickEntryShortcut: 'double-tap-option', quickEntryDictationShortcut: 'off' }
export const MAC_WIDE_NAME: Record<MacWidePref, string> = { quickEntryShortcut: 'Quick Entry', quickEntryDictationShortcut: 'Voice' }
export const MAC_WIDE_GROUP = 'Anywhere on the Mac'

/* ------------------------------------------------------------------ IPC */

/** A pending value: a key, null (off), or false (no entry: back to default). */
export type DkPendingValue = string | null | false
export interface DkPending {
  shortcuts: Record<string, DkPendingValue>
  prefs: Partial<Record<MacWidePref, MacWideValue | false>>
}

export interface DkFolder {
  path: string
  /** "Default" for the top-level folder, else the subfolder's name. */
  name: string
}

export type DesktopState =
  /** No Claude data folder holds a claude_desktop_config.json (or this is not macOS): the switch is hidden. */
  | { kind: 'none' }
  | {
      kind: 'ok'
      folders: DkFolder[]
      folder: string
      catalogue: DkCatalogue
      /** That folder's Claude runs now (or Claudock cannot tell). */
      running: boolean
      /** `customShortcutsLatched` is false: Claude ignores custom keys, so the board is read only. */
      latchOff: boolean
      /** The file's own values. */
      custom: Record<string, string | null>
      prefs: Partial<Record<MacWidePref, MacWideValue>>
      pending: DkPending
      /** The last write of the pending changes failed (the file changed shape meanwhile): why. */
      flushError: string | null
    }
  | { kind: 'broken'; folders: DkFolder[]; folder: string; path: string; error: string; running: boolean }

export type DesktopEdit =
  /** Give `key` to `id`. With `replace`, actions on that key let go of it (another default of theirs, else off). */
  | { op: 'assign'; id: string; key: string; replace?: boolean }
  | { op: 'off'; id: string }
  | { op: 'reset'; id: string }
  | { op: 'resetAll' }
  | { op: 'pref'; pref: MacWidePref; value: MacWideValue | false }
  /**
   * Set values outright (what Undo sends). With `snapshotId` and `written` (the hash of the file as that change wrote
   * it), and the file still exactly so while Claude is closed, the file comes back byte for byte from the snapshot.
   */
  | { op: 'set'; shortcuts: Record<string, DkPendingValue>; prefs: Partial<Record<MacWidePref, MacWideValue | false>>; snapshotId?: string; written?: string }

export interface DesktopResult {
  state: DesktopState
  /** Undo goes through the same path: written at once while Claude is closed, else pending. Null: nothing changed. */
  undo: Extract<DesktopEdit, { op: 'set' }> | null
  /** The change was written now (Claude was closed), not kept as pending. */
  written: boolean
}

export interface DesktopShortcutsApi {
  /** `folder` null: the last one picked. */
  load(folder: string | null): Promise<DesktopState>
  edit(folder: string, edit: DesktopEdit): Promise<DesktopResult>
  /** Drop the folder's pending changes. */
  discard(folder: string): Promise<DesktopState>
  /** Quit that folder's Claude, write the pending changes, open it again. */
  restart(folder: string): Promise<DesktopState>
  /** Show the folder's claude_desktop_config.json in Finder. */
  reveal(folder: string): Promise<void>
}

export interface DesktopShortcutsEvents {
  /** Pending changes were written (or failed to be) after a Claude closed. */
  'desktopShortcuts:changed': { folder: string }
}

export const DESKTOP_CONFIG_FILE = 'claude_desktop_config.json'

/* ------------------------------------------------------------------ key rules (the app's main process, ported) */

const ORDER = ['ctrl', 'alt', 'shift', 'cmd']
/** Base keys Claude gives a key code (everything else, Enter, Tab, Space, Esc, Backspace, Home, End…, is dropped). */
const PUNCT = new Set(['-', '=', '[', ']', '\\', ';', "'", ',', '.', '/', '`'])
const NAMED = new Set(['up', 'down', 'left', 'right', 'pageup', 'pagedown'])
const baseOk = (k: string): boolean => /^[a-z0-9]$/.test(k) || /^f([1-9]|1\d)$/.test(k) || PUNCT.has(k) || NAMED.has(k)
/** cmd+w and its family close: only the two close actions may take them. */
const CLOSE_KEYS = new Set(['cmd+w', 'shift+cmd+w', 'ctrl+w', 'ctrl+shift+w'])
const CLOSE_IDS = new Set(['close', 'close_window'])
/** The one action Claude never lets go off. */
export const NEVER_OFF = 'toggle_terminal_pane'

/** `cmd+shift+k` -> `shift+cmd+k`: the stored spelling, modifiers in Claude's order. Null when it is not one stroke. */
export function dkNormalize(key: string): string | null {
  const s = key.trim().toLowerCase()
  if (!s || /\s/.test(s)) return null
  const parts = s.endsWith('++') ? [...s.slice(0, -2).split('+'), '+'] : s.split('+')
  const k = parts.pop() ?? ''
  const alias: Record<string, string> = { control: 'ctrl', option: 'alt', opt: 'alt', command: 'cmd', meta: 'cmd' }
  const mods = parts.map((p) => alias[p] ?? p)
  if (mods.some((m) => !ORDER.includes(m)) || new Set(mods).size !== mods.length) return null
  return [...ORDER.filter((m) => mods.includes(m)), k === 'escape' ? 'esc' : k].join('+')
}

/** A key macOS or Claude keeps (`cmd+q`, `cmd+1`), with what it does; null when it is free to take. */
export function dkKept(cat: DkCatalogue, key: string, id?: string): string | null {
  if (/^(ctrl|cmd)\+\d$/.test(key)) return KEPT[key] ?? 'Kept by Claude'
  if (cat.reserved.includes(key) && !(id && CLOSE_IDS.has(id) && CLOSE_KEYS.has(key))) return KEPT[key] ?? 'Kept by macOS'
  return null
}

/**
 * Why Claude would drop `key` (stored spelling) as the custom key of `id`, or null when it keeps it. Ported from the
 * app's own check: the key needs cmd or ctrl, never ctrl+alt; F-keys take no ctrl, alt or cmd and never F1, F5, F6,
 * F10, F11; ctrl or cmd plus a digit, keys macOS keeps, and "." without alt are refused; cmd+w and its family belong
 * to the close actions.
 */
export function dkProblem(cat: DkCatalogue, id: string, key: string): string | null {
  const parts = key.split('+')
  const k = parts.pop() ?? ''
  const has = (m: string): boolean => parts.includes(m)
  if (!baseOk(k) || parts.some((m) => !ORDER.includes(m)) || key !== dkNormalize(key)) return 'Claude cannot use this key.'
  const kept = dkKept(cat, key, id)
  if (kept) return `${kept}. Claude does not let this key change.`
  if (CLOSE_KEYS.has(key) && !CLOSE_IDS.has(id)) return 'Only Close and Close window can take this key.'
  if (k === '.' && !has('alt')) return 'Claude only takes "." with opt.'
  if (/^f\d+$/.test(k)) {
    if (has('ctrl') || has('alt') || has('cmd')) return 'Claude takes F-keys only alone or with shift.'
    if (/^f(1|5|6|10|11)$/.test(k)) return `Claude keeps ${k.toUpperCase()}.`
    return null
  }
  if (!has('ctrl') && !has('cmd')) return 'Claude only takes keys with cmd or ctrl.'
  if (has('ctrl') && has('alt')) return 'Claude does not take ctrl with opt.'
  return null
}

const KEPT: Record<string, string> = {
  'cmd+q': 'Quit',
  'cmd+h': 'Hide',
  'cmd+m': 'Minimize',
  'cmd+c': 'Copy',
  'cmd+v': 'Paste',
  'cmd+x': 'Cut',
  'cmd+z': 'Undo',
  'shift+cmd+z': 'Redo',
  'cmd+a': 'Select all',
  'cmd+`': 'Next window',
  'cmd+r': 'Reload',
  'cmd+-': 'Zoom out',
  'cmd+=': 'Zoom in',
  'ctrl+cmd+f': 'Full screen',
  'shift+cmd+/': 'Help',
  'cmd+w': 'Close',
  'shift+cmd+w': 'Close window',
  ...Object.fromEntries(Array.from({ length: 9 }, (_, i) => [`cmd+${i + 1}`, `Session ${i + 1}`]))
}

/* ------------------------------------------------------------------ Mac-wide keys (Electron accelerators) */

const ACC_MODS: Record<string, string> = { ctrl: 'Control', alt: 'Alt', shift: 'Shift', cmd: 'Command' }
const ACC_KEYS: Record<string, string> = { up: 'Up', down: 'Down', left: 'Left', right: 'Right', pageup: 'PageUp', pagedown: 'PageDown', space: 'Space', enter: 'Return', escape: 'Escape', tab: 'Tab', backspace: 'Backspace', delete: 'Delete', home: 'Home', end: 'End' }
/** Keys the app keeps for macOS (screenshots, Spotlight, app switching, the usual menu keys). */
const ACC_SYSTEM = new Set(
  'Shift+Command+3.Shift+Command+4.Shift+Command+5.Shift+Command+6.Control+Shift+Command+3.Control+Shift+Command+4.Command+Space.Alt+Command+Space.Control+Space.Control+Command+Space.Command+Tab.Shift+Command+Tab.Control+Tab.Control+Shift+Tab.Alt+Command+Escape.Alt+Escape.Command+Q.Command+W.Command+H.Command+M.Command+N.Command+O.Command+T.Command+S.Command+C.Command+V.Command+X.Command+A.Command+Z.Control+W.Control+N.Control+O.Control+T.Control+S.Control+C.Control+V.Control+Up.Control+Down.Control+Left.Control+Right.Shift+Command+Q.Alt+Shift+Command+Q.Alt+Shift+Command+V.Control+Command+Q.Control+Command+F.Control+Command+D.Alt+Command+D.Alt+Command+H.Alt+Command+M.Alt+Command+W.Alt+Command+I.Alt+Command+8.Shift+Command+Z.Shift+Command+T.Shift+Command+N'.split('.')
)

/** A board key (`ctrl+shift+k`) as an Electron accelerator (`Control+Shift+K`), or null. */
export function toAccelerator(key: string): string | null {
  const parts = key.split('+')
  const k = parts.pop() ?? ''
  if (parts.some((m) => !ACC_MODS[m])) return null
  const base = /^[a-z0-9]$/.test(k) || /^f\d+$/.test(k) ? k.toUpperCase() : ACC_KEYS[k]
  if (!base) return null
  return [...ORDER.filter((m) => parts.includes(m)).map((m) => ACC_MODS[m]), base].join('+')
}

/** `Control+Shift+K` -> `ctrl+shift+k`, for the keycaps. */
export function fromAccelerator(acc: string): string {
  const back: Record<string, string> = { control: 'ctrl', ctrl: 'ctrl', alt: 'alt', option: 'alt', shift: 'shift', command: 'cmd', cmd: 'cmd', cmdorctrl: 'cmd', commandorcontrol: 'cmd' }
  const named = Object.fromEntries(Object.entries(ACC_KEYS).map(([a, b]) => [b.toLowerCase(), a]))
  return acc
    .split('+')
    .map((p) => back[p.toLowerCase()] ?? named[p.toLowerCase()] ?? p.toLowerCase())
    .join('+')
}

/** Why the app would refuse `acc` as a Mac-wide key, or null. Ported from its Quick Entry key check. */
export function macWideProblem(acc: string): string | null {
  const parts = acc.split('+')
  const key = parts.pop() ?? ''
  const mods = parts
  if (!key || acc.length > 64 || /^(Capslock|Insert|AltGr)$/.test(key) || /^([^A-Z0-9]|Plus)$/.test(key)) return 'Claude cannot use this key here.'
  if (mods.length === 0 || (mods.every((m) => m === 'Shift') && !/^F\d+$/.test(key))) return 'A key here needs ctrl, opt or cmd.'
  if ((mods.includes('Control') && mods.includes('Alt')) || (key === 'F5' && mods.includes('Command'))) return 'macOS VoiceOver keeps this key.'
  if (ACC_SYSTEM.has(acc) || /^Control\+F[1-8]$/.test(acc) || (key === 'F5' && mods.length < 2)) return 'macOS keeps this key.'
  return null
}

/* ------------------------------------------------------------------ the model: defaults, the file, pending */

export interface DkModel {
  cat: DkCatalogue
  byId: Record<string, DkAction>
  mac: boolean
}

export function dkModel(cat: DkCatalogue, mac = true): DkModel {
  return { cat, byId: Object.fromEntries(cat.actions.map((a) => [a.id, a])), mac }
}

/** One default stroke in the board's spelling: modifiers in order, `esc` -> `escape`, `plus` -> `=`. */
function boardStroke(s: string): string {
  const parts = s.split('+')
  const k = parts.pop() ?? ''
  const key = k === 'esc' ? 'escape' : k === 'plus' ? '=' : k === 'del' ? 'delete' : k
  return [...ORDER.filter((m) => parts.includes(m)), ...parts.filter((m) => !ORDER.includes(m)), key].join('+')
}

/** Default keys as shown on the board; ranges (`cmd+1…9`), chords and clicks keep their shape. */
export function dkDefaults(m: DkModel, id: string): string[] {
  const a = m.byId[id]
  if (!a) return []
  return (m.mac ? a.mac : a.other).map((k) => k.split(' ').map(boardStroke).join(' '))
}

/** A default Claude's own editor cannot change (ranges, a click, Enter's send setting) or one it marks as fixed. */
export function dkFixed(m: DkModel, id: string): boolean {
  const a = m.byId[id]
  if (!a) return true
  return !a.editable || id === 'send' || dkDefaults(m, id).some((k) => k.includes('…') || k.includes('click'))
}

/** The file's values with the pending ones on top. */
export function overlay(custom: Record<string, string | null>, pending: DkPending): Record<string, string | null> {
  const out = { ...custom }
  for (const [id, v] of Object.entries(pending.shortcuts)) {
    if (v === false) delete out[id]
    else out[id] = v
  }
  return out
}

/** Keys the action has now: its custom key (when Claude keeps it), none when off, else its defaults. */
export function dkKeys(m: DkModel, eff: Record<string, string | null>, id: string): string[] {
  if (!(id in eff)) return dkDefaults(m, id)
  const v = eff[id]
  if (v === null) return id === NEVER_OFF ? dkDefaults(m, id) : []
  return dkProblem(m.cat, id, v) === null ? [v] : dkDefaults(m, id)
}

/** Key -> action, for the board. A key two actions share goes to the one listed first. */
export function dkBoard(m: DkModel, eff: Record<string, string | null>): Record<string, string> {
  const out: Record<string, string> = {}
  for (const a of m.cat.actions) for (const k of dkKeys(m, eff, a.id)) if (!(k in out)) out[k] = a.id
  return out
}

export const dkChanged = (m: DkModel, eff: Record<string, string | null>, id: string): boolean => dkKeys(m, eff, id).join('|') !== dkDefaults(m, id).join('|')

/** Other actions that run `key` now. */
export function dkClashes(m: DkModel, eff: Record<string, string | null>, id: string, key: string): string[] {
  return m.cat.actions.filter((a) => a.id !== id && dkKeys(m, eff, a.id).includes(key)).map((a) => a.id)
}

/**
 * The values `e` sets, against the current values `eff` (file + pending). Throws with the reason when Claude would
 * drop the key or the action cannot change.
 */
export function dkApply(m: DkModel, eff: Record<string, string | null>, prefs: Partial<Record<MacWidePref, MacWideValue>>, e: DesktopEdit): DkPending {
  const out: DkPending = { shortcuts: {}, prefs: {} }
  const known = (id: string): DkAction => {
    const a = m.byId[id]
    if (!a || dkFixed(m, id)) throw new Error('Claude does not let this shortcut change.')
    return a
  }
  switch (e.op) {
    case 'assign': {
      known(e.id)
      const key = dkNormalize(e.key)
      if (!key) throw new Error('Claude takes one key per action, with no chords.')
      const why = dkProblem(m.cat, e.id, key)
      if (why) throw new Error(why)
      if (e.replace)
        for (const other of dkClashes(m, eff, e.id, key)) {
          if (dkFixed(m, other)) throw new Error(`${m.byId[other]?.name ?? other} keeps this key.`)
          const spare = dkDefaults(m, other).find((k) => k !== key && dkProblem(m.cat, other, k) === null && dkClashes(m, eff, other, k).length === 0)
          out.shortcuts[other] = spare ?? (other === NEVER_OFF ? false : null)
        }
      out.shortcuts[e.id] = dkDefaults(m, e.id).length === 1 && dkDefaults(m, e.id)[0] === key ? false : key
      return out
    }
    case 'off':
      known(e.id)
      if (e.id === NEVER_OFF) throw new Error('Claude does not let this shortcut go off.')
      out.shortcuts[e.id] = null
      return out
    case 'reset': {
      if (!m.byId[e.id]) throw new Error('Claude does not let this shortcut change.')
      out.shortcuts[e.id] = false
      // the defaults come back whole: another action holding one of them as its custom key goes back to its own
      for (const k of dkDefaults(m, e.id)) for (const [other, v] of Object.entries(eff)) if (other !== e.id && v === k && m.byId[other] && !dkFixed(m, other)) out.shortcuts[other] = false
      return out
    }
    case 'resetAll':
      // every action Claudock knows (Enter's send setting and unknown entries stay, as in Claude's own Reset all)
      for (const id of Object.keys(eff)) if (m.byId[id] && id !== 'send') out.shortcuts[id] = false
      for (const p of MAC_WIDE) if (p in prefs) out.prefs[p] = false
      return out
    case 'pref': {
      if (!MAC_WIDE.includes(e.pref)) throw new Error('Unknown setting')
      if (e.value !== false) {
        if (typeof e.value === 'string' && !MAC_WIDE_NAMED[e.pref].includes(e.value)) throw new Error('Unknown setting')
        if (typeof e.value === 'object') {
          const why = macWideProblem(e.value.accelerator)
          if (why) throw new Error(why)
        }
      }
      out.prefs[e.pref] = e.value
      return out
    }
    case 'set':
      for (const [id, v] of Object.entries(e.shortcuts)) {
        if (typeof v === 'string' && dkProblem(m.cat, id, v)) continue
        out.shortcuts[id] = v
      }
      for (const p of MAC_WIDE) if (p in e.prefs) out.prefs[p] = e.prefs[p] as MacWideValue | false
      return out
  }
}

/** The `set` edit that puts back what `changes` overwrote (`eff`/`prefs`: the values before). */
export function dkInverse(changes: DkPending, eff: Record<string, string | null>, prefs: Partial<Record<MacWidePref, MacWideValue>>): Extract<DesktopEdit, { op: 'set' }> {
  const shortcuts: Record<string, DkPendingValue> = {}
  for (const id of Object.keys(changes.shortcuts)) shortcuts[id] = id in eff ? eff[id] : false
  const p: Partial<Record<MacWidePref, MacWideValue | false>> = {}
  for (const k of MAC_WIDE) if (k in changes.prefs) p[k] = prefs[k] ?? false
  return { op: 'set', shortcuts, prefs: p }
}

/** Mac-wide value as shown: named values, or the accelerator's keys. */
export function macWideNow(prefs: Partial<Record<MacWidePref, MacWideValue>>, pending: DkPending, p: MacWidePref): MacWideValue {
  const v = p in pending.prefs ? pending.prefs[p] : prefs[p]
  return v === false || v === undefined ? MAC_WIDE_DEFAULT[p] : v
}

export const sameValue = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b)
