#!/usr/bin/env node
/**
 * Rebuilds src/main/desktopShortcuts.bundled.json: the Claude desktop app's keyboard shortcuts (groups, names, stored
 * ids, macOS and other defaults, which ones its own editor lets change) and the keys macOS and Claude keep. Run with
 * `npm run desktop-shortcuts` on a Mac with Claude installed (`-- --app <path to Claude.app>` for another copy).
 * Nothing is documented: everything is read from the app's own code inside Contents/Resources/ion-dist.asar (the
 * interface) and app.asar (the main process). File names and minified names change with every build, so each piece is
 * found by strings that do not (action ids, default keys, message texts); a missing anchor or a result that looks
 * short stops the script with a non-zero exit, never a quieter catalogue. Refresh it before a release.
 *
 * The asar archives are read by a small reader here (no dependency). The few literals that hold ternaries (the default
 * table) are evaluated in an empty VM context after a check that they hold nothing but literals and the two platform
 * flags.
 */
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import { fileURLToPath } from 'node:url'
import { dkNormalize } from '../src/shared/api/desktopShortcuts.ts'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const out = path.join(root, 'src', 'main', 'desktopShortcuts.bundled.json')
const args = process.argv.slice(2)
const appArg = args.indexOf('--app') >= 0 ? args[args.indexOf('--app') + 1] : '/Applications/Claude.app'
const FORMAT = 1

/**
 * Names the app gives through a lookup this script does not follow (a message of another chunk). Keyed by stored id;
 * used only when nothing else names the action. Each is the label Claude's own editor shows.
 */
const NAME_FALLBACK = {
  close_split: 'Close split',
  shortcuts_modal: 'Show keyboard shortcuts',
  toggle_sidebar: 'Toggle sidebar'
}

function fail(msg) {
  console.error(`desktop-shortcuts: ${msg}`)
  process.exit(1)
}

/* ------------------------------------------------------------------ asar */

function openAsar(file) {
  const buf = fs.readFileSync(file)
  // pickle: [4][header pickle size][payload size][string length][json]
  const headerSize = buf.readUInt32LE(4)
  const len = buf.readUInt32LE(12)
  const header = JSON.parse(buf.subarray(16, 16 + len).toString('utf8'))
  const base = 8 + headerSize
  const files = []
  ;(function walk(node, at) {
    for (const [name, n] of Object.entries(node.files ?? {})) {
      const p = at ? `${at}/${name}` : name
      if (n.files) walk(n, p)
      else if (!n.unpacked && typeof n.offset === 'string') files.push({ p, offset: Number(n.offset), size: n.size })
    }
  })(header, '')
  return {
    files,
    read: (f) => buf.subarray(base + f.offset, base + f.offset + f.size).toString('utf8')
  }
}

/** The one .js file holding every anchor, or fail. */
function chunkWith(asar, anchors, what) {
  const hits = asar.files.filter((f) => f.p.endsWith('.js')).map((f) => ({ f, s: null }))
  for (const h of hits) {
    const s = asar.read(h.f)
    if (anchors.every((a) => s.includes(a))) return s
  }
  fail(`no chunk holds ${what} (${anchors.join(' | ')})`)
}

/* ------------------------------------------------------------------ literal reading */

/** The literal opened at `i` (`{`, `[` or `(`), through its match; strings and escapes skipped. */
function balanced(s, i) {
  const open = s[i]
  const pairs = { '{': '}', '[': ']', '(': ')' }
  if (!pairs[open]) fail(`expected a literal at ${i}`)
  let depth = 0
  for (let j = i; j < s.length; j++) {
    const c = s[j]
    if (c === '"' || c === "'" || c === '`') {
      for (j++; j < s.length && s[j] !== c; j++) if (s[j] === '\\') j++
      continue
    }
    if (c === '{' || c === '[' || c === '(') depth++
    else if (c === '}' || c === ']' || c === ')') {
      depth--
      if (depth === 0) return s.slice(i, j + 1)
    }
  }
  fail('a literal does not close')
}

