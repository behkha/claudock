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

/** The first .js file holding every anchor (`{ p, s }`), or fail. */
function chunkWith(asar, anchors, what) {
  for (const f of asar.files) {
    if (!f.p.endsWith('.js')) continue
    const s = asar.read(f)
    if (anchors.every((a) => s.includes(a))) return { p: f.p, s }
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

const STR = '"(?:[^"\\\\]|\\\\.)*"'

/**
 * The messages in `M7(cy("a","text","hash","b",…))` (id, text and message id in turn) or `M7({a:X.b,…})`:
 * id -> `{ text }`, or `{ obj, prop }` for one that points at another object. `src` starts at the call.
 */
function messages(src) {
  const m = {}
  const packed = new RegExp(`^[\\w$]+\\([\\w$]+\\((${STR}(?:,${STR})*)\\)\\)`).exec(src)
  if (packed) {
    const parts = JSON.parse(`[${packed[1]}]`)
    if (parts.length % 3) fail('a packed message list is not in threes')
    for (let i = 0; i < parts.length; i += 3) m[parts[i]] = { text: parts[i + 1] }
    return m
  }
  const at = /^[\w$]+\(\{/.exec(src)
  if (!at) return m
  for (const [k, v] of entries(balanced(src, at[0].length - 1))) {
    const ref = /^([\w$]+)\.(\w+)$/.exec(v)
    if (k && ref) m[k] = { obj: ref[1], prop: ref[2] }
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
const cat = chunkWith(ionA, ['"command_palette search_palette switch_recents', 'switch_recents:['], 'the shortcut list')
// stored ids, the menu-key set, the interface's own bindings
const ids = chunkWith(ionA, ['toggleTerminal:"toggle_terminal_pane"', 'toggle_terminal_pane:[{keys:'], 'the stored ids')
// the registry of commands with their descriptions
const reg = chunkWith(ionA, ['command_palette:{description:', 'focus_next_region:'], 'the command registry')
// the Code screens' own key table
const code = chunkWith(ionA, ['{command:"togglePreview",key:'], 'the code key table').s
// the main process: keys macOS keeps
const mainJs = chunkWith(mainA, ['"cmd+q alt+cmd+q'], 'the kept keys').s

/** The text of the message `obj.prop` as the chunk `c` sees it, followed through its imports. Null: no text in the app. */
function messageRef(c, obj, prop, depth = 0) {
  if (depth > 5) return null
  const def = new RegExp(`[,;\\s{}]${obj.replaceAll('$', '\\$')}=(?=[\\w$]+\\()`).exec(c.s)
  if (def) {
    const m = messages(c.s.slice(def.index + def[0].length))[prop]
    return !m ? null : m.text !== undefined ? m.text.trim() || null : messageRef(c, m.obj, m.prop, depth + 1)
  }
  for (const i of c.s.matchAll(/import\{([^}]*)\}from"\.\/([^"]+)"/g)) {
    const spec = i[1].split(',').map((x) => x.split(' as ')).find((x) => (x[1] ?? x[0]) === obj)
    if (!spec) continue
    const f = ionA.files.find((x) => x.p === path.posix.join(path.posix.dirname(c.p), i[2]))
    if (!f) return null
    const s = ionA.read(f)
    const local = [...s.matchAll(/export\{([^}]*)\}/g)].flatMap((e) => e[1].split(',').map((x) => x.split(' as '))).find((x) => (x[1] ?? x[0]) === spec[0])
    return local ? messageRef({ p: f.p, s }, local[0], prop, depth + 1) : null
  }
  return null
}

/* groups, in the editor's order: [h.general,"ids…"] and [l({defaultMessage:"Outside Code"…}),"ids…"] */
const groupList = []
const gAt = cat.s.indexOf('"command_palette search_palette switch_recents')
const gStart = cat.s.lastIndexOf('=[[', gAt) + 1
const gLit = balanced(cat.s, gStart)
for (const m of gLit.matchAll(/\[(?:([\w$]+)\.(\w+)|[\w$]+\(\{defaultMessage:("(?:[^"\\]|\\.)*")[^)]*\)),"([\w ]+)"\]/g)) {
  const title = m[1] ? messageRef(cat, m[1], m[2]) : unquote(m[3])
  if (!title) fail(`no title for the group ${m[2]}`)
  groupList.push({ title, ids: m[4].split(' ') })
}
if (groupList.length !== entries(gLit).length) fail('a group holds a shape this script does not read')
if (groupList.length < 8 || !groupList.some((g) => g.title === 'General') || !groupList.some((g) => g.ids.includes('toggleTerminal'))) fail(`the groups look wrong: ${groupList.map((g) => g.title).join(', ')}`)

/* the rule for a key that can change, as the row builder writes it: editable: t.has(o) ? r(o) : b.has(e) || !a && !y.has(e) */
const rule = /editable:([\w$]+)\.has\(([\w$]+)\)\?[\w$]+\(\2\):([\w$]+)\.has\(([\w$]+)\)\|\|![\w$]+&&!([\w$]+)\.has\(\4\)/.exec(cat.s)
if (!rule) fail('the editable rule changed')
const wordSet = (s, name) => {
  const m = new RegExp(`[,;\\s]${name.replaceAll('$', '\\$')}=new Set\\("([\\w ]+)"\\.split\\(" "\\)\\)`).exec(s)
  return m ? new Set(m[1].split(' ')) : fail(`no set ${name}`)
}
// editable though it has a default (b), never editable (y)
const anywaySet = wordSet(cat.s, rule[3])
const neverSet = wordSet(cat.s, rule[5])
if (!anywaySet.has('send') || !anywaySet.has('stop') || !neverSet.has('sketchUndo')) fail('the editable sets moved')
/* the menu-key set (t): ids that can change when the app's menu keys can */
const menuSets = [...ids.s.matchAll(/new Set\("([\w ]+)"\.split\(" "\)\)/g)].map((m) => new Set(m[1].split(' '))).filter((s) => ['command_palette', 'toggle_sidebar', 'settings', 'new_session', 'close'].every((x) => s.has(x)))
if (menuSets.length !== 1) fail(`${menuSets.length} sets look like the menu-key set`)
const [menuSet] = menuSets

/* the default table, for macOS and elsewhere (Windows: not linux) */
const flags = /var ([\w$]+)=[\w$]+\(\),([\w$]+)=[\w$]+\(\);function ([\w$]+)\((\w+)\)\{return\["up","down","left","right"\]\.map/.exec(cat.s)
if (!flags) fail('the platform flags moved')
const [, isMac, isLinux, arrows] = flags
const dLit = balanced(cat.s, cat.s.lastIndexOf('{', cat.s.indexOf('switch_recents:[')))
if (!dLit.includes(`full_screen:${isMac}?["ctrl+cmd+f"]:["f11"]`) || !dLit.includes(`switch_recents:[${isLinux}?"alt+q":"ctrl+q"`)) fail('the platform flags look wrong')
const E = (p) => ['up', 'down', 'left', 'right'].map((d) => `${p}+${d}`)
const table = (mac) => evalLiteral(dLit, { [isMac]: mac, [isLinux]: false, [arrows]: E }, 'the default table')
const dMac = table(true)
const dOther = table(false)
if (!dMac.toggle_sidebar || !dMac.send) fail('the default table looks wrong')

/* stored ids */
const aliasLit = objectAround(ids.s, 'toggleDiff:"toggle_diff_pane"', 'the stored ids')
const storedId = {}
for (const [k, v] of entries(aliasLit)) if (k && /^"\w+"$/.test(v)) storedId[k] = unquote(v)
const idOf = (e) => storedId[e] ?? (/^selectPreset\d$/.test(e) ? 'selectEnvironment' : e)

/* names: the editor's own object ({...X,close_split:Y.close,…,...M7(cy(…))}, a later entry wins), then the registry's descriptions */
const registry = Object.fromEntries(entries(objectAround(reg.s, 'command_palette:{description:', 'the command registry')).filter((e) => e[0]))
function regDescription(id) {
  const m = registry[id] && /^(?:\{\.\.\.)?(?:[\w$]+\((?:"\w+",(?:"\w+"|[\w$]+),)?|\{description:)([\w$]+)\.(\w+)/.exec(registry[id])
  return m ? messageRef(reg, m[1], m[2]) : null
}
const nameLit = balanced(cat.s, cat.s.lastIndexOf('={...', cat.s.indexOf('"scroll_top","')) + 1)
const nameParts = entries(nameLit).reverse()
if (!nameLit.includes('"scroll_top","') || !nameParts.some(([k, v]) => !k && /^\.\.\.[\w$]+$/.test(v))) fail('the names moved')
/** The editor names it only by a message id: a feature the app hides unless switched on, with no text in the app. */
const hiddenName = (e) => nameParts.some(([k, v]) => k === e && /^[\w$]+\("[a-z0-9]+"\)$/.test(v))
function nameOf(e) {
  for (const [k, v] of nameParts) {
    if (k && k !== e) continue
    if (k) {
      const ref = /^([\w$]+)\.(\w+)$/.exec(v)
      return ref ? messageRef(cat, ref[1], ref[2]) : null
    }
    const text = /^\.\.\.[\w$]+$/.test(v) ? messageRef(cat, v.slice(3), e) : messages(v.slice(3))[e]?.text
    if (text) return text
  }
  return null
}

/* the interface's bindings: editor id -> [{ key, modifiers, platform, app }], from its short table (what the app's own reader makes of it) */
const palette = evalLiteral(objectAround(ids.s, 'command_palette:{key:', 'the palette keys'), {}, 'the palette keys')
const shortKeys = evalLiteral(objectAround(ids.s, 'toggle_terminal_pane:[{keys:', 'the bindings'), {}, 'the bindings')
if (!ids.s.includes('includes("cmd+")?"mac":') || !ids.s.includes('replace("mod+",')) fail('the bindings are read differently now')
const askClaude = /ask_claude:\{bindings:([\w$]+)\}/.exec(ids.s)?.[1] ?? fail('the keys of Ask Claude')
const askAt = new RegExp(`[,;\\s]${askClaude.replaceAll('$', '\\$')}=\\[`).exec(ids.s) ?? fail('the keys of Ask Claude')
const askKeys = evalLiteral(balanced(ids.s, askAt.index + askAt[0].length - 1), {}, 'the keys of Ask Claude')
function regBindings(e) {
  if (e === 'ask_claude') return askKeys
  if (palette[e])
    return [
      { key: palette[e].key, modifiers: ['cmd', ...(palette[e].shift ? ['shift'] : [])], platform: 'mac' },
      { key: palette[e].key, modifiers: ['ctrl', ...(palette[e].shift ? ['shift'] : [])], platform: 'non-mac' }
    ]
  return (shortKeys[e] ?? []).flatMap((b) => {
    const { keys, platform, app } = typeof b === 'string' ? { keys: b } : b
    const only = keys.includes('cmd+') ? 'mac' : platform
    return (only ? [only] : ['mac', 'non-mac']).map((p) => {
      const parts = keys.replace('mod+', p === 'mac' ? 'cmd+' : 'ctrl+').split('+')
      return { key: parts.at(-1), modifiers: parts.slice(0, -1), platform: p, app }
    })
  })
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
const GATES = new Set([undefined, 'externalPreviewAvailable', 'promptJump', 'sessionPresets', 'browserTabStrip', 'diffOverview'])
for (const r of codeRows) if (!WHENS.has(r.when) || !GATES.has(r.gate)) fail(`the code key table has a condition this script does not know: ${r.when ?? r.gate}`)
const whenOk = (w) => w === undefined || w === 'isClaudeApp' || w === 'isClaudeApp || !isLinux' || w === '!isLinux'
const codeKeys = (e, mac) =>
  codeRows.filter((r) => r.command === e && whenOk(r.when) && (r.mac === undefined || r.mac === mac)).map((r) => (mac ? r.key : r.key.replace(/\bcmd\b/, 'ctrl')))
const codeCommands = new Set(codeRows.map((r) => r.command))

/* kept keys (macOS) */
const kept = /new Set\("(cmd\+q alt\+cmd\+q[^"]+)"\.split/.exec(mainJs)?.[1].split(' ') ?? fail('the kept keys')
if (!kept.includes('cmd+c') || !kept.includes('cmd+w')) fail('the kept keys look wrong')

/* ------------------------------------------------------------------ assemble */

const clean = (keys) => [...new Set(keys.map((k) => k.split(' ').map((s) => (s.includes('…') || s.includes('click') ? s : dkNormalize(s) ?? s)).join(' ')))]
const sentence = (id) => id[0].toUpperCase() + id.slice(1).replaceAll('_', ' ')
/** Anthropic's own staff tools: Claude shows the row only to them. */
const HIDE = new Set(['ant_tools'])
const actions = []
const unnamed = []
for (const g of groupList) {
  for (const e of g.ids) {
    const id = idOf(e)
    if (HIDE.has(id)) continue
    const name = nameOf(e) ?? regDescription(id)
    // the app names these through a hashed message (a feature it hides unless switched on): kept as fixed rows named
    // after their id, so their default keys still show as taken
    if (!name && !hiddenName(e)) fail(`no name for ${e}`)
    if (!name) unnamed.push(e)
    const defaults = (mac) => {
      const d = mac ? dMac : dOther
      if (d[e]) return clean(d[e])
      if (codeCommands.has(e)) return clean(codeKeys(e, mac))
      return clean(regBindings(e).filter((x) => x.platform === (mac ? 'mac' : 'non-mac') && (x.app === undefined || x.app === 'desktop')).map((x) => joinKey(x.modifiers, x.key)))
    }
    const hasD = !!dMac[e]
    const editable = name ? (menuSet.has(id) ? true : anywaySet.has(e) || (!hasD && !neverSet.has(e))) : false
    if (actions.some((a) => a.id === id)) continue
    actions.push({ id, name: (name ?? sentence(id)).replace(/\s+/g, ' ').trim(), group: g.title, mac: defaults(true), other: defaults(false), editable })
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
if (unnamed.length) console.log(`fixed, named after their id (the app has no text for them): ${unnamed.join(', ')}`)
