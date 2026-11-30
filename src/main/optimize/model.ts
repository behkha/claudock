import type { FindingId, OptimizeShape } from '@shared/api/optimize'
import { CHARS_PER_TOKEN } from '../../shared/api/context.ts'
import { priceIn, type BuiltModelCatalog } from '../../shared/modelCatalog.ts'
import { friendlyModel } from '../../shared/models.ts'
import { ratesFor, usdAt, type ModelPrice } from '../../shared/prices.ts'
import { localDate } from '../share/week.ts'
import type { FileScan } from './scan.ts'

/**
 * The sums behind Optimize, from the rows of src/main/optimize/scan.ts: what a window cost at the model catalogue's
 * prices and how much of it each finding is. Pure, and one file at a time, so the domain can give the event loop a turn
 * between files. A model without a price is in no sum; its name is kept. No Electron here.
 *
 * - long: what re-reading the context above a line cost, in main sessions.
 * - cold: a main session continued over an hour later whose context was written to the cache again: write minus read price.
 * - agents: the sub-agents that ran on the dearest models.
 * - out: every Bash result, read again with each later request until a compaction.
 * - rules, skills: what the session's start records hold (for skills, the ones unused for 30 days): written with the first
 *   request, read with each one after.
 */

export const LINES = [500_000, 400_000, 300_000, 200_000] as const
export type Line = (typeof LINES)[number]
/** The line is the highest one above which this much of the window's value lies. */
const LINE_SHARE = 5
const HOUR = 3_600_000
const COLD_WRITE = 50_000
/** Per million output tokens: Opus and dearer. */
const DEAR_OUTPUT = 20
/** A Bash result over this many tokens is named as a large one. */
export const BIG_RESULT = 2900

const est = (chars: number): number => chars / CHARS_PER_TOKEN
const lines = (): Record<Line, number> => ({ 500_000: 0, 400_000: 0, 300_000: 0, 200_000: 0 })
const add = <K>(m: Map<K, number>, k: K, n: number): void => void m.set(k, (m.get(k) ?? 0) + n)

export interface Costs {
  total: number
  long: Record<Line, number>
  cold: number
  agents: number
  out: number
  rules: number
  skills: number
}
const costs = (): Costs => ({ total: 0, long: lines(), cold: 0, agents: 0, out: 0, rules: 0, skills: 0 })

export interface SumOptions {
  from: number
  catalog: BuiltModelCatalog
  /** A listed skill nothing used in the last 30 days. */
  unused: (skill: string) => boolean
}

export interface Sums extends SumOptions {
  seen: Set<number>
  priced: Map<string, { price: ModelPrice; family: string } | null>
  all: Costs
  /** Local date -> what that day cost. */
  days: Map<string, Costs>
  unpriced: Set<string>
  requests: number
  sessions: { requests: number; start: number; peak: number; bash: number; compacted: boolean; rules: number; listing: number }[]
  cold: { tokens: number[]; places: number[] }
  /** One per sub-agent run: its type, the family it mostly ran on, its largest context. */
  runs: { type: string; family: string; dear: boolean; peak: number }[]
  agentUsd: number
  dear: Map<string, number>
  commands: Map<string, number>
  big: Map<string, number>
  /** The start records of the session started last. */
  newest: { at: number; files: [string, number][] | null; skills: [string, number][] | null }
}

export const emptySums = (o: SumOptions): Sums => ({
  ...o,
  seen: new Set(),
  priced: new Map(),
  all: costs(),
  days: new Map(),
  unpriced: new Set(),
  requests: 0,
  sessions: [],
  cold: { tokens: [], places: [] },
  runs: [],
  agentUsd: 0,
  dear: new Map(),
  commands: new Map(),
  big: new Map(),
  newest: { at: 0, files: null, skills: null }
})

function priceOf(s: Sums, model: string): { price: ModelPrice; family: string } | null {
  let p = s.priced.get(model)
  if (p === undefined) {
    const name = friendlyModel(model)
    const price = priceIn(s.catalog, name)
    s.priced.set(model, (p = price ? { price, family: name.split(' ')[0] } : null))
  }
  return p
}