/** Top-level `key:value` entries of an object literal's text. */
function entries(obj) {
  const body = obj.slice(1, -1)
  const out = []
  let depth = 0
  let start = 0
  for (let j = 0; j <= body.length; j++) {
    const c = body[j]
    if (c === '"' || c === "'" || c === '`') {
      for (j++; j < body.length && body[j] !== c; j++) if (body[j] === '\\') j++
      continue
    }
    if (c === '{' || c === '[' || c === '(') depth++
    else if (c === '}' || c === ']' || c === ')') depth--
    else if ((c === ',' || j === body.length) && depth === 0) {
      const part = body.slice(start, j)
      start = j + 1
      const m = /^([\w$]+):([\s\S]*)$/.exec(part)
      if (m) out.push([m[1], m[2]])
      else if (part) out.push([null, part])
    }
  }
  return out
}

const unquote = (q) => JSON.parse(q.startsWith("'") ? `"${q.slice(1, -1).replace(/"/g, '\\"')}"` : q)

/** `{a:{defaultMessage:"…",id:"…"},…}`: id -> text. */
function messages(obj) {
  const m = {}
  for (const [k, v] of entries(obj)) {
    const x = /^\{defaultMessage:("(?:[^"\\]|\\.)*")/.exec(v)
    if (k && x) m[k] = unquote(x[1])
  }
  return m
}

/** The object literal that holds `anchor` as one of its own entries. */
function objectAround(s, anchor, what) {
  const at = s.indexOf(anchor)
  if (at < 0) fail(`missing ${what} (${anchor})`)
  // the nearest `{` before the anchor whose literal holds it one level down
  for (let i = at - 1, depth = 0; i >= 0; i--) {
    const c = s[i]
    if (c === '}' || c === ']' || c === ')') depth++
    else if (c === '[' || c === '(') depth--
    else if (c === '{') {
      if (depth === 0) {
        const lit = balanced(s, i)
        if (i + lit.length > at) return lit
        fail(`no object around ${what}`)
      }
      depth--
    }
  }
  fail(`no object around ${what}`)
}

