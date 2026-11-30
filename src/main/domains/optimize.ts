import { clipboard, type IpcMain } from 'electron'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { FINDING_IDS, MIN_SESSIONS, MIN_SHARE, OPTIMIZE_DAYS, assemblePrompt, type FindingId, type OptimizeApi, type OptimizeFinding, type OptimizeState } from '@shared/api/optimize'
import { tildify } from '@shared/format'
import { folderKey, writeOwn } from '../connect/folder'
import { transcripts } from '../context/scan'
import { tryReadJson } from '../fsx'
import { defineDomain, emit } from '../ipcx'
import { getModelCatalog } from '../modelCatalog'
import { LINES, addFile, emptySums, lineOf, shapeOf, shareOf, type Line, type Sums, type SumOptions } from '../optimize/model'
import { OUTRO, introOf, paragraphsOf, type Paragraph } from '../optimize/prompt'
import { isAgentFile, readRows, resumeAt, sessionOf, unchanged, type FileScan, type Row } from '../optimize/scan'
import { localDate } from '../share/week'
import { configDir, globalStateFile, installKind, openConfigDir, userDataDir } from '../paths'
import { isObj, readSettings, toPosix } from './extendShared'
import { ruleRels } from './rules'

/**
 * The Optimize screen: what the last 14 days of the open profile's sessions spent on things a setting, a rule or an
 * agent file can change, and the prompt that asks Claude Code to change them (src/main/optimize/: rows, sums, text).
 * Read only: Claudock changes no config here. Its own data per profile, under `<userData>/optimize/` (`optimize.dev`
 * in a git clone): `<folder key>.json` (the switches, and what was last copied, to compare with later) and
 * `<folder key>.scan.jsonl`, the rows read so far, so a later run reads only what was appended.
 */

const DAY = 86_400_000
const WINDOW_MS = OPTIMIZE_DAYS * DAY
const UNUSED_MS = 30 * DAY
/** Days after a copy before the findings are compared. */
const AFTER_MS = 3 * DAY
/** The daily bars: so many days before the copy, so many since. */
const BARS_BEFORE = 5
const BARS_AFTER = 9
/** A measurement that just finished is reused this long (the window's focus and the screen opening ask together). */
const REUSE_MS = 5000
/** The rows on disk are a few MB: after the first run they are written again at most this often. */
const SAVE_MS = 5 * 60_000
const PROGRESS_MS = 150
/** Files summed, or lines of the saved rows read or written, before the event loop gets a turn. */
const SLICE = 20
const SHOT = process.env.CLAUDOCK_SHOT === '1'

const dataDir = (): string => path.join(userDataDir(), installKind() === 'dev' ? 'optimize.dev' : 'optimize')
const turn = (): Promise<void> => new Promise((r) => setImmediate(r))

/* ------------------------------------------------------------------ rows, per profile folder */

interface Folder {
  scans: Map<string, FileScan> | null
  savedAt: number
  running: Promise<Measured> | null
  last: { at: number; m: Measured } | null
  progress: { done: number; total: number } | null
}
const folders = new Map<string, Folder>()
const folderOf = (dir: string): Folder => {
  let f = folders.get(dir)
  if (!f) folders.set(dir, (f = { scans: null, savedAt: 0, running: null, last: null, progress: null }))
  return f
}

/** Bumped when a row changes shape: rows of another version are read again from the transcripts. */
const ROWS_VERSION = 2

async function loadScans(dir: string): Promise<Map<string, FileScan>> {
  const out = new Map<string, FileScan>()
  const text = await fsp.readFile(path.join(dataDir(), `${folderKey(dir)}.scan.jsonl`), 'utf8').catch(() => '')
  const lines = text.split('\n')
  if (lines[0] !== JSON.stringify({ v: ROWS_VERSION })) return out
  for (let i = 1; i < lines.length; i++) {
    if (i % SLICE === 0) await turn()
    if (!lines[i]) continue
    try {
      const s = JSON.parse(lines[i]) as { rel: string; size: number; mtimeMs: number; offset: number; agent: string | null; open: [string, string][]; rows: Row[] }
      out.set(path.join(dir, s.rel), { size: s.size, mtimeMs: s.mtimeMs, offset: s.offset, agent: s.agent, open: new Map(s.open), rows: s.rows })
    } catch {
      /* a line cut short: that transcript is read again */
    }
  }
  return out
}

