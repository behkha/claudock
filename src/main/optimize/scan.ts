import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { FileInfo } from '../context/scan.ts'
import { msgOf } from '../share/week.ts'
import { isObj, iterLines, parseLine, type Json } from '../transcripts/parse.ts'

/**
 * Reading transcripts for Optimize, incrementally: what each file says, in order, as a row per model request, Bash
 * result, compaction and session-start record, so that any window, price list or comparison is summed from the rows
 * (model.ts) and an appended file is read on from where it was left. Lines are told apart as bytes and only the ones
 * that hold a row are parsed; iterLines gives the event loop back every 256 KB. Kept are sizes, times and names: of a
 * command only its first word, of an instructions file only its place under rules/. No Electron here.
 */

export type Row =
  /** A request: time, key (message.id + requestId, hashed), model, then input, 5 m and 1 h cache writes, cache reads, output, 1 fast + 2 US-only, web searches. */
  | ['r', number, number, string, number, number, number, number, number, number, number]
  /** A Bash result: the command's first word and the characters returned. */
  | ['b', string, number]
  /** The context was compacted. */
  | ['c']
  /** CLAUDE.md and rules as loaded at the start: characters in all, and of each file of the config folder. */
  | ['i', number, [string, number][]]
  /** The skill listing: characters per skill. */
  | ['s', [string, number][]]

export interface FileScan {
  size: number
  mtimeMs: number
  /** Bytes read so far, always at a line start. */
  offset: number
  /** Sub-agent files: the agent type, from the file's .meta.json. */
  agent: string | null
  rows: Row[]
  /** Bash calls with no result yet: call id -> the command's first word. */
  open: Map<string, string>
}

export const isAgentFile = (abs: string): boolean => path.basename(path.dirname(abs)) === 'subagents'
/** The session a transcript belongs to (a sub-agent's file: the session that started it). */
export const sessionOf = (abs: string): string => (isAgentFile(abs) ? path.basename(path.dirname(path.dirname(abs))) : path.basename(abs, '.jsonl'))

