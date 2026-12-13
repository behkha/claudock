import { shell, type IpcMain } from 'electron'
import { execFile, spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  DESKTOP_CONFIG_FILE,
  MAC_WIDE,
  NEVER_OFF,
  dkApply,
  dkInverse,
  dkModel,
  dkProblem,
  macWideProblem,
  overlay,
  sameValue,
  type DesktopEdit,
  type DesktopShortcutsApi,
  type DesktopState,
  type DkCatalogue,
  type DkFolder,
  type DkPending,
  type MacWidePref,
  type MacWideValue
} from '@shared/api/desktopShortcuts'
import { defineDomain, emit } from '../ipcx'
import { installKind, samePath } from '../paths'
import { coverRuleFile, restoreCovered } from '../permissions/ruleFile'
import { loadPrefs, savePrefs } from '../prefs'
import { listOutsideSnapshots, readSnapshotText, snapshotOutside } from '../safeWrite'
import { devAllowed, FIXTURE_MARK } from '../team/write'
import bundledJson from '../desktopShortcuts.bundled.json'

/**
 * Shortcuts › Desktop app: the Claude desktop app's keys in `<Claude data folder>/claude_desktop_config.json`.
 * Claude reads that file once at launch and writes the whole of it back from memory on any setting change, so a write
 * while that folder's Claude runs is lost. A change is therefore written at once only while that Claude is closed;
 * otherwise it waits in Claudock's prefs (per folder) and is written when Claude is seen closed: when the screen loads,
 * every 30 s while anything waits, and at Claudock's start. Restart Claude quits it, writes and opens it again.
 *
 * Every write re-reads the file, changes only `preferences.epitaxyPrefs.customShortcuts` and the two Quick Entry
 * preferences, and is refused when the file does not read back as the same text (so its indent and everything else
 * stay byte for byte). A snapshot goes to Backups first, with every secret covered (the file holds MCP servers' keys).
 * The file's values are never logged. A development build writes, quits and opens only fixture folders (FIXTURE_MARK).
 */

const catalogue = bundledJson as DkCatalogue
const model = dkModel(catalogue, process.platform === 'darwin')
const RECHECK_MS = 30_000
/** In a fixture folder: present while its pretend Claude runs (the shot scenario and `npm run dev` drive it). */
export const FAKE_RUNNING = '.claudock-running'

/* ------------------------------------------------------------------ folders */

/**
 * `~/Library/Application Support/Claude`, from HOME rather than Electron's appData so a screenshot run sees its own
 * pretend one; `npm run dev` points CLAUDOCK_CLAUDE_DATA_DIR at ./.fixture/claude-desktop.
 */
const dataRoot = (): string => process.env.CLAUDOCK_CLAUDE_DATA_DIR || path.join(os.homedir(), 'Library', 'Application Support', 'Claude')

async function hasConfig(dir: string): Promise<boolean> {
  const st = await fsp.lstat(path.join(dir, DESKTOP_CONFIG_FILE)).catch(() => null)
  return !!st && (st.isFile() || st.isSymbolicLink())
}

/** The top-level folder and each direct subfolder that holds a claude_desktop_config.json (one per Claude profile). */
async function listFolders(): Promise<DkFolder[]> {
  if (process.platform !== 'darwin') return []
  const root = dataRoot()
  const out: DkFolder[] = []
  const subs = await fsp.readdir(root, { withFileTypes: true }).catch(() => [])
  for (const d of subs.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!d.isDirectory() || d.name.startsWith('.')) continue
    const dir = path.join(root, d.name)
    if (await hasConfig(dir)) out.push({ path: dir, name: d.name })
  }
  if (await hasConfig(root)) out.push({ path: root, name: 'Default' })
  return out
}

/** A folder the renderer names must be one Claudock lists: never any path it is handed. */
async function knownFolder(folder: unknown): Promise<string> {
  if (typeof folder !== 'string') throw new Error('Unknown Claude folder')
  const f = (await listFolders()).find((x) => samePath(x.path, folder))
  if (!f) throw new Error('That Claude folder is not there anymore.')
  return f.path
}

