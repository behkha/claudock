#!/usr/bin/env node
/**
 * Rebuilds src/main/keybindings.bundled.json: the Shortcuts screen's catalogue of Claude Code's contexts, actions, default
 * keys, reserved keys and text-editing keys. Run with `npm run keybindings` (needs network and Node 22.12+; the npm script
 * passes --experimental-strip-types so Node can run the shared TypeScript directly). `-- --from <dir>` reads
 * keybindings.md and interactive-mode.md from a folder instead of the network.
 * Reads the keybindings page and the interactive-mode page (its "Text editing" table), refuses a result that looks broken,
 * and writes the JSON. Refresh it before a release. The app never fetches these pages itself.
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { keyProblem, normalizeKey } from '../src/shared/api/keybindings.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const out = path.join(root, 'src', 'main', 'keybindings.bundled.json')
const SOURCES = {
  keybindings: 'https://code.claude.com/docs/en/keybindings.md',
  interactive: 'https://code.claude.com/docs/en/interactive-mode.md'
}
const FORMAT = 1

/** Screen order: these first (the first six are the chips), then the rest in the docs' order. */
const FIRST = ['Chat', 'Global', 'Confirmation', 'Transcript', 'Select', 'Scroll', 'Autocomplete', 'HistorySearch', 'Task', 'PermissionPrompt', 'Footer', 'DiffDialog', 'DiffPanel', 'Agents', 'Pane', 'AbovePrompt', 'AbovePromptSelect', 'ModelPicker', 'EffortSlider', 'Settings', 'Plugin', 'Tabs', 'Attachments', 'ThemePicker', 'Help']

/**
 * The page's prose places these actions; the tables don't. Keyed by action (or `section/action` where one section
 * holds an action that also lives elsewhere).
 */
const FIX = {
  'history:search': 'Global',
  'history:previous': 'Chat',
  'history:next': 'Chat',
  'permission:toggleDebug': 'Confirmation',
  'permissionPrompt:reportUnwanted': 'PermissionPrompt',
  'permissionPrompt:allowBlocked': 'PermissionPrompt',
  'permissionPrompt:allowBlockedOnce': 'PermissionPrompt',
  'app:toggleReplTab': 'Global',
  'app:diffFileListUp': 'Global',
  'app:diffFileListDown': 'Global',
  'app:toggleDiffNoiseFilter': 'Global',
  'app:toggleDiffPreSession': 'Global',
  'abovePrompt:toggle': 'Chat',
  'abovePrompt:focus': 'Chat',
  'abovePrompt:next': 'AbovePrompt',
  'abovePrompt:previous': 'AbovePrompt',
  'abovePrompt:press': 'AbovePrompt',
  'abovePrompt:leave': 'AbovePrompt',
  'abovePrompt:highlightNext': 'AbovePromptSelect',
  'abovePrompt:highlightPrevious': 'AbovePromptSelect',
  'pane:next': 'Pane',
  'pane:previous': 'Pane',
  'Settings/select:accept': 'Settings',
  'Settings/confirm:no': 'Settings',
  'Diff/scroll:pageUp': 'DiffDialog',
  'Diff/scroll:pageDown': 'DiffDialog',
  'Diff/scroll:fullPageUp': 'DiffDialog',
  'Diff/scroll:fullPageDown': 'DiffDialog',
  'Diff/scroll:top': 'DiffDialog',
  'Diff/scroll:bottom': 'DiffDialog'
}

/** Reasons shown for the reserved keys (the docs' table must list exactly these keys). */
const RESERVED = {
  'ctrl+c': 'ctrl+c always interrupts',
  'ctrl+d': 'ctrl+d always exits',
  'ctrl+m': 'Terminals send ctrl+m as Enter',
  'ctrl+[': 'Terminals send ctrl+[ as Escape',
  'ctrl+i': 'Terminals send ctrl+i as Tab',
  'ctrl+h': 'Terminals send ctrl+h as Backspace',
  capslock: 'Caps Lock never reaches a terminal'
}