/** Evaluate a literal that holds only strings, numbers, arrays, objects, `!0`/`!1`, the flags and a few safe calls. */
function evalLiteral(text, scope, what) {
  // strings, property names and the `.split(" ")` member calls aside, every word must be a flag handed in
  const bare = text.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`/g, '""')
  const rest = bare.replace(/[\w$]+\s*:/g, ':').replace(/\.\s*(split|map)\b/g, '')
  const odd = (rest.match(/[A-Za-z_$][\w$]*/g) ?? []).filter((w) => !(w in scope))
  if (odd.length) fail(`${what} holds code this script does not read: ${[...new Set(odd)].join(', ')}`)
  if (/=>|=/.test(rest)) fail(`${what} holds code this script does not read`)
  return vm.runInNewContext(`(${text})`, Object.assign(Object.create(null), scope), { timeout: 200 })
}

/* ------------------------------------------------------------------ read the app */

const ion = path.join(appArg, 'Contents', 'Resources', 'ion-dist.asar')
const main = path.join(appArg, 'Contents', 'Resources', 'app.asar')
if (!fs.existsSync(ion) || !fs.existsSync(main)) fail(`no Claude app at ${appArg}`)
const appVersion = (() => {
  const plist = fs.readFileSync(path.join(appArg, 'Contents', 'Info.plist'), 'utf8')
  return /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(plist)?.[1] ?? 'unknown'
})()
const ionA = openAsar(ion)
const mainA = openAsar(main)

// the editor's catalogue: groups, the default table, the sets that decide what can change
const cat = chunkWith(ionA, ['"command_palette search_palette switch_recents', 'switch_recents:["ctrl+tab"'], 'the shortcut list')
// the action names and group titles
const names = chunkWith(ionA, ['command_palette:{defaultMessage:', 'general:{defaultMessage:"General"'], 'the action names')
// stored ids, the registry of commands with their bindings and descriptions, the menu-key set
const reg = chunkWith(ionA, ['toggleTerminal:"toggle_terminal_pane"', 'toggle_terminal_pane:{description:'], 'the stored ids')
// the interface's own key table
const code = chunkWith(ionA, ['{command:"togglePreview",key:'], 'the code key table')
// the main process: keys macOS keeps
const mainJs = chunkWith(mainA, ['"cmd+q alt+cmd+q'], 'the kept keys')

/* groups, in the editor's order: [h.general,"ids…"] and [l({defaultMessage:"Outside Code"…}),"ids…"] */
const titles = messages(objectAround(names, 'general:{defaultMessage:', 'the group titles'))
const groupList = []
const gAt = cat.indexOf('"command_palette search_palette switch_recents')
const gStart = cat.lastIndexOf('=[[', gAt) + 1
const gLit = balanced(cat, gStart)
for (const m of gLit.matchAll(/\[(?:[\w$]+\.(\w+)|[\w$]+\(\{defaultMessage:("(?:[^"\\]|\\.)*")[^)]*\)),"([\w ]+)"\]/g)) {
  const title = m[1] ? titles[m[1]] : unquote(m[2])
  if (!title) fail(`no title for the group ${m[1]}`)
  groupList.push({ title, ids: m[3].split(' ') })
}
if (groupList.length < 8 || !groupList.some((g) => g.title === 'General') || !groupList.some((g) => g.ids.includes('toggleTerminal'))) fail(`the groups look wrong: ${groupList.map((g) => g.title).join(', ')}`)

/* the sets right after the groups: never editable (y), editable though it has a default (b) */
const after = cat.slice(gStart + gLit.length)
const sets = [...after.matchAll(/new Set\("([\w ]+)"\.split\(" "\)\)/g)].map((m) => new Set(m[1].split(' ')))
const [neverSet, anywaySet] = sets
if (!neverSet?.has('saveFile') || !anywaySet?.has('send') || !anywaySet.has('stop')) fail('the editable sets moved')
// the rule itself, as the row builder writes it: editable: t.has(o) ? r(o) : b.has(e) || !a && !y.has(e)
if (!/editable:[\w$]+\.has\(([\w$]+)\)\?[\w$]+\(\1\):[\w$]+\.has\(([\w$]+)\)\|\|![\w$]+&&![\w$]+\.has\(\2\)/.test(cat)) fail('the editable rule changed')

/* the default table D, for macOS (w) and elsewhere (Windows: not linux) */
const dAt = cat.indexOf('switch_recents:["ctrl+tab"')
const dLit = balanced(cat, cat.lastIndexOf('{', dAt))
const E = (p) => ['up', 'down', 'left', 'right'].map((d) => `${p}+${d}`)
const table = (mac) => evalLiteral(dLit, { w: mac, T: false, E }, 'the default table')
const dMac = table(true)
const dOther = table(false)
if (!dMac.toggle_sidebar || !dMac.send) fail('the default table looks wrong')

/* names: the editor's own messages, its overrides, then the registry's descriptions */
const nameMsgs = messages(objectAround(names, 'command_palette:{defaultMessage:', 'the action names'))
const catMsgs = messages(objectAround(cat, 'scroll_top:{defaultMessage:', 'the extra names'))
// `var _={...g,recents_back:g.switch_recents,…}`: only aliases into the names object are followed
const underscore = cat.slice(cat.indexOf('={...'), cat.indexOf('scroll_top:{defaultMessage:'))
const spread = /=\{\.\.\.([\w$]+),/.exec(underscore)?.[1]
const aliases = {}
for (const m of underscore.matchAll(/([\w$]+):([\w$]+)\.(\w+)/g)) if (m[2] === spread && nameMsgs[m[3]]) aliases[m[1]] = nameMsgs[m[3]]

/* stored ids */
const aliasLit = objectAround(reg, 'toggleDiff:"toggle_diff_pane"', 'the stored ids')
const storedId = {}
for (const [k, v] of entries(aliasLit)) if (k && /^"\w+"$/.test(v)) storedId[k] = unquote(v)
const idOf = (e) => storedId[e] ?? (/^selectPreset\d$/.test(e) ? 'selectEnvironment' : e)

/* the menu-key set (t): ids that can change when the app's menu keys can */
const menuSet = new Set(/new Set\("(command_palette search_palette toggle_sidebar settings new_session close[\w ]+)"\.split/.exec(reg)?.[1].split(' ') ?? fail('the menu-key set'))

/* the registry: stored id -> { description, bindings } */
const regLit = objectAround(reg, 'command_palette:{description:', 'the command registry')
const registry = Object.fromEntries(entries(regLit).filter((e) => e[0]))
const varLiteral = (name) => {
  const m = new RegExp(`[,;\\s{]${name.replace('$', '\\$')}=([\\[{])`).exec(reg)
  if (!m) fail(`no literal ${name}`)
  return balanced(reg, m.index + m[0].length - 1)
}
/** The text of the message `obj.prop` in the registry's chunk, following `X=z({prop:Y.other})` a few steps. */
function messageRef(obj, prop, depth = 0) {
  if (depth > 3) return null
  const lit = new RegExp(`[,;\\s]${obj.replace('$', '\\$')}=[\\w$]+\\(\\{`).exec(reg)
  if (!lit) return null
  const body = balanced(reg, lit.index + lit[0].length - 1)
  const own = messages(body)[prop]
  if (own) return own.trim() || null
  const v = entries(body).find((e) => e[0] === prop)?.[1]
  const ref = v && /^([\w$]+)\.(\w+)$/.exec(v)
  return ref ? messageRef(ref[1], ref[2], depth + 1) : null
}
function regDescription(id) {
  const m = registry[id] && /description:([\w$]+)\.(\w+)/.exec(registry[id])
  return m ? messageRef(m[1], m[2]) : null
}
function regBindings(id) {
  const v = registry[id]
  if (!v) return null
  const b = /shortcut:\{bindings:([\w$]+\("\w+"\)|[\w$]+|\[)/.exec(v)
  if (!b) return null
  if (b[1] === '[') return evalLiteral(balanced(v, b.index + b[0].length - 1), {}, `the bindings of ${id}`)
  const call = /^([\w$]+)\("(\w+)"\)$/.exec(b[1])
  if (call) {
    // oD(id): cmd (or ctrl elsewhere) plus the key, with shift when the small table says so
    const small = objectAround(reg, `${call[2]}:{key:`, `the key of ${call[2]}`)
    const one = evalLiteral(small, {}, 'the palette keys')[call[2]]
    const r = one.shift ? ['shift'] : []
    return [
      { key: one.key, modifiers: ['cmd', ...r], platform: 'mac' },
      { key: one.key, modifiers: ['ctrl', ...r], platform: 'non-mac' }
    ]
  }
  return evalLiteral(varLiteral(b[1]), {}, `the bindings of ${id}`)
}
const ORDER = ['ctrl', 'alt', 'shift', 'cmd']
const joinKey = (mods, key) => [...ORDER.filter((x) => mods.includes(x)), key.replace(/^arrow/i, '').toLowerCase()].join('+')

/* the code key table: {command,key,when,mac,gate} */
const cStart = code.indexOf('[{command:"togglePreview"')
if (cStart < 0) fail('the code key table moved')
const codeRows = [...balanced(code, cStart).matchAll(/\{command:"(\w+)"[^{}]*\}/g)].map((m) => {
  const o = m[0]
  const f = (k) => {
    const q = new RegExp(`${k}:("(?:[^"\\\\]|\\\\.)*")`).exec(o)?.[1]
    return q === undefined ? undefined : unquote(q)
  }
  const mac = /mac:!0/.test(o) ? true : /mac:!1/.test(o) ? false : undefined
  return { command: f('command'), key: f('key'), when: f('when'), gate: f('gate'), mac }
})
// newPreset and selectPreset1…9 come from a loop: [...digits,"0"].flatMap(e => [{command:…,key:`cmd+alt+${e}`,mac:!0},{…key:`alt+${e}`,mac:!1}])
if (/e==="0"\?"newPreset":/.test(code) && code.includes('key:`cmd+alt+${e}`') && code.includes('key:`alt+${e}`'))
  codeRows.push({ command: 'newPreset', key: 'cmd+alt+0', mac: true }, { command: 'newPreset', key: 'alt+0', mac: false })
else fail('the environment keys moved')
if (codeRows.length < 30) fail(`the code key table has ${codeRows.length} rows`)
if (codeRows.length !== (balanced(code, cStart).match(/\{command:"/g) ?? []).length + 2) fail('a row of the code key table holds a shape this script does not read')
const WHENS = new Set([undefined, 'isClaudeApp', '!isClaudeApp', 'isClaudeApp || !isLinux', '!isLinux'])
const GATES = new Set([undefined, 'externalPreviewAvailable', 'promptJump', 'sessionPresets', 'browserTabStrip', 'moonbeam'])
for (const r of codeRows) if (!WHENS.has(r.when) || !GATES.has(r.gate)) fail(`the code key table has a condition this script does not know: ${r.when ?? r.gate}`)
const whenOk = (w) => w === undefined || w === 'isClaudeApp' || w === 'isClaudeApp || !isLinux' || w === '!isLinux'
const gateOk = (g) => g === undefined || ['externalPreviewAvailable', 'promptJump', 'sessionPresets', 'browserTabStrip'].includes(g)
const codeKeys = (e, mac) =>
  codeRows.filter((r) => r.command === e && whenOk(r.when) && (r.mac === undefined || r.mac === mac) && gateOk(r.gate)).map((r) => (mac ? r.key : r.key.replace(/\bcmd\b/, 'ctrl')))
const codeCommands = new Set(codeRows.map((r) => r.command))

/* kept keys (macOS) */
const kept = /new Set\("(cmd\+q alt\+cmd\+q[^"]+)"\.split/.exec(mainJs)?.[1].split(' ') ?? fail('the kept keys')
if (!kept.includes('cmd+c') || !kept.includes('cmd+w')) fail('the kept keys look wrong')

/* ------------------------------------------------------------------ assemble */

const clean = (keys) => [...new Set(keys.map((k) => k.split(' ').map((s) => (s.includes('…') || s.includes('click') ? s : dkNormalize(s) ?? s)).join(' ')))]
/** Anthropic's own staff tools: Claude shows the row only to them. */
const HIDE = new Set(['ant_tools'])
const actions = []
const unnamed = []
const fallbackUsed = []
for (const g of groupList) {
  for (const e of g.ids) {
    const id = idOf(e)
    if (HIDE.has(id)) continue
    let name = aliases[e] ?? nameMsgs[e] ?? catMsgs[e] ?? regDescription(id)
    if (!name && NAME_FALLBACK[id]) {
      name = NAME_FALLBACK[id]
      fallbackUsed.push(id)
    }
    // codenames the app names through a hashed message (a feature it hides unless switched on): kept as fixed rows under
    // their id, so their default keys still show as taken
    if (!name) unnamed.push(e)
    const defaults = (mac) => {
      const d = mac ? dMac : dOther
      if (d[e]) return clean(d[e])
      if (codeCommands.has(e)) return clean(codeKeys(e, mac))
      const b = regBindings(id)
      return b ? clean(b.filter((x) => x.platform === (mac ? 'mac' : 'non-mac') && (x.app === undefined || x.app === 'desktop')).map((x) => joinKey(x.modifiers, x.key))) : []
    }
    const hasD = !!dMac[e]
    const editable = name ? (menuSet.has(id) ? true : anywaySet.has(e) || (!hasD && !neverSet.has(e))) : false
    if (actions.some((a) => a.id === id)) continue
    actions.push({ id, name: (name ?? id).replace(/\s+/g, ' ').trim(), group: g.title, mac: defaults(true), other: defaults(false), editable })
  }
}
if (actions.length < 70) fail(`only ${actions.length} actions`)
for (const must of ['toggle_terminal_pane', 'new_session', 'settings', 'close', 'send', 'stop']) if (!actions.some((a) => a.id === must)) fail(`no ${must}`)
if (!actions.find((a) => a.id === 'toggle_terminal_pane').mac.includes('cmd+j')) fail('toggle terminal is not on cmd+j')

const json = {
  format: FORMAT,
  builtAt: new Date().toISOString(),
  appVersion,
  groups: groupList.map((g) => g.title).filter((t) => actions.some((a) => a.group === t)),
  actions,
  reserved: kept
}
fs.writeFileSync(out, JSON.stringify(json, null, 2) + '\n')
console.log(`wrote ${path.relative(root, out)}: Claude ${appVersion}, ${actions.length} actions in ${json.groups.length} groups, ${kept.length} kept keys`)
if (fallbackUsed.length) console.log(`named from this script's table: ${fallbackUsed.join(', ')}`)
if (unnamed.length) console.log(`fixed under their id (no name the app shows): ${unnamed.join(', ')}`)