/* ------------------------------------------------------------------ is that Claude running */

interface Runner {
  /** True when it runs, or when Claudock cannot tell. */
  running(folder: string): Promise<boolean>
  /** Quit it and wait for it to exit; returns how to open it again. */
  quit(folder: string): Promise<() => Promise<void>>
}

const isFixture = (folder: string): boolean => fs.existsSync(path.join(folder, FIXTURE_MARK))

/** A fixture folder's pretend Claude: running while FAKE_RUNNING is there. Never touches a process. */
const fakeRunner: Runner = {
  running: async (folder) => fs.existsSync(path.join(folder, FAKE_RUNNING)),
  async quit(folder) {
    await fsp.rm(path.join(folder, FAKE_RUNNING), { force: true })
    return async () => fsp.writeFile(path.join(folder, FAKE_RUNNING), '')
  }
}

interface ClaudeProc {
  pid: number
  exe: string
  dataDir: string | null
}

/** Claude's main processes (`…/Claude.app/Contents/MacOS/Claude`, not its helpers nor the claude CLI it runs) and their data folder. */
function claudeProcs(): Promise<ClaudeProc[] | null> {
  return new Promise((resolve) => {
    execFile('/bin/ps', ['-axww', '-o', 'pid=,command='], { maxBuffer: 16 * 1024 * 1024 }, (err, stdout) => {
      if (err) return resolve(null)
      const out: ClaudeProc[] = []
      for (const line of stdout.split('\n')) {
        // the app's own binary only: never a helper (`…/Frameworks/Claude Helper (Renderer).app/…/Claude Helper …`)
        const m = /^\s*(\d+)\s+(\S.*?\.app\/Contents\/MacOS\/Claude)(?:\s+(--.*))?$/.exec(line)
        if (!m || m[2].includes('/Contents/Frameworks/')) continue
        const flag = (m[3] ?? '').split(/\s(?=--)/).find((a) => a.startsWith('--user-data-dir='))
        out.push({ pid: Number(m[1]), exe: m[2], dataDir: flag ? flag.slice('--user-data-dir='.length).replace(/^"(.*)"$/, '$1') : null })
      }
      resolve(out)
    })
  })
}

const procsOf = (procs: ClaudeProc[], folder: string): ClaudeProc[] => procs.filter((p) => (p.dataDir === null ? samePath(folder, dataRoot()) : samePath(p.dataDir, folder)))

const realRunner: Runner = {
  async running(folder) {
    const procs = await claudeProcs()
    return procs === null || procsOf(procs, folder).length > 0
  },
  async quit(folder) {
    const procs = await claudeProcs()
    if (procs === null) throw new Error('Claudock cannot tell whether Claude is running, so it did not restart it.')
    const mine = procsOf(procs, folder)
    const exe = mine[0]?.exe
    for (const p of mine)
      try {
        process.kill(p.pid, 'SIGTERM')
      } catch (e) {
        // gone already
        if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e
      }
    for (let waited = 0; await this.running(folder); waited += 500) {
      if (waited > 30_000) throw new Error('Claude did not close. Your changes still wait for it.')
      await new Promise((r) => setTimeout(r, 500))
    }
    const app = exe ? exe.replace(/\/Contents\/MacOS\/Claude$/, '') : '/Applications/Claude.app'
    const top = samePath(folder, dataRoot())
    // -n always: without it, another profile's Claude that runs would only come forward
    return () =>
      new Promise<void>((resolve, reject) => {
        const c = spawn('/usr/bin/open', top ? ['-n', '-a', app] : ['-n', '-a', app, '--args', `--user-data-dir=${folder}`], { stdio: 'ignore' })
        c.on('error', reject)
        c.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('Claude was written to, but did not open again. Open it yourself.'))))
      })
  }
}

