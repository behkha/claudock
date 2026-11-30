import type { FindingId } from '@shared/api/optimize'
import { estimateTokens, formatEstimate } from '../../shared/api/context.ts'
import { MIN_SHARE, OPTIMIZE_DAYS, formatShare } from '../../shared/api/optimize.ts'
import { formatCount } from '../../shared/format.ts'
import { formatTokens } from '../../shared/limits.ts'
import { localDate } from '../share/week.ts'
import { isObj } from '../transcripts/parse.ts'
import { BIG_RESULT, lineOf, quantile, shareOf, unusedSkills, type Sums } from './model.ts'

/**
 * The text Optimize copies: fixed rules, from the sums and the settings as they are now. It carries counts, setting
 * keys and names (rule files, skills, agent types, commands' first words), never a prompt, a file's contents, an
 * argument, a project or a path outside the config folder. Pure.
 */

export interface PromptInput {
  now: number
  /** The config folder as it is shown ("~/.claude"). */
  config: string
  settings: Record<string, unknown>
  /** The folder has agent files. */
  hasAgents: boolean
  /** The rule files there are now (CLAUDE.md, rules/…). */
  ruleFiles: readonly string[]
}

export interface Paragraph {
  id: FindingId
  name: string
  share: number
  text: string
}

/** A name inside an instruction: one short line, nothing that ends the quotes around it. */
const clean = (s: string, cap = 80): string => {
  const one = s
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}`"]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return one.length > cap ? `${one.slice(0, cap - 1)}…` : one
}
const named = (s: string): string => `"${clean(s)}"`
const some = (names: readonly string[], cap: number): string => names.slice(0, cap).map(named).join(', ') + (names.length > cap ? ` and ${names.length - cap} more` : '')
const plural = (n: number, one: string, many = `${one}s`): string => `${formatCount(n)} ${n === 1 ? one : many}`
/** "Opus", "Opus and Fable". */
const list = (names: readonly string[]): string => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : (names[0] ?? ''))
const est = (tokens: number): string => formatEstimate(Math.round(tokens))
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

const envOf = (settings: Record<string, unknown>): Record<string, unknown> => (isObj(settings.env) ? settings.env : {})
/** What in settings.json turns auto-compact (and idle compaction with it) off. */
const autoCompactOff = (settings: Record<string, unknown>): string[] => [
  ...(settings.autoCompactEnabled === false ? ['"autoCompactEnabled": false'] : []),
  ...['DISABLE_AUTO_COMPACT', 'DISABLE_COMPACT'].filter((k) => ['1', 'true', 'yes', 'on'].includes(String(envOf(settings)[k] ?? '').toLowerCase())).map((k) => `"${k}" in "env"`)
]
/** What in settings.json can win over its autoCompactWindow. */
const windowElsewhere = (settings: Record<string, unknown>): string[] => [
  ...(isObj(settings.modelSettings) && Object.values(settings.modelSettings).some((m) => isObj(m) && m.autoCompactWindow !== undefined) ? ['"autoCompactWindow" under "modelSettings"'] : []),
  ...['CLAUDE_CODE_AUTO_COMPACT_WINDOW'].filter((k) => envOf(settings)[k] !== undefined).map((k) => `"${k}" in "env"`)
]
/** "plugin:skill"; a folder's own skills ("apps/web:deploy") are not a plugin's. */
const fromPlugin = (skill: string): boolean => skill.includes(':') && !skill.includes('/')

/** Claude Code's own default for bashOutputMaxChars, and what the prompt proposes. */
const BASH_DEFAULT = 30_000
const BASH_MAX = 10_000
const SKILL_NAMES = 40

/** The findings of the window, each with its paragraph: long and cold sessions first, then by share. */
export function paragraphsOf(s: Sums, input: PromptInput): Paragraph[] {
  const c = s.all
  const line = lineOf(c)
  const cfg = clean(input.config, 200)
  const settings = `${cfg}/settings.json`
  const out: Paragraph[] = []
  const add = (id: FindingId, name: string, body: string[], title = name): void => {
    const share = shareOf(c, id, line)
    // what is shown is rounded, so what counts is too: no "1.0%" beside one that fell short
    if (Number(share.toFixed(1)) >= MIN_SHARE) out.push({ id, name, share, text: [`${title} (${formatShare(share)})`, ...body].join('\n') })
  }

  if (line) {
    const peaks = s.sessions.map((x) => x.peak)
    const passed = s.sessions.filter((x) => x.peak > line)
    const compacted = passed.filter((x) => x.compacted).length
    const window = num(input.settings.autoCompactWindow)
    const fine = window !== null && window <= line
    const key = fine
      ? `"autoCompactWindow" is already ${window} in ${settings}: leave it (sessions from before it was set are in these numbers)`
      : `set "autoCompactWindow": ${line} in ${settings}${window === null ? '' : ` (it is ${window})`}`
    const off = autoCompactOff(input.settings)
    const also = windowElsewhere(input.settings)
    const step = [
      off.length ? `${list(off)} in ${settings} ${off.length === 1 ? 'turns' : 'turn'} auto-compact off. Propose removing ${off.length === 1 ? 'it' : 'them'}. Also ${key}.` : `${key}.`,
      also.length ? `${list(also)} in the same file can win over that key: check the docs for which one does, and propose the change there.` : ''
    ]
      .filter(Boolean)
      .join(' ')
    add('long', 'Long sessions', [
      `${passed.length} of ${plural(s.sessions.length, 'session')} passed ${formatTokens(line)} tokens of context (median peak ${formatTokens(quantile(peaks, 0.5))}, largest ${formatTokens(Math.max(...peaks))}); ${compacted === 0 ? 'none' : compacted} ${compacted === 1 ? 'was' : 'were'} compacted. The share is what re-sending everything above ${formatTokens(line)} cost.`,
      `Do: ${step} Then add a "# Compact instructions" section to ${cfg}/CLAUDE.md that tells the summary what my work needs kept: decisions, changed files, open steps. Base it on my existing rules and keep it under 6 lines.`
    ])
  }

  if (s.cold.tokens.length) {
    // idle compaction needs auto-compact
    const off = [...(input.settings.idleCompaction === false ? ['"idleCompaction": false'] : []), ...autoCompactOff(input.settings)]
    const n = s.cold.tokens.length
    const avg = s.cold.tokens.reduce((a, b) => a + b, 0) / n
    add('cold', 'Cold returns', [
      `${n === 1 ? 'Once' : `${formatCount(n)} times`} I continued a session more than an hour later. Its cache had expired, so ${formatTokens(Math.round(avg))} tokens${n === 1 ? ' were' : ` on average (${formatTokens(Math.max(...s.cold.tokens))} at most) were`} written again at full price.`,
      off.length
        ? `Do: ${list(off)} in ${settings} ${off.length === 1 ? 'turns' : 'turn'} idle compaction off. Remove ${off.length === 1 ? 'it' : 'them'}, so a large idle session is compacted while its cache is still warm. Tell me what I lose by it.`
        : `Do: change no setting. This one is a habit: /compact a session I will come back to, or /clear one that is finished, before a break. Idle compaction needs the 1-hour prompt cache: tell me if anything in ${settings} rules it out.`
    ])
  }

  const families = [...s.dear].sort((a, b) => b[1] - a[1]).map(([f]) => f)
  if (families.length) {
    const starts = new Map<string, number>()
    for (const r of s.runs) {
      const what = `${r.type ? named(r.type) : 'no type'} on ${r.family}`
      starts.set(what, (starts.get(what) ?? 0) + 1)
    }
    const most = [...starts].sort((a, b) => b[1] - a[1]).slice(0, 3)
    const all = (100 * s.agentUsd) / c.total
    // the label names the family most of it ran on; the paragraph names them all
    add(
      'agents',
      `Sub-agents on ${families[0]}`,
      [
        `${plural(s.runs.length, 'sub-agent run')} made ${formatShare(all)} of my spend, and ${Math.round((100 * shareOf(c, 'agents', null)) / all)}% of that ran on ${list(families)}. Started most: ${most.map(([what, n]) => `${what} (${formatCount(n)})`).join(', ')}.`,
        input.hasAgents
          ? `Do: read ${cfg}/agents and the parts of my CLAUDE.md and rules that choose models. List which kinds of run could move to Sonnet or Haiku without a loss I would notice, and which should stay. Write what I accept as "model" and "effort" in each agent file, or as one line in my rules for runs without one.`
          : `Do: read the parts of my CLAUDE.md and rules that choose models. List which kinds of run could move to Sonnet or Haiku without a loss I would notice, and which should stay. Write what I accept as one line in my rules.`
      ],
      `Sub-agents on ${list(families)}`
    )
  }

  {
    const commands = [...s.commands].filter(([w]) => w !== 'other').sort((a, b) => b[1] - a[1])
    const top = commands
      .map(([w, usd]) => [w, (100 * usd) / c.total] as const)
      .filter(([, p]) => p >= 0.05)
      .slice(0, 4)
    const big = [...s.big].filter(([w]) => w !== 'other').sort((a, b) => b[1] - a[1])
    const two = big.slice(0, 2)
    const results = two.reduce((n, [, k]) => n + k, 0)
    const max = num(input.settings.bashOutputMaxChars)
    const envMax = Number(envOf(input.settings).BASH_MAX_OUTPUT_LENGTH)
    const env = !(envMax > 0) ? '' : ' "BASH_MAX_OUTPUT_LENGTH" in "env" is set too, and is ignored once this key is.'
    add(
      'out',
      'Command output',
      [
        `Bash results stay in context and are re-sent with every later request.${top.length ? ` By command: ${top.map(([w, p]) => `${named(w)} ${formatShare(p)}`).join(', ')}.` : ''}${two.length ? ` ${list(two.map(([w]) => named(w)))} alone returned ${plural(results, 'result')} of over ${BIG_RESULT / 1000}k tokens each.` : ''}`,
        `Do: add a rule of at most 4 lines: read part of a file with Read's offset and limit, cap searches (grep -m, head), look at git diff --stat before a full diff, send long logs to a file and read the part that matters. ${
          max === null && envMax > 0 && envMax <= BASH_MAX ? `"BASH_MAX_OUTPUT_LENGTH" in "env" is already ${envMax} in ${settings}: leave it.` : max === null ? `Then propose "bashOutputMaxChars": ${BASH_MAX} (default ${BASH_DEFAULT}).${env}` : max > BASH_MAX ? `Then propose lowering "bashOutputMaxChars" from ${max} to ${BASH_MAX}.` : `"bashOutputMaxChars" is already ${max} in ${settings}: leave it.`
        }`
      ],
      'Command output kept in context'
    )
  }

  {
    // the newest session's own files that are still there, a file loaded twice once
    const sizes = new Map<string, number>()
    for (const [rel, chars] of s.newest.files ?? []) if (input.ruleFiles.includes(rel)) sizes.set(rel, Math.max(chars, sizes.get(rel) ?? 0))
    const largest = [...sizes].sort((a, b) => b[1] - a[1]).slice(0, 3)
    add(
      'rules',
      'CLAUDE.md & rules',
      [
        `${est(quantile(s.sessions.map((x) => x.rules).filter((n) => n > 0), 0.5))} tokens load when a typical session starts, and again in each sub-agent that loads them.${largest.length ? ` Largest: ${largest.map(([rel, chars]) => `${named(rel)} ${formatEstimate(estimateTokens(chars))}`).join(', ')}.` : ''}`,
        `Do: for each file, decide whether it must always load, can wait for matching files ("paths:" in its frontmatter), or is a workflow that belongs in a skill. Shorten what stays. Every rule keeps its meaning: list any you would merge or cut and ask me first.`
      ],
      'CLAUDE.md and rules'
    )
  }

  const unused = unusedSkills(s)
  if (unused.names.length) {
    const own = unused.names.filter((n) => !fromPlugin(n))
    const plugin = unused.names.filter(fromPlugin)
    add(
      'skills',
      'Unused skills',
      [
        `${unused.names.length} of the ${plural(unused.of, 'skill')} Claude is shown ${unused.names.length === 1 ? 'was' : 'were'} not used in 30 days: ${est(unused.tokens)} tokens of descriptions in every session.${own.length ? ` Unused: ${some(own, SKILL_NAMES)}.` : ''}${plugin.length ? ` From plugins or the Claude app: ${some(plugin, SKILL_NAMES)}.` : ''}`,
        `Do: show me the list.${own.length ? ` For the ones I agree to, set "skillOverrides": { "<name>": "user-invocable-only" } in ${settings}, so /name still works, a project's skills and Claude Code's own included.` : ''}${plugin.length ? ' That setting may not reach the ones from plugins or the Claude app: check the docs, and name the plugin where one brings it.' : ''}`
      ],
      'Skills unused for 30 days'
    )
  }

  const first = (p: Paragraph): number => (p.id === 'long' ? 0 : p.id === 'cold' ? 1 : 2)
  return out.sort((a, b) => first(a) - first(b) || b.share - a.share)
}

export function introOf(s: Sums, input: PromptInput): string {
  const cfg = clean(input.config, 200)
  return `Help me spend fewer tokens on context in Claude Code. Claudock measured the last ${OPTIMIZE_DAYS} days of my sessions (${plural(s.sessions.length, 'session')}, ${plural(s.runs.length, 'sub-agent run')}, ${plural(s.requests, 'request')}). Each share below is of that use's value at API prices; they overlap, so don't add them up.

How to work
- Take the findings in order. For each: check it against my files, show me the exact change, wait for my yes, then make it. Skip it if my files already solve it.
- Don't read my transcripts (${cfg}/projects). They are measured already, and reading them would cost more than it saves.
- Before you write a setting, check its name and values on code.claude.com/docs. If it isn't there, say so and skip it.
- Copy each file to ${cfg}/backups/optimize-${localDate(input.now)}/ before you first change it.`
}

export const OUTRO = `When done
Show one table: finding, file, what changed, how to undo it. Then tell me which changes need a new session to take effect.`