async function saveScans(dir: string, scans: Map<string, FileScan>): Promise<void> {
  const lines = [JSON.stringify({ v: ROWS_VERSION })]
  for (const [abs, s] of scans) {
    lines.push(JSON.stringify({ rel: path.relative(dir, abs), ...s, open: [...s.open] }))
    if (lines.length % SLICE === 0) await turn()
  }
  await writeOwn(`${folderKey(dir)}.scan.jsonl`, lines.join('\n') + '\n', 0o600, dataDir())
}

/** The folder's transcripts of the window, oldest first, each with its rows. */
async function readFolder(dir: string, f: Folder, since: number): Promise<{ abs: string; scan: FileScan }[]> {
  // a folder Claude Code never wrote to has no projects; one that can't be read is said so
  await fsp.readdir(path.join(dir, 'projects')).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'ENOENT') throw new Error(`The projects folder could not be read (${e.code ?? 'unknown error'})`)
  })
  const scans = (f.scans ??= await loadScans(dir))
  const files = (await transcripts(dir, since, true)).reverse()
  const keep = new Set(files.map((x) => x.abs))
  for (const k of scans.keys()) if (!keep.has(k)) scans.delete(k)
  const todo = files.filter((x) => !unchanged(scans.get(x.abs), x))
  const total = todo.reduce((n, x) => n + x.size - resumeAt(scans.get(x.abs), x), 0)
  let done = 0
  let told = Date.now()
  const tell = (bytes: number): void => {
    done += bytes
    if (Date.now() - told < PROGRESS_MS) return
    told = Date.now()
    f.progress = { done: Math.min(done, total), total }
    if (dir === openConfigDir()) emit('optimize:progress', f.progress)
  }
  try {
    for (const x of todo) {
      const s = await readRows(x, scans.get(x.abs), tell).catch(() => null)
      if (s) scans.set(x.abs, s)
      else scans.delete(x.abs)
    }
  } finally {
    f.progress = null
  }
  if (todo.length && Date.now() - f.savedAt > SAVE_MS) {
    f.savedAt = Date.now()
    await saveScans(dir, scans).catch(() => undefined)
  }
  return files.flatMap((x) => {
    const scan = scans.get(x.abs)
    return scan ? [{ abs: x.abs, scan }] : []
  })
}

async function sum(files: { abs: string; scan: FileScan }[], o: SumOptions): Promise<Sums> {
  const s = emptySums(o)
  for (const [i, { abs, scan }] of files.entries()) {
    if (i % SLICE === 0) await turn()
    addFile(s, scan, !isAgentFile(abs))
  }
  return s
}

/* ------------------------------------------------------------------ the measurement */

interface Measured {
  now: number
  sums: Sums
  line: Line | null
  paragraphs: Paragraph[]
  intro: string
  /** The sessions started since the last copy, once they can be compared. */
  after: Sums | null
  /** The copy `after` is measured from. */
  copiedAt: number | null
}

const firstRequest = (s: FileScan): number => s.rows.find((r) => r[0] === 'r')?.[1] ?? Infinity

async function measureFolder(dir: string, f: Folder): Promise<Measured> {
  const now = Date.now()
  const files = await readFolder(dir, f, now - WINDOW_MS)
  const [{ data: settings }, usage, catalog, rules, agents, stored] = await Promise.all([
    readSettings(),
    tryReadJson<unknown>(globalStateFile()).then((r) => (r.ok && isObj(r.value) && isObj(r.value.skillUsage) ? r.value.skillUsage : null)),
    getModelCatalog(),
    ruleRels().catch(() => [] as string[]),
    fsp.readdir(path.join(dir, 'agents')).catch(() => [] as string[]),
    readStored(dir)
  ])
  const overrides = isObj(settings.skillOverrides) ? settings.skillOverrides : {}
  const unused = (skill: string): boolean => {
    // not known, or dealt with already
    if (!usage || (Object.hasOwn(overrides, skill) && overrides[skill] !== 'on')) return false
    const u = Object.hasOwn(usage, skill) ? usage[skill] : null
    const at = isObj(u) && typeof u.lastUsedAt === 'number' ? u.lastUsedAt : 0
    return now - at > UNUSED_MS
  }
  const options: SumOptions = { from: now - WINDOW_MS, catalog, unused }
  const sums = await sum(files, options)
  const at = stored.copied?.at
  let after: Sums | null = null
  if (at !== undefined && now - at >= AFTER_MS) {
    const starts = new Map<string, number>()
    for (const x of files) if (!isAgentFile(x.abs)) starts.set(sessionOf(x.abs), firstRequest(x.scan))
    const since = await sum(
      files.filter((x) => (starts.get(sessionOf(x.abs)) ?? firstRequest(x.scan)) >= at),
      { ...options, from: Math.max(options.from, at) }
    )
    if (since.sessions.length >= MIN_SESSIONS) after = since
  }
  const input = { now, config: toPosix(tildify(dir, os.homedir())), settings, hasAgents: agents.some((n) => n.endsWith('.md')), ruleFiles: ['CLAUDE.md', ...rules.map(toPosix)] }
  return { now, sums, line: lineOf(sums.all), paragraphs: sums.all.total > 0 ? paragraphsOf(sums, input) : [], intro: introOf(sums, input), after, copiedAt: at ?? null }
}