const runnerFor = (folder: string): Runner => (isFixture(folder) ? fakeRunner : realRunner)

/** A development build writes, quits and opens only a fixture folder (the same rule as Team mode's folders). */
const allowed = (folder: string): boolean =>
  devAllowed(folder, { readonly: process.env.CLAUDOCK_READONLY === '1', dev: installKind() === 'dev', allowReal: process.env.CLAUDOCK_ALLOW_REAL_WRITES === '1' })

/* ------------------------------------------------------------------ the file */

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => v !== null && typeof v === 'object' && !Array.isArray(v)

type Read =
  | { kind: 'broken'; error: string }
  | {
      kind: 'ok'
      text: string
      bom: boolean
      doc: Obj
      custom: Record<string, string | null>
      prefs: Partial<Record<MacWidePref, MacWideValue>>
      latchOff: boolean
      /** The indent JSON.stringify needs to give the text back as it is; null when no indent does. */
      indent: string | number | null
    }

const fileOf = (folder: string): string => path.join(folder, DESKTOP_CONFIG_FILE)

async function readConfig(folder: string): Promise<Read> {
  const abs = fileOf(folder)
  const st = await fsp.lstat(abs).catch(() => null)
  if (!st) return { kind: 'broken', error: `${DESKTOP_CONFIG_FILE} is not there anymore.` }
  if (!st.isFile()) return { kind: 'broken', error: `${DESKTOP_CONFIG_FILE} is not a plain file.` }
  const raw = await fsp.readFile(abs, 'utf8')
  const bom = raw.startsWith('\uFEFF')
  const text = bom ? raw.slice(1) : raw
  let doc: unknown
  try {
    doc = JSON.parse(text)
  } catch (e) {
    // the parser's message quotes the text around the fault, which can be a secret: say where only
    const at = /position (\d+)/.exec((e as Error).message)?.[1]
    return { kind: 'broken', error: `Not valid JSON${at ? ` (at character ${at})` : ''}.` }
  }
  if (!isObj(doc)) return { kind: 'broken', error: 'The file is not a JSON object.' }
  const p = doc.preferences
  if (p !== undefined && !isObj(p)) return { kind: 'broken', error: '"preferences" is not an object.' }
  const ep = p?.epitaxyPrefs
  if (ep !== undefined && !isObj(ep)) return { kind: 'broken', error: '"epitaxyPrefs" is not an object.' }
  const cs = ep?.customShortcuts
  if (cs !== undefined && !isObj(cs)) return { kind: 'broken', error: '"customShortcuts" is not an object.' }
  const custom: Record<string, string | null> = {}
  for (const [id, v] of Object.entries(cs ?? {})) if (typeof v === 'string' || v === null) custom[id] = v
  const prefs: Partial<Record<MacWidePref, MacWideValue>> = {}
  for (const k of MAC_WIDE) {
    const v = p?.[k]
    if (typeof v === 'string' || (isObj(v) && typeof v.accelerator === 'string')) prefs[k] = v as MacWideValue
  }
  return { kind: 'ok', text, bom, doc, custom, prefs, latchOff: p?.customShortcutsLatched === false, indent: indentOf(doc, text) }
}

/** The indent that makes JSON.stringify give back exactly `text` (one trailing newline allowed), else null. */
function indentOf(doc: Obj, text: string): string | number | null {
  const body = text.endsWith('\n') ? text.slice(0, -1) : text
  const lead = /\n([ \t]+)\S/.exec(body)?.[1]
  for (const i of lead ? [lead] : [0, 2]) if (JSON.stringify(doc, null, i) === body) return i
  return null
}

