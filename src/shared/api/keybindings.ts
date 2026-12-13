/**
 * Shortcuts domain contract (`<config dir>/keybindings.json`, read only by Claude Code in a terminal) and the pure
 * helpers both processes use: key spelling, the effective map of one context, and the edits. No imports, so
 * scripts/make-keybindings.mjs can run this file directly through Node's type stripping (erasable syntax only).
 *
 * The file holds only changes: `{ $schema, $docs, bindings: [{ context, bindings: { "<keys>": "<action>" | null } }] }`.
 * Edits touch only the entries whose key spells the same keys in the same context; everything else in the file
 * (unknown contexts, actions, extra fields, other spellings) stays as it is.
 */

/* ------------------------------------------------------------------ catalogue (bundled, built from the docs) */

export interface KbAction {
  /** `chat:submit`. One action can live in several contexts (one entry each). */
  id: string
  context: string
  /** Default keys, normalized (`ctrl+x ctrl+k`). */
  keys: string[]
  /** First sentence of the docs' description. */
  desc: string
}

export interface KbCatalogue {
  format: number
  builtAt: string
  sources: string[]
  /** Contexts that have actions, in screen order (the first six are the chips). */
  contexts: string[]
  actions: KbAction[]
  /** Keys Claude Code never lets change, with the reason shown. */
  reserved: Array<{ key: string; reason: string }>
  /** The prompt's text-editing keys (no action to rebind; a binding on the key takes it over). */
  textEditing: Array<{ key: string; label: string }>
}

/* ------------------------------------------------------------------ IPC */

/** Normalized overrides: context -> normalized key -> action, or null for "unbound". Later entries in the file win. */
export type KbOverrides = Record<string, Record<string, string | null>>

export type ShortcutsState =
  | { kind: 'ok'; exists: boolean; path: string; catalogue: KbCatalogue; overrides: KbOverrides }
  | { kind: 'broken'; path: string; error: string }

export type ShortcutsEdit =
  /** Give `key` to `action` (and take `replace`, the key being changed, away from it). */
  | { op: 'assign'; context: string; action: string; key: string; replace?: string | null }
  /** Turn `key` off in `context`. */
  | { op: 'remove'; context: string; key: string }
  /** Put `action` back to its default keys (for an unknown action: remove its entries). */
  | { op: 'reset'; context: string; action: string }
  /** Every known action and slash command back to default; unknown entries stay. */
  | { op: 'resetAll' }

export interface ShortcutsResult {
  state: ShortcutsState
  /**
   * What Undo needs: the snapshot holding the file as it was (null: there was no file before) and the hash of the file
   * as written, so an Undo after a later change is refused instead of dropping that change. Null when nothing changed.
   */
  undo: ShortcutsUndo | null
}

export interface ShortcutsUndo {
  snapshotId: string | null
  written: string
}

export interface ShortcutsApi {
  load(): Promise<ShortcutsState>
  edit(edit: ShortcutsEdit): Promise<ShortcutsResult>
  /** Put the file back as it was before an edit (byte for byte from the snapshot; no snapshot: remove the file). */
  undo(undo: ShortcutsUndo): Promise<ShortcutsState>
}

export interface ShortcutsEvents {}

export const KEYBINDINGS_FILE = 'keybindings.json'
export const KB_SCHEMA = 'https://www.schemastore.org/claude-code-keybindings.json'
export const KB_DOCS = 'https://code.claude.com/docs/en/keybindings'

/* ------------------------------------------------------------------ key spelling */

const MOD_ALIAS: Record<string, string> = {
  ctrl: 'ctrl',
  control: 'ctrl',
  alt: 'alt',
  opt: 'alt',
  option: 'alt',
  meta: 'alt',
  shift: 'shift',
  cmd: 'cmd',
  command: 'cmd',
  super: 'cmd',
  win: 'cmd'
}
const MOD_ORDER = ['ctrl', 'alt', 'shift', 'cmd']
const KEY_ALIAS: Record<string, string> = { esc: 'escape', return: 'enter' }