/** Screenshot mode's states: run before a measurement, which waits for it and fails with it. */
export const forShot: { before: (() => Promise<void>) | null } = { before: null }

/** One measurement at a time per folder; one that just finished is reused. */
function measure(dir: string): Promise<Measured> {
  const f = folderOf(dir)
  if (f.running) {
    if (f.progress && dir === openConfigDir()) emit('optimize:progress', f.progress)
    return f.running
  }
  if (f.last && Date.now() - f.last.at < REUSE_MS && !forShot.before) return Promise.resolve(f.last.m)
  f.running = (async () => {
    await forShot.before?.()
    const m = await measureFolder(dir, f)
    f.last = { at: Date.now(), m }
    return m
  })().finally(() => {
    f.running = null
  })
  return f.running
}

/** Asks for the next call to measure again: what a comparison needs has changed. */
const forget = (dir: string): void => void (folderOf(dir).last = null)

/* ------------------------------------------------------------------ switches and what was copied */

/** A local date and a finding's share on it. */
type Day = [string, number]

interface Copied {
  at: number
  line: Line | null
  findings: { id: FindingId; name: string; share: number; days: Day[] }[]
}
interface Stored {
  off: FindingId[]
  copied: Copied | null
}

const isFinding = (v: unknown): v is FindingId => FINDING_IDS.some((x) => x === v)
const daysOf = (v: unknown): Day[] => (Array.isArray(v) ? v.filter((x): x is Day => Array.isArray(x) && typeof x[0] === 'string' && typeof x[1] === 'number' && Number.isFinite(x[1])) : [])

function copiedOf(v: unknown): Copied | null {
  if (!isObj(v) || typeof v.at !== 'number' || !Array.isArray(v.findings)) return null
  const findings = v.findings.filter(isObj).flatMap((x) => (isFinding(x.id) && typeof x.name === 'string' && typeof x.share === 'number' ? [{ id: x.id, name: x.name, share: x.share, days: daysOf(x.days) }] : []))
  return { at: v.at, line: LINES.find((l) => l === v.line) ?? null, findings }
}

async function readStored(dir: string): Promise<Stored> {
  try {
    const raw: unknown = JSON.parse(await fsp.readFile(path.join(dataDir(), `${folderKey(dir)}.json`), 'utf8'))
    if (isObj(raw)) return { off: Array.isArray(raw.off) ? raw.off.filter(isFinding) : [], copied: copiedOf(raw.copied) }
  } catch {
    /* nothing kept yet */
  }
  return { off: [], copied: null }
}

/** Changes to one folder's file, one at a time, so two never save over each other. */
const chains = new Map<string, Promise<unknown>>()
function update(dir: string, fn: (s: Stored) => Stored): Promise<void> {
  const next = (chains.get(dir) ?? Promise.resolve()).then(async () => {
    const s = fn(await readStored(dir))
    await writeOwn(`${folderKey(dir)}.json`, JSON.stringify({ v: 1, ...s }, null, 2) + '\n', 0o644, dataDir())
  })
  chains.set(
    dir,
    next.catch(() => undefined)
  )
  return next
}