/** Write the new text: a covered snapshot of the old file first, a temp file renamed over it, its mode kept, never through a link. */
async function writeConfig(folder: string, text: string, reason: string): Promise<string | null> {
  if (!allowed(folder)) throw new Error('Writes to a real Claude folder are turned off in development.')
  const abs = fileOf(folder)
  const st = await fsp.lstat(abs)
  if (!st.isFile()) throw new Error(`${DESKTOP_CONFIG_FILE} is not a plain file, so Claudock will not replace it.`)
  JSON.parse(text.replace(/^\uFEFF/, ''))
  const snap = await snapshotOutside(folder, [DESKTOP_CONFIG_FILE], reason, coverRuleFile)
  const tmp = path.join(folder, `.${DESKTOP_CONFIG_FILE}.claudock-${crypto.randomBytes(4).toString('hex')}.tmp`)
  try {
    const fh = await fsp.open(tmp, 'wx', st.mode & 0o777)
    try {
      await fh.writeFile(text)
      await fh.sync()
    } finally {
      await fh.close()
    }
    await fsp.chmod(tmp, st.mode & 0o777)
    await fsp.rename(tmp, abs)
  } catch (e) {
    await fsp.rm(tmp, { force: true }).catch(() => undefined)
    throw e
  }
  return snap?.id ?? null
}

/* ------------------------------------------------------------------ pending (Claudock's prefs, per folder) */

const EMPTY: DkPending = { shortcuts: {}, prefs: {} }
const isEmpty = (p: DkPending): boolean => !Object.keys(p.shortcuts).length && !Object.keys(p.prefs).length

async function pendingOf(folder: string): Promise<DkPending> {
  const all = (await loadPrefs()).desktopShortcuts.pending
  const key = Object.keys(all).find((k) => samePath(k, folder))
  return key ? all[key] : EMPTY
}

async function setPending(folder: string, p: DkPending): Promise<void> {
  const cur = (await loadPrefs()).desktopShortcuts
  const pending = Object.fromEntries(Object.entries(cur.pending).filter(([k]) => !samePath(k, folder)))
  if (!isEmpty(p)) pending[folder] = p
  await savePrefs({ desktopShortcuts: { ...cur, pending } })
}

/** `p` without what the file already holds. */
function prune(p: DkPending, r: Extract<Read, { kind: 'ok' }>): DkPending {
  const shortcuts = Object.fromEntries(
    Object.entries(p.shortcuts).filter(([id, v]) => (v === false ? id in r.custom : !(id in r.custom) || r.custom[id] !== v))
  )
  const prefs = Object.fromEntries(Object.entries(p.prefs).filter(([k, v]) => (v === false ? k in r.prefs : !sameValue(r.prefs[k as MacWidePref], v))))
  return { shortcuts, prefs }
}

/** One change at a time per folder. */
const chains = new Map<string, Promise<unknown>>()
function oneAtATime<T>(folder: string, fn: () => Promise<T>): Promise<T> {
  const run = (chains.get(folder) ?? Promise.resolve()).then(fn, fn)
  const tail = run.catch(() => undefined)
  chains.set(folder, tail)
  void tail.then(() => chains.get(folder) === tail && chains.delete(folder))
  return run
}

/** Why the last write of a folder's pending changes failed. */
const flushErrors = new Map<string, string>()

/**
 * Write the folder's pending changes, only if its Claude is closed right now. Re-reads the file, applies each pending
 * value that Claude would keep, and writes when the text changed. Returns whether the pending changes are gone.
 */
async function flush(folder: string, reason: string): Promise<boolean> {
  return (await flushAt(folder, reason)).done
}

/** Hash of the file's bytes now ('' when unreadable). */
async function hashOf(folder: string): Promise<string> {
  const b = await fsp.readFile(fileOf(folder)).catch(() => null)
  return b ? crypto.createHash('sha256').update(b).digest('hex') : ''
}