/** One keystroke (`Ctrl+K`, `meta+p`, `option+shift+Tab`) in the written form: lower case, `ctrl+alt+shift+cmd+key`. */
export function normalizeStroke(stroke: string): string {
  const s = stroke.trim().toLowerCase()
  // a trailing "+" is the plus key itself ("ctrl++")
  const parts = s.endsWith('++') ? [...s.slice(0, -2).split('+'), '+'] : s.split('+')
  const key = parts.pop() ?? ''
  const mods = new Set(parts.map((p) => MOD_ALIAS[p] ?? p))
  const known = MOD_ORDER.filter((m) => mods.has(m))
  const other = [...mods].filter((m) => !MOD_ORDER.includes(m))
  return [...known, ...other, KEY_ALIAS[key] ?? key].join('+')
}

/** A key or chord (`ctrl+k ctrl+s`) in the written form. Strokes are separated by whitespace. */
export function normalizeKey(key: string): string {
  return key
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(normalizeStroke)
    .join(' ')
}

const NAMED_KEYS = new Set(['escape', 'enter', 'tab', 'space', 'up', 'down', 'left', 'right', 'pageup', 'pagedown', 'home', 'end', 'backspace', 'delete', 'wheelup', 'wheeldown'])

/** Why Claude Code would ignore `key` (a normalized key or chord) as spelled, or null. Catches typed slips such as `ctl+k`. */
export function keyProblem(key: string): string | null {
  for (const stroke of key.split(' ')) {
    const parts = stroke.endsWith('++') ? [...stroke.slice(0, -2).split('+'), '+'] : stroke.split('+')
    const k = parts.pop() ?? ''
    const bad = parts.find((p) => !MOD_ORDER.includes(p))
    if (bad !== undefined) return `"${bad}" is not a modifier. Use ctrl, alt, shift or cmd.`
    if (k.length !== 1 && !NAMED_KEYS.has(k) && !/^f\d{1,2}$/.test(k)) return `"${k}" is not a key Claude Code knows.`
  }
  return null
}

/** `command:<name>`: run the slash command /name. */
export const isCommandAction = (a: string): boolean => /^command:[^\s]+$/.test(a)

/* ------------------------------------------------------------------ the catalogue as maps */

export interface KbModel {
  cat: KbCatalogue
  /** context -> key -> default action */
  def: Record<string, Record<string, string>>
  /** context -> actions in docs order */
  actions: Record<string, string[]>
  desc: Record<string, string>
  /** every known action id */
  known: Set<string>
  reserved: Record<string, string>
  textEditing: Record<string, string>
}

export function kbModel(cat: KbCatalogue): KbModel {
  const def: KbModel['def'] = {}
  const actions: KbModel['actions'] = {}
  const desc: KbModel['desc'] = {}
  for (const a of cat.actions) {
    const d = (def[a.context] ??= {})
    for (const k of a.keys) d[k] = a.id
    ;(actions[a.context] ??= []).push(a.id)
    if (!desc[a.id]) desc[a.id] = a.desc
  }
  return {
    cat,
    def,
    actions,
    desc,
    known: new Set(cat.actions.map((a) => a.id)),
    reserved: Object.fromEntries(cat.reserved.map((r) => [r.key, r.reason])),
    textEditing: Object.fromEntries(cat.textEditing.map((t) => [t.key, t.label]))
  }
}

/** Claude Code acts on this action: a catalogue action or a slash command. Anything else is skipped by it. */
export const isKnownAction = (m: KbModel, a: string): boolean => m.known.has(a) || isCommandAction(a)

/** The effective map of one context: defaults, then the user's entries. An unknown action leaves the default in effect. */
export function effective(m: KbModel, u: KbOverrides, c: string): Record<string, string> {
  const out: Record<string, string> = { ...(m.def[c] ?? {}) }
  for (const [k, v] of Object.entries(u[c] ?? {})) {
    if (v === null) delete out[k]
    else if (isKnownAction(m, v)) out[k] = v
  }
  return out
}

/** Actions listed in a context: its catalogue actions, then the user's other actions there (slash commands, unknown ones). */
export function actionsOf(m: KbModel, u: KbOverrides, c: string): string[] {
  const l = [...(m.actions[c] ?? [])]
  for (const v of Object.values(u[c] ?? {})) if (v && !l.includes(v)) l.push(v)
  return l
}