/** The first word of a command, past `cd … &&`, variables and nice; 'other' for anything that isn't a plain program name. */
export function commandWord(command: string): string {
  const c = command
    .slice(0, 2000)
    .replace(/^\s*(cd (?:[^;&\n$`]|\$(?!\())+(&&|;|\n)\s*)+/, '')
    // a value that runs a command is left in place, so its "=" makes the word 'other': what is inside is an argument
    .replace(/^\s*(\w+=("(?:[^"`\\$]|\$(?!\())*"|'[^']*'|(?:[^\s"'`\\$;&|()<>]|\$(?!\())*)\s+)+/, '')
    .replace(/^\s*nice -n \d+ /, '')
    .trim()
  // a script's path may name a project: only the system's own folders are looked through
  const word = (/^[^\s;|&()<>]+/.exec(c)?.[0] ?? '').replace(/^\/(usr\/(local\/)?|opt\/homebrew\/)?bin\//, '')
  return /^[A-Za-z][\w.+-]{0,23}$/.test(word) ? word : 'other'
}

const hash = (s: string): number => crypto.createHash('md5').update(s).digest().readUIntBE(0, 6)

function rowsOf(o: Json, s: FileScan, has: { i: boolean; s: boolean }): void {
  const m = msgOf(o)
  // one message is several lines with the same usage
  const key = m ? hash(m.key) : 0
  const prev = s.rows[s.rows.length - 1]
  if (m && !(prev?.[0] === 'r' && prev[2] === key)) s.rows.push(['r', m.t, key, m.model, m.input, m.write5m, m.write1h, m.read, m.output, (m.fast ? 1 : 0) + (m.usOnly ? 2 : 0), m.webSearches])
  const content = isObj(o.message) && Array.isArray(o.message.content) ? o.message.content : []
  if (o.type === 'assistant') {
    for (const b of content) {
      if (!isObj(b) || b.type !== 'tool_use' || b.name !== 'Bash' || typeof b.id !== 'string') continue
      s.open.set(b.id, commandWord(isObj(b.input) && typeof b.input.command === 'string' ? b.input.command : ''))
    }
  } else if (o.type === 'user') {
    for (const b of content) {
      if (!isObj(b) || b.type !== 'tool_result' || typeof b.tool_use_id !== 'string') continue
      const word = s.open.get(b.tool_use_id)
      if (word === undefined) continue
      s.open.delete(b.tool_use_id)
      const chars = typeof b.content === 'string' ? b.content.length : Array.isArray(b.content) ? b.content.reduce((n: number, x) => n + (isObj(x) && typeof x.text === 'string' ? x.text.length : 0), 0) : 0
      if (chars) s.rows.push(['b', word, chars])
    }
  } else if (o.subtype === 'compact_boundary') {
    s.rows.push(['c'])
  }
  const a = o.attachment
  if (!isObj(a)) return
  if (a.type === 'instructions' && !has.i && Array.isArray(a.files)) {
    let chars = 0
    const own: [string, number][] = []
    for (const f of a.files) {
      if (!isObj(f) || typeof f.path !== 'string' || typeof f.content !== 'string') continue
      chars += f.content.length
      // only the profile's own files are named (a project's path names the project): CLAUDE.md or rules/…
      const rel = f.type === 'User' ? /(?:^|\/)(rules\/.+\.md|CLAUDE\.md)$/.exec(f.path.replace(/\\/g, '/'))?.[1] : undefined
      if (rel) own.push([rel, f.content.length])
    }
    if (!chars) return
    has.i = true
    s.rows.push(['i', chars, own])
  } else if (a.type === 'skill_listing' && !has.s && typeof a.content === 'string' && a.content) {
    has.s = true
    const lines: [string, number][] = []
    // the record's own names, where it has them: a bullet in a description is none of them
    const names = Array.isArray(a.names) ? new Set<unknown>(a.names) : null
    for (const line of a.content.split('\n')) {
      // a name, or a built-in's "name (alias)": any other bullet is part of the description above it
      const name = /^- ([\w.:@/-]{1,120}?)(?: \([\w.:@/-]+\))?(?:: |$)/.exec(line.trimEnd())?.[1]
      if (name && (!names || names.has(name))) {
        lines.push([name, line.length + 1])
      } else if (lines.length) lines[lines.length - 1][1] += line.length + 1
    }
    s.rows.push(['s', lines])
  }
}

const REQUEST_LOG = Buffer.from('{"type":"api-request')
const ASSISTANT = Buffer.from('"type":"assistant"')
const USAGE = Buffer.from('"usage":{')
const RESULT = Buffer.from('"tool_use_id":"')
const LISTING = Buffer.from('"attachment":{"type":"skill_listing"')
const INSTRUCTIONS = Buffer.from('"attachment":{"type":"instructions"')
const COMPACT = Buffer.from('"compact_boundary"')

const empty = (agent: string | null): FileScan => ({ size: 0, mtimeMs: 0, offset: 0, agent, rows: [], open: new Map() })

/** Of the .meta.json beside a sub-agent's file, only the agent type (its description is prompt text). */
async function agentType(abs: string): Promise<string | null> {
  try {
    const meta: unknown = JSON.parse(await fsp.readFile(abs.replace(/\.jsonl$/, '.meta.json'), 'utf8'))
    return isObj(meta) && typeof meta.agentType === 'string' ? meta.agentType : null
  } catch {
    return null
  }
}

export const unchanged = (p: FileScan | undefined, f: FileInfo): boolean => !!p && p.size === f.size && p.mtimeMs === f.mtimeMs
/** Where reading `f` goes on from: the end of what was read when it only grew, else the start. */
export const resumeAt = (p: FileScan | undefined, f: FileInfo): number => (p && f.size > p.size && f.size >= p.offset ? p.offset : 0)

/** A transcript's rows, read on from `prev` when the file only grew; `onBytes` is told how many bytes each step read. */
export async function readRows(f: FileInfo, prev: FileScan | undefined, onBytes: (n: number) => void = () => undefined): Promise<FileScan> {
  if (prev && unchanged(prev, f)) return prev
  const from = resumeAt(prev, f)
  const s: FileScan = prev && from > 0 ? { ...prev, rows: [...prev.rows], open: new Map(prev.open) } : empty(isAgentFile(f.abs) ? await agentType(f.abs) : null)
  const has = { i: s.rows.some((r) => r[0] === 'i'), s: s.rows.some((r) => r[0] === 's') }
  const fh = await fsp.open(f.abs, 'r')
  try {
    for await (const { line, end, open } of iterLines(fh, from)) {
      // a line still being written is read again next time
      if (open) break
      onBytes(end - s.offset)
      s.offset = end
      if (!line || line.subarray(0, REQUEST_LOG.length).equals(REQUEST_LOG)) continue
      const wanted =
        (line.includes(USAGE) && line.includes(ASSISTANT)) ||
        hasOpenResult(line, s.open) ||
        (!has.s && line.includes(LISTING)) ||
        (!has.i && line.includes(INSTRUCTIONS)) ||
        line.includes(COMPACT)
      const o = wanted ? parseLine(line) : null
      if (o) rowsOf(o, s, has)
    }
  } finally {
    await fh.close()
  }
  s.size = f.size
  s.mtimeMs = f.mtimeMs
  return s
}

/** The line holds the result of a Bash call that has none yet. */
function hasOpenResult(line: Buffer, open: Map<string, string>): boolean {
  if (open.size === 0) return false
  for (let at = line.indexOf(RESULT); at >= 0; at = line.indexOf(RESULT, at + 1)) {
    const start = at + RESULT.length
    const end = line.indexOf(34, start)
    if (end > start && end - start < 200 && open.has(line.toString('latin1', start, end))) return true
  }
  return false
}