/** `flush`, with the snapshot a write left (for a byte-for-byte Undo). */
async function flushAt(folder: string, reason: string): Promise<{ done: boolean; snapshotId: string | null }> {
  const pend = await pendingOf(folder)
  if (isEmpty(pend)) return { done: true, snapshotId: null }
  if (await runnerFor(folder).running(folder)) return { done: false, snapshotId: null }
  const r = await readConfig(folder)
  if (r.kind === 'broken') {
    flushErrors.set(folder, `${DESKTOP_CONFIG_FILE} could not be read, nothing was written. ${r.error}`)
    return { done: false, snapshotId: null }
  }
  if (r.indent === null) {
    flushErrors.set(folder, `Claudock cannot keep the layout of ${DESKTOP_CONFIG_FILE}, so nothing was written.`)
    return { done: false, snapshotId: null }
  }
  const doc = r.doc
  const prefsMade = !isObj(doc.preferences)
  const p = (doc.preferences = isObj(doc.preferences) ? doc.preferences : {})
  const epMade = !isObj(p.epitaxyPrefs)
  const ep = (p.epitaxyPrefs = isObj(p.epitaxyPrefs) ? p.epitaxyPrefs : {})
  const csMade = !isObj(ep.customShortcuts)
  const cs = (ep.customShortcuts = isObj(ep.customShortcuts) ? ep.customShortcuts : {}) as Obj
  let dropped = 0
  for (const [id, v] of Object.entries(pend.shortcuts)) {
    if (v === false) delete cs[id]
    else if (v === null ? id !== NEVER_OFF : dkProblem(model.cat, id, v) === null) cs[id] = v
    else dropped++
  }
  for (const k of MAC_WIDE) {
    if (!(k in pend.prefs)) continue
    const v = pend.prefs[k]
    if (v === false) delete p[k]
    else if (v !== undefined && (typeof v === 'string' || macWideProblem(v.accelerator) === null)) p[k] = v
    else dropped++
  }
  // what this write made and left empty goes again, so an undo gives the file back as it was
  if (csMade && !Object.keys(cs).length) delete ep.customShortcuts
  if (epMade && !Object.keys(ep).length) delete p.epitaxyPrefs
  if (prefsMade && !Object.keys(p).length) delete doc.preferences
  const text = JSON.stringify(doc, null, r.indent) + (r.text.endsWith('\n') ? '\n' : '')
  const snapshotId = text !== r.text ? await writeConfig(folder, (r.bom ? '\uFEFF' : '') + text, reason) : null
  // a waiting key this Claudock no longer takes (its catalogue changed) is said, never dropped in silence
  if (dropped) flushErrors.set(folder, `${dropped} waiting change${dropped === 1 ? '' : 's'} Claude would not keep ${dropped === 1 ? 'was' : 'were'} left out.`)
  else flushErrors.delete(folder)
  await setPending(folder, EMPTY)
  return { done: true, snapshotId }
}

/* ------------------------------------------------------------------ state */

async function stateOf(folder: string, folders: DkFolder[]): Promise<DesktopState> {
  const running = await runnerFor(folder).running(folder)
  const r = await readConfig(folder)
  if (r.kind === 'broken') return { kind: 'broken', folders, folder, path: fileOf(folder), error: r.error, running }
  return {
    kind: 'ok',
    folders,
    folder,
    catalogue,
    running,
    latchOff: r.latchOff,
    custom: r.custom,
    prefs: r.prefs,
    pending: prune(await pendingOf(folder), r),
    flushError: flushErrors.get(folder) ?? null
  }
}