/** A finding's share on each of the days there are, oldest first. */
const daily = (s: Sums, id: FindingId, line: Line | null): Day[] => [...s.days].sort(([a], [b]) => a.localeCompare(b)).map(([date, c]) => [date, shareOf(c, id, line)])

/* ------------------------------------------------------------------ the screen */

function stateOf(m: Measured, stored: Stored): OptimizeState {
  const unpriced = [...m.sums.unpriced].sort()
  if (m.sums.sessions.length < MIN_SESSIONS) return { kind: 'few', sessions: m.sums.sessions.length, unpriced }
  const { copied } = stored
  const compare = (id: FindingId): Pick<OptimizeFinding, 'share' | 'after' | 'fixed' | 'days'> & { name: string } | null => {
    const was = copied?.findings.find((x) => x.id === id)
    // a copy made while this was measured has nothing to compare with yet
    if (!copied || !was || !m.after || m.copiedAt !== copied.at) return null
    const after = shareOf(m.after.all, id, copied.line)
    return { name: was.name, share: was.share, after, fixed: Number(after.toFixed(1)) < MIN_SHARE, days: { before: was.days.filter(([date]) => date < localDate(copied.at)).slice(-BARS_BEFORE).map(([, v]) => v), after: daily(m.after, id, copied.line).slice(-BARS_AFTER).map(([, v]) => v) } }
  }
  const findings: OptimizeFinding[] = []
  for (const p of m.paragraphs) {
    const c = compare(p.id)
    findings.push({ id: p.id, name: p.name, share: p.share, after: null, fixed: false, days: null, ...c, on: !c?.fixed && !stored.off.includes(p.id), text: c?.fixed ? '' : p.text })
  }
  // fixed, and too small by now to be a finding of the window either
  for (const was of copied?.findings ?? []) {
    const c = findings.some((x) => x.id === was.id) ? null : compare(was.id)
    if (c?.fixed) findings.push({ id: was.id, ...c, on: false, text: '' })
  }
  if (!findings.length) return { kind: 'none', unpriced }
  return { kind: 'ready', findings, shape: shapeOf(m.sums, m.line), intro: m.intro, outro: OUTRO, unpriced }
}

async function get(): Promise<OptimizeState> {
  const dir = configDir()
  const m = await measure(dir)
  return stateOf(m, await readStored(dir))
}

/** The prompt with these findings on, and what is kept of it. */
function promptOf(m: Measured, state: OptimizeState, ids: readonly FindingId[]): { text: string; copied: Copied } {
  const on = state.kind === 'ready' ? state.findings.filter((x) => !x.fixed && ids.includes(x.id)) : []
  if (state.kind !== 'ready' || !on.length) throw new Error('No finding is on')
  return {
    text: assemblePrompt(state.intro, on.map((x) => x.text), state.outro),
    copied: {
      at: Date.now(),
      line: m.line,
      findings: on.map((x) => ({ id: x.id, name: x.name, share: m.paragraphs.find((p) => p.id === x.id)?.share ?? x.share, days: daily(m.sums, x.id, m.line) }))
    }
  }
}

/** The prompt as Copy would copy it, for screenshot mode to save. */
export async function promptForShot(): Promise<string> {
  const dir = configDir()
  const m = await measure(dir)
  const state = stateOf(m, await readStored(dir))
  return promptOf(m, state, state.kind === 'ready' ? state.findings.filter((x) => x.on).map((x) => x.id) : []).text
}

const impl: OptimizeApi = {
  get,

  async setOn(id, on) {
    if (!isFinding(id) || typeof on !== 'boolean') throw new Error('Invalid switch')
    await update(configDir(), (s) => ({ ...s, off: on ? s.off.filter((x) => x !== id) : [...new Set([...s.off, id])] }))
  },

  async copy(ids) {
    if (!Array.isArray(ids)) throw new Error('Nothing to copy')
    const dir = configDir()
    // as last shown: a measurement that finished since is not what the person read
    const m = folderOf(dir).last?.m ?? (await measure(dir))
    const { text, copied } = promptOf(m, stateOf(m, await readStored(dir)), ids)
    // screenshots never touch the clipboard of the Mac they run on
    if (!SHOT) clipboard.writeText(text)
    await update(dir, (s) => ({ ...s, copied }))
    forget(dir)
  }
}

export function register(ipcMain: IpcMain): void {
  defineDomain(ipcMain, 'optimize', impl)
}