/** Keys the action has in the context. An unknown action shows the keys the file gives it. */
export function keysOf(m: KbModel, u: KbOverrides, c: string, a: string): string[] {
  if (!isKnownAction(m, a)) return Object.entries(u[c] ?? {}).filter((e) => e[1] === a).map((e) => e[0])
  return Object.entries(effective(m, u, c)).filter((e) => e[1] === a).map((e) => e[0])
}

export const defaultKeysOf = (m: KbModel, c: string, a: string): string[] => Object.entries(m.def[c] ?? {}).filter((e) => e[1] === a).map((e) => e[0])

export function isChanged(m: KbModel, u: KbOverrides, c: string, a: string): boolean {
  return [...keysOf(m, u, c, a)].sort().join('|') !== [...defaultKeysOf(m, c, a)].sort().join('|')
}

export function changedCount(m: KbModel, u: KbOverrides): number {
  return m.cat.contexts.reduce((n, c) => n + actionsOf(m, u, c).filter((a) => isKnownAction(m, a) && isChanged(m, u, c, a)).length, 0)
}

/** A reserved key in any stroke of `key`, with its reason. */
export function reservedIn(m: KbModel, key: string): string | null {
  for (const s of key.split(' ')) if (m.reserved[s]) return m.reserved[s]
  return null
}

/**
 * What `key` would clash with in context `c`: the same key on another action, or a chord whose prefix is `key` (or the
 * reverse), each with the action it runs. `self` is the action being given the key; `ignore` a key it gives up.
 */
export function conflictsOf(m: KbModel, u: KbOverrides, c: string, key: string, self: string, ignore?: string | null): Array<{ key: string; action: string }> {
  const out: Array<{ key: string; action: string }> = []
  for (const [k, a] of Object.entries(effective(m, u, c))) {
    if (k === ignore || a === self && k === key) continue
    if (k === key || k.startsWith(key + ' ') || key.startsWith(k + ' ')) out.push({ key: k, action: a })
  }
  return out
}

/* ------------------------------------------------------------------ edits, on the normalized view (the mockup's logic) */

/** A write of one (context, key): an action, null (unbound), or undefined (no entry: the default is back). */
export type KbSet = (c: string, key: string, value: string | null | undefined) => void

export function applyEdit(m: KbModel, u: KbOverrides, e: ShortcutsEdit, set: KbSet): void {
  const remove = (c: string, k: string): void => set(c, k, m.def[c]?.[k] !== undefined ? null : undefined)
  const assign = (c: string, a: string, k: string): void => set(c, k, m.def[c]?.[k] === a ? undefined : a)
  // the action's own entries go, and so does whatever the file holds on its default keys or on a chord sharing a
  // prefix with one of them: the defaults come back whole, whoever took them
  const reset = (c: string, a: string): void => {
    const defaults = defaultKeysOf(m, c, a)
    for (const [k, v] of Object.entries(u[c] ?? {})) {
      const own = v === a
      const onDefault = defaults.includes(k)
      const clash = v !== null && isKnownAction(m, v) && defaults.some((d) => k.startsWith(d + ' ') || d.startsWith(k + ' '))
      if (own || onDefault || clash) set(c, k, undefined)
    }
  }
  switch (e.op) {
    case 'assign': {
      const key = normalizeKey(e.key)
      const replace = e.replace ? normalizeKey(e.replace) : null
      // the key now belongs to this action alone: whatever ran on it, or on a chord sharing its prefix, lets go
      for (const x of conflictsOf(m, u, e.context, key, e.action, replace)) remove(e.context, x.key)
      if (replace && replace !== key) remove(e.context, replace)
      assign(e.context, e.action, key)
      return
    }
    case 'remove':
      remove(e.context, normalizeKey(e.key))
      return
    case 'reset':
      reset(e.context, e.action)
      return
    case 'resetAll':
      for (const [c, map] of Object.entries(u)) {
        if (!m.cat.contexts.includes(c)) continue
        for (const [k, v] of Object.entries(map)) if (v === null || isKnownAction(m, v)) set(c, k, undefined)
      }
  }
}

/* ------------------------------------------------------------------ the file */

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v)

