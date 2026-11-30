/**
 * Optimize domain contract: what the last 14 days of the open profile's sessions spent tokens on that a setting, a rule
 * or an agent file can change, and the prompt for Claude Code built from it (fixed rules, no API call). Claudock
 * changes nothing here: the prompt asks before each change, in Claude Code.
 */

export type FindingId = 'long' | 'cold' | 'agents' | 'out' | 'rules' | 'skills'

/** The window measured, the sessions it needs, and the share of its value (percent) from which a finding shows. */
export const OPTIMIZE_DAYS = 14
export const MIN_SESSIONS = 10
export const MIN_SHARE = 1

export interface OptimizeFinding {
  id: FindingId
  name: string
  /** Percent of the window's value at API prices; for a finding copied earlier and measured since, what it was then. */
  share: number
  /** Percent since the prompt was copied, 3 days later and on; null until then and for a finding not copied. */
  after: number | null
  /** Copied, and under MIN_SHARE since: no longer part of the prompt. */
  fixed: boolean
  /** Its switch, kept per profile. */
  on: boolean
  /** Its paragraph, without the number in front; '' once fixed. */
  text: string
  /** With `after`: percent a day, the last days before the copy and the days since. */
  days: { before: number[]; after: number[] } | null
}

/** What the drawing shows, in tokens of context: the session three quarters of the sessions stay under. */
export interface OptimizeShape {
  requests: number
  start: number
  end: number
  /** CLAUDE.md and rules, the skill listing, and the listing's part that went unused. */
  rules: number
  skills: number
  unused: number
  /** Part of what a session adds after its start that is Bash output, 0 to 1. */
  bash: number
  /** Where a session was typically left for over an hour, 0 to 1; null when none was. */
  cold: number | null
  /** Context from which a long session counts; null without that finding. */
  line: number | null
  agents: { tokens: number; dear: boolean }[]
}

export type OptimizeState =
  | { kind: 'few'; sessions: number; unpriced: string[] }
  | { kind: 'none'; unpriced: string[] }
  | { kind: 'ready'; findings: OptimizeFinding[]; shape: OptimizeShape; intro: string; outro: string; unpriced: string[] }

export interface OptimizeApi {
  /** Reads what is new in the transcripts first: the first time on a large folder, `optimize:progress` says how far. */
  get(): Promise<OptimizeState>
  setOn(id: FindingId, on: boolean): Promise<void>
  /** Copies the prompt with these findings, as last shown, and remembers them and their shares to compare with later. */
  copy(ids: FindingId[]): Promise<void>
}

export interface OptimizeEvents {
  /** Bytes of the open profile's transcripts read so far. */
  'optimize:progress': { done: number; total: number }
}

export const FINDING_IDS: readonly FindingId[] = ['long', 'cold', 'agents', 'out', 'rules', 'skills']

/** The prompt: the findings' paragraphs numbered in order, between what comes before and after them. */
export const assemblePrompt = (intro: string, paragraphs: readonly string[], outro: string): string =>
  [intro, ...paragraphs.map((t, i) => `${i + 1}. ${t}`), outro].join('\n\n')

/** "6.8%". */
export const formatShare = (percent: number): string => `${percent.toFixed(1)}%`