function checkEdit(e: unknown): DesktopEdit {
  const x = e as Partial<Record<string, unknown>> | null
  const str = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length < 200
  const value = (v: unknown): v is MacWideValue | false => v === false || str(v) || (isObj(v) && str(v.accelerator) && Object.keys(v).length === 1)
  if (!isObj(x)) throw new Error('Unknown change')
  if (x.op === 'assign' && str(x.id) && str(x.key)) return { op: 'assign', id: x.id, key: x.key, replace: x.replace === true }
  if ((x.op === 'off' || x.op === 'reset') && str(x.id)) return { op: x.op, id: x.id }
  if (x.op === 'resetAll') return { op: 'resetAll' }
  if (x.op === 'pref' && (MAC_WIDE as readonly unknown[]).includes(x.pref) && value(x.value)) return { op: 'pref', pref: x.pref as MacWidePref, value: x.value }
  if (x.op === 'set' && isObj(x.shortcuts) && isObj(x.prefs)) {
    const shortcuts: Record<string, string | null | false> = {}
    for (const [id, v] of Object.entries(x.shortcuts)) if (str(v) || v === null || v === false) shortcuts[id] = v
    const prefs: Partial<Record<MacWidePref, MacWideValue | false>> = {}
    for (const k of MAC_WIDE) if (value(x.prefs[k])) prefs[k] = x.prefs[k] as MacWideValue | false
    return { op: 'set', shortcuts, prefs, ...(str(x.snapshotId) && str(x.written) ? { snapshotId: x.snapshotId, written: x.written } : {}) }
  }
  throw new Error('Unknown change')
}

const REASONS: Record<DesktopEdit['op'], string> = {
  assign: 'Change a Claude desktop shortcut',
  off: 'Turn a Claude desktop shortcut off',
  reset: 'Put a Claude desktop shortcut back to default',
  resetAll: 'Put all Claude desktop shortcuts back to default',
  pref: 'Change a Claude key that works anywhere on the Mac',
  set: 'Undo a Claude desktop shortcut change'
}

/** Write what waits for every folder whose Claude is closed now. */
async function checkAll(): Promise<void> {
  const all = (await loadPrefs()).desktopShortcuts.pending
  const listed = await listFolders()
  for (const folder of Object.keys(all)) {
    // only this Claudock's own Claude folders (a development run's fixture is not one of the installed app's)
    if (!listed.some((f) => samePath(f.path, folder))) continue
    const before = flushErrors.get(folder)
    const done = await oneAtATime(folder, () => flush(folder, 'Write Claude desktop shortcuts that waited for Claude to close')).catch((e: unknown) => {
      flushErrors.set(folder, (e as Error).message)
      return false
    })
    if (done || flushErrors.get(folder) !== before) emit('desktopShortcuts:changed', { folder })
  }
}