/** The file's shape problem, or null when Claudock can read and edit it. */
export function shapeError(doc: unknown): string | null {
  if (!isObj(doc)) return 'The file is not a JSON object.'
  if (doc.bindings === undefined) return null
  if (!Array.isArray(doc.bindings)) return '"bindings" is not a list.'
  for (const [i, b] of doc.bindings.entries()) {
    if (!isObj(b)) return `Entry ${i + 1} of "bindings" is not an object.`
    if (typeof b.context !== 'string') return `Entry ${i + 1} of "bindings" has no context.`
    if (!isObj(b.bindings)) return `Entry ${i + 1} of "bindings" has no bindings object.`
  }
  return null
}

/** The normalized overrides of a parsed file (call `shapeError` first). Values that are neither a string nor null are skipped. */
export function overridesOf(doc: unknown): KbOverrides {
  const u: KbOverrides = {}
  if (!isObj(doc) || !Array.isArray(doc.bindings)) return u
  for (const b of doc.bindings as Obj[]) {
    const c = b.context as string
    for (const [k, v] of Object.entries(b.bindings as Obj)) {
      if (v !== null && typeof v !== 'string') continue
      ;(u[c] ??= {})[normalizeKey(k)] = v
    }
  }
  return u
}

/**
 * Apply `e` to the parsed file `doc` in place, touching only the entries it changes: an entry whose key spells the edited
 * keys (any case or alias) is replaced by one written in the normal form; a context block left empty is dropped when it
 * holds nothing else. A file with no `bindings` gets `$schema` and `$docs` first. Returns whether anything changed.
 */
export function editDoc(m: KbModel, doc: Obj, e: ShortcutsEdit): boolean {
  if (!Array.isArray(doc.bindings)) {
    if (doc.$schema === undefined) doc.$schema = KB_SCHEMA
    if (doc.$docs === undefined) doc.$docs = KB_DOCS
    doc.bindings = []
  }
  const blocks = doc.bindings as Obj[]
  let changed = false
  const set: KbSet = (c, key, value) => {
    const k = normalizeKey(key)
    let same = false
    for (const b of blocks) {
      if (b.context !== c) continue
      const map = b.bindings as Obj
      for (const raw of Object.keys(map)) {
        if (normalizeKey(raw) !== k) continue
        if (value !== undefined && raw === k && map[raw] === value) {
          same = true
          continue
        }
        delete map[raw]
        changed = true
      }
    }
    if (value === undefined || same) return
    let target = [...blocks].reverse().find((b) => b.context === c)
    if (!target) {
      target = { context: c, bindings: {} }
      blocks.push(target)
    }
    ;(target.bindings as Obj)[k] = value
    changed = true
  }
  applyEdit(m, overridesOf(doc), e, set)
  // drop blocks this edit emptied (a block that only ever held `context` and `bindings`)
  for (let i = blocks.length - 1; i >= 0; i--) {
    const b = blocks[i]
    if (Object.keys(b.bindings as Obj).length === 0 && Object.keys(b).every((x) => x === 'context' || x === 'bindings')) {
      blocks.splice(i, 1)
      changed = true
    }
  }
  return changed
}

/* ------------------------------------------------------------------ labels */

const LABELS: Record<string, string> = {
  'abovePrompt:toggle': 'Toggle the band above the prompt',
  'abovePrompt:focus': 'Focus the band above the prompt'
}

/** `chat:externalEditor` -> "External editor"; `command:compact` -> "Run /compact". */
export function actionLabel(a: string): string {
  if (LABELS[a]) return LABELS[a]
  if (isCommandAction(a)) return 'Run /' + a.slice(8)
  const i = a.indexOf(':')
  if (i < 0 || i === a.length - 1) return a
  const w = a
    .slice(i + 1)
    .replace(/([A-Z])/g, ' $1')
    .toLowerCase()
    .trim()
  return w[0].toUpperCase() + w.slice(1)
}

/** How a key shows on a keycap. */
export const KEY_NAMES: Record<string, string> = {
  alt: 'opt',
  escape: 'esc',
  up: '↑',
  down: '↓',
  left: '←',
  right: '→',
  pageup: 'pg up',
  pagedown: 'pg dn',
  backspace: '⌫',
  wheelup: 'wheel ↑',
  wheeldown: 'wheel ↓',
  capslock: 'caps'
}