/** Add one transcript to `s`, a session's own (`main`) or a sub-agent's. Each message counts once across files: pass the oldest file first. */
export function addFile(s: Sums, scan: FileScan, main: boolean): void {
  let rules = 0
  let listing = 0
  let stale = 0
  let files: [string, number][] | null = null
  let skills: [string, number][] | null = null
  let requests = 0
  let start = 0
  let began = 0
  let peak = 0
  let bash = 0
  let compacted = false
  let last: { t: number; ctx: number; model: string } | null = null
  const cold: number[] = []
  const families = new Map<string, number>()
  let dearUsd = 0
  let usdHere = 0
  // Bash output in context: tokens per command, and the read price it has met so far (settled when it leaves)
  let held = new Map<string, number>()
  let heldTokens = 0
  let met = 0
  const settle = (): void => {
    for (const [word, tokens] of held) add(s.commands, word, tokens * met)
  }
  for (const r of scan.rows) {
    if (r[0] === 'b') {
      const tokens = est(r[2])
      add(held, r[1], tokens)
      add(s.commands, r[1], -tokens * met)
      heldTokens += tokens
      // before the first request counted is another window's, or the history a resumed session repeats
      if (!requests) continue
      bash += tokens
      if (tokens > BIG_RESULT) add(s.big, r[1], 1)
    } else if (r[0] === 'c') {
      settle()
      held = new Map()
      heldTokens = 0
      if (requests) compacted = true
    } else if (r[0] === 'i') {
      rules = est(r[1])
      files = r[2]
    } else if (r[0] === 's') {
      skills = r[1]
      for (const [name, chars] of r[1]) {
        listing += est(chars)
        if (s.unused(name)) stale += est(chars)
      }
    } else {
      const [, t, key, model, input, write5m, write1h, read, output, flags, webSearches] = r
      if (t < s.from || s.seen.has(key)) continue
      s.seen.add(key)
      const p = priceOf(s, model)
      if (!p) {
        s.unpriced.add(friendlyModel(model))
        continue
      }
      const u = { input, output, write5m, write1h, read, fast: (flags & 1) > 0, usOnly: (flags & 2) > 0, webSearches }
      const { rates } = ratesFor(p.price, u)
      const usd = usdAt(rates, u, s.catalog.webSearchUsd)
      const ctx = input + write5m + write1h + read
      const date = localDate(t)
      let day = s.days.get(date)
      if (!day) s.days.set(date, (day = costs()))
      const both = (k: 'total' | 'cold' | 'agents' | 'out' | 'rules' | 'skills', n: number): void => {
        s.all[k] += n
        ;(day as Costs)[k] += n
      }
      const first = requests === 0
      requests++
      s.requests++
      both('total', usd)
      usdHere += usd
      const startRate = (first ? (write1h ? rates.write1h : rates.write5m) : rates.read) / 1e6
      both('rules', rules * startRate)
      both('skills', stale * startRate)
      both('out', (heldTokens * rates.read) / 1e6)
      met += rates.read / 1e6
      if (main) {
        for (const l of LINES) {
          if (ctx <= l) continue
          s.all.long[l] += ((ctx - l) * rates.read) / 1e6
          day.long[l] += ((ctx - l) * rates.read) / 1e6
        }
        const written = write5m + write1h
        // a model switched or a context cut short writes the cache again too: neither is a return to a cold session
        if (last && t - last.t > HOUR && written > COLD_WRITE && written > ctx / 2 && model === last.model && ctx >= 0.8 * last.ctx) {
          both('cold', (write1h * rates.write1h + write5m * rates.write5m - written * rates.read) / 1e6)
          s.cold.tokens.push(written)
          cold.push(requests)
        }
      } else {
        s.agentUsd += usd
        add(families, p.family, usd)
        if (p.price.output >= DEAR_OUTPUT) {
          both('agents', usd)
          add(s.dear, p.family, usd)
          dearUsd += usd
        }
      }
      if (first) {
        start = ctx
        began = t
      }
      peak = Math.max(peak, ctx)
      last = { t, ctx, model }
    }
  }
  settle()
  if (!requests || !last) return
  if (main) {
    s.sessions.push({ requests, start, peak, bash, compacted, rules, listing })
    for (const i of cold) s.cold.places.push(i / requests)
    if (began > s.newest.at) s.newest = { at: began, files: files ?? s.newest.files, skills: skills ?? s.newest.skills }
  } else {
    const family = [...families].sort((a, b) => b[1] - a[1])[0][0]
    s.runs.push({ type: scan.agent ?? '', family, dear: dearUsd > usdHere / 2, peak })
  }
}

/** Percent of the window's value a finding is. */
export function shareOf(c: Costs, id: FindingId, line: Line | null): number {
  const usd = id === 'long' ? (line ? c.long[line] : 0) : c[id]
  return c.total > 0 ? (100 * usd) / c.total : 0
}

/** The highest line with a large enough share above it, else none. */
export const lineOf = (c: Costs): Line | null => LINES.find((l) => shareOf(c, 'long', l) >= LINE_SHARE) ?? null

/** The value at `p` (0 to 1) of the way through the sorted numbers; 0 when there are none. */
export function quantile(values: readonly number[], p: number): number {
  const a = [...values].sort((x, y) => x - y)
  return a.length ? a[Math.floor((a.length - 1) * p)] : 0
}

/** How many sub-agents the drawing has room for. */
const MAX_AGENTS = 8

/** The session three quarters of the sessions stay under, for the drawing. */
export function shapeOf(s: Sums, line: Line | null): OptimizeShape {
  const requests = quantile(s.sessions.map((x) => x.requests), 0.75)
  const start = quantile(s.sessions.map((x) => x.start), 0.75)
  const end = Math.max(start, quantile(s.sessions.map((x) => x.peak), 0.75))
  const rules = Math.min(start, quantile(s.sessions.map((x) => x.rules), 0.5))
  const skills = Math.min(start - rules, quantile(s.sessions.map((x) => x.listing), 0.5))
  const grown = s.sessions.filter((x) => x.peak > x.start)
  const bash = grown.reduce((n, x) => n + x.bash, 0) / Math.max(1, grown.reduce((n, x) => n + x.peak - x.start, 0))
  const n = Math.min(MAX_AGENTS, s.runs.length && Math.max(1, Math.round(s.runs.length / Math.max(1, s.sessions.length))))
  const dear = s.runs.length ? Math.round((n * s.runs.filter((r) => r.dear).length) / s.runs.length) : 0
  // sizes as they are spread, dearest model first in the list; the cheap ones stay solid in the drawing
  const agents = Array.from({ length: n }, (_, i) => ({ tokens: quantile(s.runs.map((r) => r.peak), (i + 0.5) / n), dear: i < dear }))
  return {
    requests,
    start,
    end,
    rules,
    skills,
    unused: Math.min(skills, unusedSkills(s).tokens),
    bash: Math.min(0.9, bash),
    cold: s.cold.places.length ? quantile(s.cold.places, 0.5) : null,
    line,
    agents
  }
}

/** The newest listing's skills nothing used in 30 days. */
export function unusedSkills(s: Sums): { names: string[]; of: number; tokens: number } {
  const all = s.newest.skills ?? []
  const unused = all.filter(([name]) => s.unused(name))
  return { names: unused.map(([n]) => n), of: all.length, tokens: est(unused.reduce((n, [, c]) => n + c, 0)) }
}