const impl: DesktopShortcutsApi = {
  async load(want) {
    const folders = await listFolders()
    if (!folders.length) return { kind: 'none' }
    const prefs = (await loadPrefs()).desktopShortcuts
    const pick = (typeof want === 'string' && folders.find((f) => samePath(f.path, want))) || folders.find((f) => prefs.folder && samePath(f.path, prefs.folder)) || folders[0]
    if (typeof want === 'string' && !samePath(prefs.folder ?? '', pick.path)) await savePrefs({ desktopShortcuts: { ...(await loadPrefs()).desktopShortcuts, folder: pick.path } })
    await oneAtATime(pick.path, () => flush(pick.path, 'Write Claude desktop shortcuts that waited for Claude to close')).catch((e: unknown) => flushErrors.set(pick.path, (e as Error).message))
    return stateOf(pick.path, folders)
  },

  async edit(input, raw) {
    const folder = await knownFolder(input)
    const e = checkEdit(raw)
    return oneAtATime(folder, async () => {
      const r = await readConfig(folder)
      if (r.kind === 'broken') throw new Error(`${DESKTOP_CONFIG_FILE} could not be read, nothing was changed. ${r.error}`)
      if (r.latchOff && e.op !== 'pref' && e.op !== 'set') throw new Error('Claude has custom keys off in this folder.')
      const pend = prune(await pendingOf(folder), r)
      // Undo of a change that was written, the file untouched since and Claude closed: the snapshot, byte for byte
      if (e.op === 'set' && e.snapshotId && e.written && isEmpty(pend) && (await hashOf(folder)) === e.written && !(await runnerFor(folder).running(folder))) {
        const snap = (await listOutsideSnapshots()).find((x) => x.id === e.snapshotId && samePath(x.outside ?? '', folder))
        if (snap) {
          const text = await readSnapshotText(snap.id, DESKTOP_CONFIG_FILE)
          await writeConfig(folder, restoreCovered(text, r.bom ? '\uFEFF' + r.text : r.text), REASONS.set)
          return { state: await stateOf(folder, await listFolders()), undo: null, written: true }
        }
      }
      const eff = overlay(r.custom, pend)
      const prefsNow: Partial<Record<MacWidePref, MacWideValue>> = { ...r.prefs }
      for (const [k, v] of Object.entries(pend.prefs)) {
        if (v === false) delete prefsNow[k as MacWidePref]
        else if (v) prefsNow[k as MacWidePref] = v
      }
      const changes = dkApply(model, eff, prefsNow, e)
      const undo = dkInverse(changes, eff, prefsNow)
      const next = prune({ shortcuts: { ...pend.shortcuts, ...changes.shortcuts }, prefs: { ...pend.prefs, ...changes.prefs } }, r)
      const folders = await listFolders()
      if (sameValue(next, pend)) return { state: await stateOf(folder, folders), undo: null, written: false }
      // a development build keeps nothing for a real folder: the installed Claudock shares its prefs and would write it
      if (!allowed(folder)) throw new Error('Writes to a real Claude folder are turned off in development.')
      await setPending(folder, next)
      let flushed: { done: boolean; snapshotId: string | null }
      try {
        flushed = await flushAt(folder, REASONS[e.op])
      } catch (err) {
        // the write failed: the change does not stay behind to be written later
        await setPending(folder, pend)
        throw err
      }
      const { done: written, snapshotId } = flushed
      // a write that failed leaves the change waiting, with the reason on the screen
      if (!written && flushErrors.has(folder) && !(await runnerFor(folder).running(folder))) throw new Error(flushErrors.get(folder))
      // only this change was waiting: its Undo can put the file back from the snapshot
      if (written && snapshotId && isEmpty(pend)) Object.assign(undo, { snapshotId, written: await hashOf(folder) })
      return { state: await stateOf(folder, folders), undo, written }
    })
  },

  async discard(input) {
    const folder = await knownFolder(input)
    return oneAtATime(folder, async () => {
      await setPending(folder, EMPTY)
      flushErrors.delete(folder)
      return stateOf(folder, await listFolders())
    })
  },

  async restart(input) {
    const folder = await knownFolder(input)
    if (!allowed(folder)) throw new Error('Restarting a real Claude is turned off in development.')
    return oneAtATime(folder, async () => {
      const reopen = await runnerFor(folder).quit(folder)
      let failed: unknown = null
      try {
        await flush(folder, 'Write Claude desktop shortcuts before Claude opens again')
      } catch (e) {
        failed = e
      }
      await reopen()
      if (failed) throw failed
      return stateOf(folder, await listFolders())
    })
  },

  async reveal(input) {
    shell.showItemInFolder(fileOf(await knownFolder(input)))
  }
}

/**
 * Backups › Restore of a desktop config snapshot: only while that Claude is closed (it would write over it), the
 * covered secrets taken back from the file as it is now. Returns null when `folder` is not a Claude folder.
 */
export async function restoreDesktopConfig(folder: string, text: string, reason: string): Promise<{ snapshotId: string | null } | null> {
  if (!(await listFolders()).some((f) => samePath(f.path, folder))) return null
  return oneAtATime(folder, async () => {
    if (await runnerFor(folder).running(folder)) throw new Error('Quit that Claude first: it would write over the restored file.')
    const current = await fsp.readFile(fileOf(folder), 'utf8').catch(() => null)
    return { snapshotId: await writeConfig(folder, restoreCovered(text, current), reason) }
  })
}

export function register(ipcMain: IpcMain): void {
  defineDomain(ipcMain, 'desktopShortcuts', impl)
  // at start, and every 30 s while anything waits: a Claude that closed gets its changes
  setTimeout(() => void checkAll().catch(() => undefined), 5_000)
  setInterval(() => void checkAll().catch(() => undefined), RECHECK_MS)
}