/** Short names for the text-editing rows; a key not listed here gets the docs' description. */
const TEXT_LABELS = {
  'ctrl+a': 'Start of line',
  'ctrl+e': 'End of line',
  'ctrl+k': 'Delete to end of line',
  'ctrl+u': 'Delete to start of line',
  'ctrl+w': 'Delete back to a space',
  'ctrl+y': 'Paste deleted text',
  'alt+y': 'Cycle paste history',
  'alt+b': 'Back one word',
  'alt+f': 'Forward one word',
  'alt+d': 'Delete to end of word'
}

const args = process.argv.slice(2)
const fromDir = args.includes('--from') ? path.resolve(args[args.indexOf('--from') + 1]) : null

async function get(url) {
  if (fromDir) return fs.readFileSync(path.join(fromDir, path.basename(url).replace('interactive-mode', 'interactive')), 'utf8')
  const res = await fetch(url, { signal: AbortSignal.timeout(30_000) })
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`)
  return res.text()
}

/** Markdown cell to plain text: links to their text, no backslash escapes. */
const plain = (s) => s.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\\/g, '').trim()
const firstSentence = (s) => plain(s).replace(/`/g, '').split(/(?<=[a-z0-9)])\. /)[0].replace(/\.$/, '').slice(0, 160)

/** "Ctrl+X Ctrl+K", "Shift+Tab\*", "`wheelup`", "Ctrl+V (Alt+V on Windows)", "Ctrl+Shift+C / Cmd+C" -> normalized keys. */
function keysOfCell(cell) {
  const d = plain(cell)
  if (/unbound/i.test(d)) return []
  return d
    .replace(/\(.*?\)/g, '')
    .replace(/[*`]/g, '')
    .split(/,| \/ /)
    .map((k) => k.trim())
    .filter(Boolean)
    .map((k) => normalizeKey(k.replace(/caps lock/i, 'capslock')))
}

function section(lines, head) {
  const start = lines.findIndex((l) => l === head)
  if (start < 0) throw new Error(`no "${head}" section`)
  const level = head.match(/^#+/)[0].length
  let end = lines.findIndex((l, i) => i > start && /^#+ /.test(l) && l.match(/^#+/)[0].length <= level)
  if (end < 0) end = lines.length
  return lines.slice(start + 1, end)
}

function build(keybindingsMd, interactiveMd) {
  const L = keybindingsMd.split('\n')
  // the contexts table
  const named = section(L, '## Contexts')
    .map((l) => /^\| `([A-Za-z]+)` \|/.exec(l)?.[1])
    .filter(Boolean)

  // the action tables, one context per section from its prose, then the fixes
  const actions = []
  let sec = null
  let ctx = null
  for (const l of section(L, '## Available actions')) {
    if (l.startsWith('### ')) {
      sec = l.slice(4).replace(/ actions$/, '')
      ctx = null
      continue
    }
    if (!sec) continue
    if (ctx === null && !l.startsWith('|')) {
      const m = /`([A-Z][A-Za-z]+)` \[?context/.exec(l)
      if (m) ctx = m[1]
    }
    const m = /^\| `([a-zA-Z]+:[^`]+)` \| (.*?) \| (.*) \|$/.exec(l)
    if (!m) continue
    const [, id, def, desc] = m
    if (id.startsWith('command:')) continue // `command:<name>`: any slash command, offered from the commands list
    const context = FIX[`${sec}/${id}`] ?? FIX[id] ?? ctx
    if (!context) throw new Error(`no context for ${id} (section ${sec})`)
    actions.push({ id, context, keys: keysOfCell(def), desc: firstSentence(desc) })
  }

  const contexts = [...FIRST.filter((c) => actions.some((a) => a.context === c)), ...named.filter((c) => !FIRST.includes(c) && actions.some((a) => a.context === c))]

  // reserved keys: the docs' table, with our reasons
  const reserved = section(L, '## Reserved shortcuts')
    .map((l) => /^\| ([^|`]+?) \| (.*) \|$/.exec(l))
    .filter((m) => m && !/^Shortcut$|^:-/.test(m[1].trim()))
    .map((m) => normalizeKey(plain(m[1]).replace(/caps lock/i, 'capslock')))
  const reservedOut = reserved.map((key) => ({ key, reason: RESERVED[key] }))

  // text-editing keys: the interactive-mode table, minus keys an action already has as a default
  const actionDefaults = new Set(actions.filter((a) => a.context === 'Chat').flatMap((a) => a.keys))
  const textEditing = []
  for (const l of section(interactiveMd.split('\n'), '### Text editing')) {
    const m = /^\| (`.*?`(?: \(.*?\))?(?: or `.*?`)*) \| (.*?) \| .* \|$/.exec(l)
    if (!m) continue
    const keys = [...m[1].replace(/\(.*?\)/g, '').matchAll(/`([^`]+)`/g)].map((x) => normalizeKey(x[1]))
    for (const key of keys) {
      if (actionDefaults.has(key) || textEditing.some((t) => t.key === key)) continue
      textEditing.push({ key, label: TEXT_LABELS[key] ?? firstSentence(m[2]) })
    }
  }

  return { format: FORMAT, builtAt: new Date().toISOString(), sources: [SOURCES.keybindings, SOURCES.interactive], contexts, actions, reserved: reservedOut, textEditing, _named: named }
}

/** Why the result must not be written, or null. Structure, not exact counts: the page moves. */
function validate(c) {
  if (c.actions.length < 120) return `only ${c.actions.length} actions`
  if (c.contexts.length < 20) return `only ${c.contexts.length} contexts`
  for (const want of ['Chat', 'Global', 'Confirmation', 'Transcript', 'Select', 'Scroll']) if (!c.contexts.includes(want)) return `no ${want} context`
  for (const a of c.actions) if (!c._named.includes(a.context)) return `${a.id} is in ${a.context}, which the Contexts table does not name`
  const seen = new Map()
  for (const a of c.actions) {
    if (c.actions.filter((b) => b.id === a.id && b.context === a.context).length > 1) return `${a.id} twice in ${a.context}`
    for (const k of a.keys) {
      if (!k || /\s{2}|\+$|^\+/.test(k)) return `odd key "${k}" for ${a.id}`
      if (keyProblem(k)) return `${a.id}: ${keyProblem(k)}`
      const at = `${a.context} ${k}`
      if (seen.has(at)) return `${k} is the default of both ${seen.get(at)} and ${a.id} in ${a.context}`
      seen.set(at, a.id)
    }
  }
  const keys = c.reserved.map((r) => r.key).sort().join(' ')
  const want = Object.keys(RESERVED).sort().join(' ')
  if (keys !== want) return `reserved keys are "${keys}", expected "${want}" (update RESERVED)`
  if (c.textEditing.length < 6) return `only ${c.textEditing.length} text-editing keys`
  for (const t of c.textEditing) if (c.reserved.some((r) => r.key === t.key)) return `${t.key} is both reserved and a text-editing key`
  return null
}

const [kb, im] = await Promise.all([get(SOURCES.keybindings), get(SOURCES.interactive)])
const cat = build(kb, im)
const problem = validate(cat)
if (problem) {
  console.error(`Refusing to write: ${problem}`)
  process.exit(1)
}
delete cat._named
fs.writeFileSync(out, JSON.stringify(cat, null, 1) + '\n')
console.log(`${path.relative(root, out)}: ${cat.actions.length} actions in ${cat.contexts.length} contexts, ${cat.reserved.length} reserved keys, ${cat.textEditing.length} text-editing keys${fromDir ? ` (from ${fromDir})` : ''}`)
