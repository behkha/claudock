import type { BrowserWindow } from 'electron'
import { spawnSync } from 'node:child_process'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { SCREENS, type ScreenId } from '@shared/nav'
import { CONTEXT_LINES } from '@shared/api/sessions'
import { formatTokens } from '@shared/limits'
import { formatRange } from '@shared/wrapped'
import { app } from 'electron'
import { connectDir, folderKey } from './connect/folder'
import { archiveRootOf, autoDeleteNow, list as archiveList, markdownOf, search as archiveSearch, sweepNow } from './domains/archive'
import { listContext } from './domains/context'
import { forShot as optimizeForShot, promptForShot } from './domains/optimize'
import { projectRules } from './domains/permissions'
import { impl as team } from './domains/team'
import { contextIn } from './connect/context'
import { GROUP_MS, isPaused } from './connect/sessionModel'
import { postedAlertTexts, postedAlerts } from './alerts'
import { transcriptUsage } from './domains/limits'
import { checkRecaps, openRecap, weekIn } from './domains/overviewShare'
import { alertPrefs, contextLineStats, currentAlertPrefs, setAlertPrefs } from './domains/sessions'
import { popoverForShots } from './menubar'
import { countHooks } from './domains/settings'
import { emit } from './ipcx'
import { configDir, globalStateFile, setConfigDir, userDataDir } from './paths'
import { addLocalDays, midnightOf, mondayOf } from './share/week'
import { setTheme } from './theme'
import { sumActivity } from './today/activity'
import { auditPage } from './shotAudit'
import { cacheNotes, clearUpdateForShot, showUpdateForShot } from './update'
import { showStatusForShot } from './updateInstall'
import { driver, sleep, type Session } from './shotDrive'
import { listOutsideSnapshots, listSnapshots, snapshotFilePath } from './safeWrite'
import { DESKTOP_FAKE_SECRET } from './demo/desktopFixture'

declare const __APP_VERSION__: string

/**
 * Screenshot mode (CLAUDOCK_SHOT=1, driven by scripts/shot.mjs): visits every screen in light then dark through the
 * normal `system:navigate` / `system:theme` events, waits until each is loaded and painted in that theme, saves
 * `<dir>/<theme>-<screen>.png` (plus `connect`, the Connect sheet, `connected`, the Today card after connecting with one played status line run and three sessions played through the real hooks, which must post exactly one alert, `connected-hooks`, the Hooks screen then, where Claudock's hooks are one row and out of the counts, and `disconnect`, the confirm dialog that row's Disconnect… opens, which must leave settings.json byte for byte as it was, `profiles-add`, `profiles-menu` and `profiles-menubar`, profiles with a second folder added and removed again, `archive-search` and `archive-resume`, the Sessions screen with a session Claude Code deleted found and put back, `palette`, `settings-json`, `mods-draft`, the Mods screen with the fixture's draft selected, and `share-week` and `share`, the Today share dialog on the week (Max 20x beside the value, the prices it used open) and on all time, with `card-week.png` and `card.png`, the cards themselves, after checking the week against the limits scan and playing the Monday recap, and `reveal`, `reveal-connect`, `reveal-connected` and `reveal-empty`, the first-run reveal, and `update-pop`, `update-progress`, `update-restart` and `whatsnew`, the update in the header and What's new, and `context-off`, the Context screen with an MCP server and a skill switched off and a row's counted text open, which must leave settings.json byte for byte as it was once they are back on), and `optimize-off`, `optimize-after`, `optimize-none`, `optimize-few`, `optimize-measuring` and `optimize-error`, the Optimize screen's other states), prints renderer console errors as `CONSOLE_ERROR ...` and failed shots as
 * `SHOT_FAILED ...`, and exits 0 (clean) or 1 (errors).
 */
export async function runShots(win: BrowserWindow, opts: { dir: string; only: string[] }): Promise<void> {
  const errors: string[] = []
  win.webContents.on('console-message', (details) => {
    const d = details as unknown as { level: string; message: string; sourceId?: string; lineNumber?: number }
    if (d.level === 'error') {
      const line = `CONSOLE_ERROR ${d.message} (${d.sourceId ?? ''}:${d.lineNumber ?? ''})`
      errors.push(line)
      console.log(line)
    }
  })
  win.webContents.on('render-process-gone', (_e, details) => {
    errors.push(`RENDERER_GONE ${details.reason}`)
    console.log(`RENDERER_GONE ${details.reason}`)
  })

  const { js, jsOn, settle, click, waitFor, playStatusLine, playHook, hookSteps, playSessions } = driver(win)

  /**
   * Capture and save `<theme>-<what>.png`. A pixel near the bottom-right corner must match the background the DOM has
   * there, so a stale frame from before the theme switch is retried instead of saved. Skipped under a translucent
   * overlay (the palette scrim or a modal dialog's backdrop), where the DOM colour is not what gets painted.
   */
  async function capture(theme: 'light' | 'dark', what: string, w: BrowserWindow = win): Promise<void> {
    const want = await jsOn<number[]>(
      w,
      `(() => {
      if (document.querySelector('dialog[open]')) return [] // a modal's backdrop dims the page: the DOM colour is not what is painted
      for (let el = document.elementFromPoint(innerWidth - 4, innerHeight - 4); el; el = el.parentElement) {
        const [r, g, b, a = 1] = (getComputedStyle(el).backgroundColor.match(/[\\d.]+/g) ?? []).map(Number)
        if (a === 1) return [r, g, b]
        if (a > 0) return []
      }
      return []
    })()`)
    for (let attempt = 1; ; attempt++) {
      const img = await w.webContents.capturePage()
      const { width, height } = img.getSize()
      const scale = width / w.getContentSize()[0]
      const o = ((height - Math.ceil(4 * scale)) * width + width - Math.ceil(4 * scale)) * 4
      const bgra = img.toBitmap()
      const got = [bgra[o + 2], bgra[o + 1], bgra[o]]
      if (want.length !== 3 || want.every((c, i) => Math.abs(c - got[i]) <= 8)) {
        const file = path.join(opts.dir, `${theme}-${what}.png`)
        await fsp.writeFile(file, img.toPNG())
        console.log(`SHOT ${file} ${width}x${height}`)
        // --audit: axe, contrast, a keyboard pass and the accessibility tree of the page as shot
        await auditPage(w, opts.dir, `${theme}-${what}`)
        return
      }
      if (attempt === 20) throw new Error(`${theme}-${what}: captured pixel ${got.join(',')} never matched ${want.join(',')}`)
      console.log(`SHOT_RETRY ${theme}-${what}: stale frame (pixel ${got.join(',')}, page ${want.join(',')})`)
      w.webContents.invalidate()
      await sleep(250)
    }
  }

  /**
   * Settings -> JSON view with the completion popup and its docs card open: a half-typed key `"cle` goes into the
   * file (not saved), Ctrl+Space opens the popup, and the warning underline for the fixture's unknown key is waited
   * for. `restoreSettingsJson` puts the text back so the draft does not leak into the other shots.
   */
  const prepareSettingsJson = (): Promise<void> =>
    js(`(async () => {
      const wait = async (f, ms = 15000) => {
        const t = Date.now()
        while (Date.now() - t < ms) { const v = f(); if (v) return v; await new Promise((r) => setTimeout(r, 100)) }
        throw new Error('settings-json: timed out waiting for ' + f)
      }
      const radio = await wait(() => [...document.querySelectorAll('[role=radiogroup][aria-label="View"] [role=radio]')].find((b) => b.textContent.trim() === 'JSON'))
      radio.click()
      const content = await wait(() => document.querySelector('.cm-content'))
      await wait(() => document.querySelector('.st-assist-source'))
      const tile = content.cmTile; const view = (tile && tile.root && tile.root.view) || (content.cmView && content.cmView.view)
      window.__shotJson = { view, text: view.state.doc.toString() }
      const at = 2
      view.dispatch({ changes: { from: at, insert: '  "cle": "",\\n' }, selection: { anchor: at + 6 } })
      view.focus()
      content.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', code: 'Space', ctrlKey: true, bubbles: true, cancelable: true }))
      await wait(() => document.querySelector('.cm-completionInfo'))
      await wait(() => document.querySelector('.cm-lintRange-warning'))
    })()`)
  const restoreSettingsJson = (): Promise<void> =>
    js(`(() => { const s = window.__shotJson; if (s) s.view.dispatch({ changes: { from: 0, to: s.view.state.doc.length, insert: s.text } }); window.__shotJson = undefined })()`)

  /** Today -> "Share" -> the dialog with the card drawn (the canvas says so with data-ready). */
  const openShare = (): Promise<void> =>
    js(`(async () => {
      const wait = async (f, ms = 15000) => {
        const t = Date.now()
        while (Date.now() - t < ms) { const v = f(); if (v) return v; await new Promise((r) => setTimeout(r, 100)) }
        throw new Error('share: timed out waiting for ' + f)
      }
      const button = await wait(() => document.querySelector('.words__tools [aria-label="Share"]:not(:disabled)'))
      button.click()
      await wait(() => document.querySelector('.share__canvas[data-ready="true"]'))
    })()`)
  /** Mods -> the fixture's draft (git-branch), to show Keep and the session it came from. */
  const selectDraft = (): Promise<void> =>
    js(`(async () => {
      const t = Date.now()
      while (Date.now() - t < 15000) {
        const row = [...document.querySelectorAll('.list-row button')].find((b) => b.textContent.includes('git-branch'))
        if (row) { row.click(); return }
        await new Promise((r) => setTimeout(r, 100))
      }
      throw new Error('mods-draft: the draft row never appeared')
    })()`)
  const closeShare = (): Promise<unknown> => js(`document.querySelector('.share [aria-label="Close"]')?.click()`)
  /** The card as the dialog sends it (the same canvas), for review. It does not depend on the app theme. */
  async function saveCard(name: string): Promise<void> {
    const url = await js<string>(`document.querySelector('.share__canvas').toDataURL('image/png')`)
    const file = path.join(opts.dir, name)
    await fsp.writeFile(file, Buffer.from(url.replace(/^data:image\/png;base64,/, ''), 'base64'))
    console.log(`SHOT ${file} 2400x1350`)
  }


  /** The context sizes in order, as one string: over Today's stacks, and on the popover's session rows. */
  const STACKS = `[...document.querySelectorAll('.berth__fig')].map((e) => [...e.childNodes].slice(0, 2).map((n) => n.textContent).join('')).join(' ')`
  const SIZES = `[...document.querySelectorAll('.cc__size')].map((e) => e.textContent).join(' ')`
  /**
   * The context each played session's transcript records (waiting, working, done: the order of the rows). Which three
   * sessions play depends on what ran before (the archive check dates one session now), so nothing here is a fixed number.
   */
  const transcriptOf = (x: Session): string => path.join(configDir(), 'projects', x.cwd.replace(/[^A-Za-z0-9]/g, '-'), `${x.id}.jsonl`)
  const contextsOf = (played: Session[]): Promise<(number | null)[]> => Promise.all(played.map(async (x) => contextIn(await fsp.readFile(transcriptOf(x), 'utf8'))))
  const sizesText = (contexts: (number | null)[]): string => contexts.filter((c): c is number => c !== null).map(formatTokens).join(' ')

  /**
   * Today -> Connect to Claude Code -> the sheet (shot) -> Connect -> one status line run and three sessions through
   * the real hooks (one ends up waiting on a permission prompt, one working, one done) -> exactly one alert -> the card
   * (shot) -> Hooks: one Claudock row beside as many hooks as before (shot) -> its Disconnect… -> the card's
   * dialog on Today (shot) -> settings.json byte for byte as before, and the connect folder empty of scripts.
   */
  async function connectFlow(theme: 'light' | 'dark'): Promise<void> {
    const file = path.join(configDir(), 'settings.json')
    const before = await fsp.readFile(file)
    await click('Connect to Claude Code')
    await waitFor(`document.querySelector('dialog[open] .diff') && document.querySelectorAll('dialog[open] input[type=checkbox]:checked').length === 2`, 'the Connect sheet')
    await shoot(theme, 'connect')
    await click('Connect', `document.querySelector('dialog[open]')`)
    await waitFor(`!document.querySelector('dialog[open]') && [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Disconnect')`, 'the connection')
    await js(`document.querySelectorAll('.toast__close').forEach((b) => b.click())`)
    await playStatusLine()
    const steps = await hookSteps()
    const alerts = postedAlerts().length
    const played = await playSessions(steps)
    const [a] = played
    await waitFor(
      `document.querySelectorAll('.berth--waiting').length === 1 && document.querySelectorAll('.berth--done').length === 1 && [...document.querySelectorAll('.lim__top b')].map((b) => b.textContent).join(' ') === '42% 61%'`,
      'one waiting, one working, one done session and the limits'
    )
    // the alert goes out once the grouping window closes
    await sleep(GROUP_MS + 1000)
    const posted = postedAlerts().slice(alerts)
    const want = `${path.basename(a.cwd)} is waiting for you`
    if (posted.length !== 1 || posted[0] !== want) throw new Error(`connect: expected one alert "${want}", got ${JSON.stringify(posted)}`)
    // each stack is as high as the context its session's transcript records; no alert is set, so no line runs across
    const sizes = sizesText(await contextsOf(played))
    if (!sizes) throw new Error('connect: no played session has a reply with usage in its transcript')
    await waitFor(`${STACKS} === ${JSON.stringify(sizes)} && !document.querySelector('.berth__line')`, `the context sizes ${sizes}, no line`)
    await shoot(theme, 'connected')
    const own = String(countHooks((JSON.parse(before.toString('utf8')) as { hooks?: unknown }).hooks).commands)
    emit('system:navigate', { screen: 'hooks' })
    await waitFor(
      `document.querySelector('.list-row--selected')?.textContent.includes('Connect to Claude Code') && document.querySelectorAll('.ldl__list .list-row').length === ${own} + 1`,
      'the Claudock row on Hooks, beside as many hooks as before connecting'
    )
    await shoot(theme, 'connected-hooks')
    await click('Disconnect…')
    await waitFor(
      `document.querySelector('dialog[open] .diff') && document.querySelector('.today')`,
      'the Disconnect dialog on Today'
    )
    await shoot(theme, 'disconnect')
    await click('Disconnect', `document.querySelector('dialog[open]')`)
    await waitFor(`!document.querySelector('dialog[open]') && [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Connect to Claude Code')`, 'the disconnect')
    await js(`document.querySelectorAll('.toast__close').forEach((b) => b.click())`)
    if (!before.equals(await fsp.readFile(file))) throw new Error('connect: settings.json is not byte for byte what it was before connecting')
    // left behind on purpose: hook.sh as a no-op and statusline.sh, for sessions that still run them until Claude Code reloads
    const left = (await fsp.readdir(connectDir()).catch(() => [] as string[])).filter((n) => n !== 'hook.sh' && n !== 'statusline.sh')
    if (left.length) throw new Error(`connect: the connect folder still holds ${left.join(', ')}`)
    if (!(await fsp.readFile(path.join(connectDir(), 'hook.sh'), 'utf8')).includes('exit 0\n')) throw new Error('connect: hook.sh was not made a no-op')
  }

  /**
   * The menu bar popover, on the fixture: connect, one status line run and three sessions -> the popover with the
   * waiting session first, each row's context size and both limits (shot `menubar`) -> a line at 500k, the bars in the
   * popover and on Today (shots `menubar-line`, `connected-line`) -> its settings view, where each size offered says
   * how often it would have alerted (shot `menubar-settings`). In light only, the limit alert at 80%: a reading of 85%
   * posts exactly one alert, a second one at 90% none; and the context alert at 500k: the working session's transcript
   * grows to 507k and then 520k, which posts exactly one alert (the session already over the line posts none). Then
   * Disconnect, with settings.json byte for byte as before. The popover is never shown; it is captured like the main window.
   */
  async function menubarFlow(theme: 'light' | 'dark'): Promise<void> {
    const file = path.join(configDir(), 'settings.json')
    const before = await fsp.readFile(file)
    await click('Connect to Claude Code')
    await waitFor(`document.querySelector('dialog[open] .diff')`, 'the Connect sheet')
    await click('Connect', `document.querySelector('dialog[open]')`)
    await waitFor(`!document.querySelector('dialog[open]') && [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Disconnect')`, 'the connection')
    await js(`document.querySelectorAll('.toast__close').forEach((b) => b.click())`)
    await playStatusLine()
    const steps = await hookSteps()
    const played = await playSessions(steps)
    const [a, b] = played
    const contexts = await contextsOf(played)
    const sizes = sizesText(contexts)
    const pop = await popoverForShots()
    const inPop = (code: string): Promise<unknown> => jsOn(pop, code)
    const waitPop = (cond: string, what: string): Promise<unknown> =>
      inPop(`(async () => {
        const t = Date.now()
        while (Date.now() - t < 15000) { if (${cond}) return; await new Promise((r) => setTimeout(r, 100)) }
        throw new Error('menubar: timed out waiting for ' + ${JSON.stringify(what)})
      })()`)
    emit('menubar:opened', null)
    await waitPop(
      `document.querySelector('.cc__row--waiting')?.textContent.includes(${JSON.stringify(path.basename(a.cwd))}) && document.querySelectorAll('.cc__row').length === 3 && [...document.querySelectorAll('.lim__top b')].map((b) => b.textContent).join(' ') === '42% 61%'`,
      'the waiting session and both limits'
    )
    await waitPop(`${SIZES} === ${JSON.stringify(sizes)} && !document.querySelector('.cc__line')`, `the context sizes ${sizes}, no line`)
    await shoot(theme, 'menubar', pop)
    // a line at 500k: on every bar and across every stack, each filled to its session's context; one at or over it reads strong
    const line = (await alertPrefs()).contextLine
    const LINE = 500_000
    const known = contexts.filter((c): c is number => c !== null)
    const pieces = known.map((c) => Math.min(20, Math.ceil(c / 50_000 - 0.5)))
    const full = contexts.map((c) => Math.floor((c ?? 0) / 25_000))
    const rows = Math.max(40, Math.ceil(Math.max(LINE, ...known) / 25_000 / 5) * 5) / 5
    await setAlertPrefs({ contextLine: LINE })
    try {
      const count = (outer: string, inner: string): string => `JSON.stringify([...document.querySelectorAll('${outer}')].map((e) => e.querySelectorAll('${inner}').length))`
      const over = JSON.stringify(sizesText(known.filter((c) => c >= LINE)))
      await waitPop(
        `[...document.querySelectorAll('.cc__line')].map((e) => e.style.left).join() === '${known.map(() => '50%').join()}' && [...document.querySelectorAll('.cc__size--over')].map((e) => e.textContent).join(' ') === ${over} && ${count('.cc__bar', '.is-full')} === '${JSON.stringify(pieces)}'`,
        'the bars and the line at 500k in the popover'
      )
      await shoot(theme, 'menubar-line', pop)
      await waitFor(
        `[...document.querySelectorAll('.berth__line')].map((e) => Math.round(parseFloat(e.style.bottom))).join() === '${contexts.map(() => Math.round((LINE / 25_000 / 5 / rows) * 100)).join()}' && ${count('.berth__stack', '.is-full')} === '${JSON.stringify(full)}' && ${STACKS.replace('.berth__fig', '.berth--over .berth__fig')} === ${over}`,
        'the stacks, the line at 500k and the strong figures on Today'
      )
      await shoot(theme, 'connected-line')
    } finally {
      await setAlertPrefs({ contextLine: line })
    }
    await inPop(`document.querySelector('[aria-label="Alert settings"]').click()`)
    await waitPop(`document.querySelector('.pop__back') && document.querySelectorAll('.pop__row').length >= 7 && [...document.querySelectorAll('.pop__row')].some((r) => r.textContent === 'A saved rule holds a secret' && r.querySelector('[role=switch]')?.getAttribute('aria-checked') === 'false')`, 'the settings view, the saved-rule alert off')
    // "A session's context reaches": the closed control reads the size alone; the list, as it opens, adds how often each
    // size would have alerted in this profile's own last 14 days
    const stats = await contextLineStats()
    const want = ['Off', ...CONTEXT_LINES.map((l) => { const n = stats.lines.find((x) => x.line === l)?.perDay; return n == null ? formatTokens(l) : `${formatTokens(l)} · about ${Math.round(n)} a day` })]
    if (!want.some((t) => t.includes('about'))) throw new Error('menubar: the fixture has too few days of sessions for "about n a day"')
    const select = `[...document.querySelectorAll('.pop__row')].find((r) => r.textContent.startsWith("A session's context reaches"))?.querySelector('select')`
    const listed = await jsOn<{ open: string[]; closed: string[] }>(
      pop,
      `(async () => {
        const texts = (sel) => [...sel.options].map((o) => o.textContent)
        const t = Date.now()
        while (Date.now() - t < 15000) {
          const sel = ${select}
          if (sel) {
            sel.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
            const open = texts(sel)
            sel.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
            await new Promise((r) => setTimeout(r, 50))
            if (open.some((x) => x.includes('about'))) return { open, closed: texts(sel) }
          }
          await new Promise((r) => setTimeout(r, 100))
        }
        throw new Error('menubar: the size choices never said how often they would have alerted')
      })()`
    )
    if (JSON.stringify(listed.open) !== JSON.stringify(want)) throw new Error(`menubar: the size choices read ${JSON.stringify(listed.open)}, not ${JSON.stringify(want)}`)
    if (JSON.stringify(listed.closed) !== JSON.stringify(['Off', ...CONTEXT_LINES.map(formatTokens)])) throw new Error(`menubar: the closed size control reads ${JSON.stringify(listed.closed)}`)
    await shoot(theme, 'menubar-settings', pop)
    await inPop(`document.querySelector('.pop__back').click()`)
    if (theme === 'light') {
      const was = await alertPrefs()
      await setAlertPrefs({ limitPercent: 80 })
      const alerts = postedAlerts().length
      try {
        await playStatusLine(85)
        await waitFor(`[...document.querySelectorAll('.lim__top b')][0]?.textContent === '85%'`, 'the 85% reading')
        await sleep(1000)
        await playStatusLine(90)
        await waitFor(`[...document.querySelectorAll('.lim__top b')][0]?.textContent === '90%'`, 'the 90% reading')
        await sleep(1000)
      } finally {
        await setAlertPrefs({ limitPercent: was.limitPercent })
      }
      const posted = postedAlerts().slice(alerts).filter((t) => t.includes('limit'))
      if (posted.length !== 1 || posted[0] !== '5-hour limit at 85%') throw new Error(`menubar: expected one alert "5-hour limit at 85%", got ${JSON.stringify(posted)}`)

      // the context alert, on the shot's own copy: with the line at 500k every session starts where it is (one already
      // over it posts nothing); the working one's transcript grows to 507k (one alert) and on to 520k (no second one)
      if (process.env.CLAUDOCK_READONLY !== '1' && configDir().includes(`${path.sep}.shots${path.sep}.tmp-`) && (contexts[1] ?? 0) < LINE) {
        const transcript = transcriptOf(b)
        const bytes = await fsp.readFile(transcript)
        const { atime, mtime } = await fsp.stat(transcript)
        const last = bytes.toString('utf8').split('\n').findLast((l) => l.includes('"type":"assistant"') && l.includes('"usage"'))
        if (!last) throw new Error("menubar: the working session's transcript has no reply")
        const tool = (): Promise<void> => playHook(steps.get('tool') as string, { session_id: b.id, cwd: b.cwd, transcript_path: '', permission_mode: 'default', hook_event_name: 'PostToolUse', tool_name: 'Read', tool_response: {} })
        const grow = async (context: number, n: number): Promise<void> => {
          const line = JSON.parse(last) as { message: { id: string; usage: Record<string, number> }; requestId: string; uuid: string; timestamp: string }
          line.message.id = `msg_shot_context_${n}`
          line.requestId = `req_shot_context_${n}`
          line.uuid = `00000000-0000-4000-8000-00000000000${n}`
          line.timestamp = new Date().toISOString()
          line.message.usage = { ...line.message.usage, input_tokens: 10, cache_creation_input_tokens: 1990, cache_read_input_tokens: context - 2000 }
          await fsp.appendFile(transcript, JSON.stringify(line) + '\n')
          await tool()
          await waitFor(`${STACKS} === ${JSON.stringify(sizesText([contexts[0], context, contexts[2]]))}`, `the working session at ${formatTokens(context)}`)
          await sleep(500)
        }
        const title = await js<string>(`document.querySelector('.berth--working .berth__name').textContent`)
        const before = postedAlertTexts().length
        await setAlertPrefs({ contextLine: LINE })
        try {
          await sleep(300)
          await grow(507_000, 1)
          await grow(520_000, 2)
        } finally {
          await setAlertPrefs({ contextLine: was.contextLine })
          await fsp.writeFile(transcript, bytes)
          await fsp.utimes(transcript, atime, mtime)
          await tool()
        }
        await waitFor(`${STACKS} === ${JSON.stringify(sizes)}`, 'the working session back where it was')
        const said = postedAlertTexts().slice(before).filter((t) => t.title.includes('context'))
        if (said.length !== 1 || said[0].title !== `${title} is at 500k context` || !new RegExp(`^${path.basename(b.cwd)} · .+ in$`).test(said[0].body)) {
          throw new Error(`menubar: expected one alert "${title} is at 500k context", got ${JSON.stringify(said)}`)
        }
      }
    }
    await click('Disconnect')
    await waitFor(`document.querySelector('dialog[open] .diff')`, 'the Disconnect dialog')
    await click('Disconnect', `document.querySelector('dialog[open]')`)
    await waitFor(`!document.querySelector('dialog[open]') && [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Connect to Claude Code')`, 'the disconnect')
    await js(`document.querySelectorAll('.toast__close').forEach((b) => b.click())`)
    if (!before.equals(await fsp.readFile(file))) throw new Error('menubar: settings.json is not byte for byte what it was before connecting')
  }

  /**
   * Profiles (item 42), on the fixture with `~/.claude-work` beside it: connect the default profile, one status line run
   * and three sessions -> the title bar menu -> Add profile, the sheet with the work folder found (shot `profiles-add`)
   * -> Add opens Work -> the menu with both profiles, Default's limit and its waiting dot (shot `profiles-menu`) -> the
   * popover: Default's waiting session named with its profile, Work's Connect, Default as one line (shot
   * `profiles-menubar`) -> back to Default from the menu, Disconnect, Work removed from its row's right-click menu, and
   * settings.json byte for byte as before.
   */
  async function profilesFlow(theme: 'light' | 'dark'): Promise<void> {
    const file = path.join(configDir(), 'settings.json')
    const before = await fsp.readFile(file)
    await click('Connect to Claude Code')
    await waitFor(`document.querySelector('dialog[open] .diff')`, 'the Connect sheet')
    await click('Connect', `document.querySelector('dialog[open]')`)
    await waitFor(`!document.querySelector('dialog[open]') && [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Disconnect')`, 'the connection')
    await js(`document.querySelectorAll('.toast__close').forEach((b) => b.click())`)
    await playStatusLine()
    const [a] = await playSessions(await hookSteps())
    const toggleMenu = (): Promise<unknown> => js(`document.querySelector('.titlebar__profile').click()`)
    await toggleMenu()
    await click('Add profile…', `document.querySelector('.profile-menu')`)
    await waitFor(
      `document.querySelector('dialog[open] .add-profile__opt input:checked') && [...document.querySelectorAll('dialog[open] .add-profile__dir')].some((d) => d.textContent.endsWith('.claude-work'))`,
      'the Add profile sheet with the work folder'
    )
    await shoot(theme, 'profiles-add')
    await click('Add', `document.querySelector('dialog[open]')`)
    await waitFor(`!document.querySelector('dialog[open]') && document.querySelector('.titlebar__profile-name')?.textContent === 'Work' && document.querySelector('.today')`, 'Work open on Today')
    await js(`document.querySelectorAll('.toast__close').forEach((b) => b.click())`)
    await toggleMenu()
    await waitFor(`document.querySelectorAll('.profile-row').length === 2 && document.querySelector('.profile-row__dot') && [...document.querySelectorAll('.profile-row__end')].some((e) => e.textContent.includes('61%'))`, 'both profiles, Default waiting at 61%')
    await shoot(theme, 'profiles-menu')
    await toggleMenu()
    const pop = await popoverForShots()
    emit('menubar:opened', null)
    await jsOn(
      pop,
      `(async () => {
        const t = Date.now()
        while (Date.now() - t < 15000) {
          if (document.querySelector('.cc__row--waiting')?.textContent.includes(${JSON.stringify(`Default · ${path.basename(a.cwd)}`)}) && document.querySelector('.pop__other')?.textContent.includes('5-hour 42% · Weekly 61%')) return
          await new Promise((r) => setTimeout(r, 100))
        }
        throw new Error('profiles: timed out waiting for the popover with both profiles')
      })()`
    )
    await shoot(theme, 'profiles-menubar', pop)
    await toggleMenu()
    await js(`[...document.querySelectorAll('.profile-row')].find((r) => r.textContent.includes('Default'))?.click()`)
    await waitFor(`document.querySelector('.titlebar__profile-name')?.textContent === 'Default' && [...document.querySelectorAll('.lim button')].some((b) => b.textContent.trim() === 'Disconnect')`, 'Default open again')
    await click('Disconnect')
    await waitFor(`document.querySelector('dialog[open] .diff')`, 'the Disconnect dialog')
    await click('Disconnect', `document.querySelector('dialog[open]')`)
    await waitFor(`!document.querySelector('dialog[open]') && [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Connect to Claude Code')`, 'the disconnect')
    await js(`document.querySelectorAll('.toast__close').forEach((b) => b.click())`)
    await toggleMenu()
    await js(`[...document.querySelectorAll('.profile-row')].find((r) => r.textContent.includes('Work'))?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }))`)
    await click('Remove from Claudock', `document.querySelector('.profile-menu')`)
    await waitFor(`document.querySelector('.titlebar__profile-name')?.textContent === '~/.claude'`, 'Work removed')
    await toggleMenu()
    await js(`document.querySelectorAll('.toast__close').forEach((b) => b.click())`)
    if (!before.equals(await fsp.readFile(file))) throw new Error('profiles: settings.json is not byte for byte what it was before connecting')
  }

  /**
   * The first-run reveal, shown through `system:reveal` (screenshot mode never shows it on its own): the reveal with the
   * fixture's numbers once they have counted up (shot `reveal`), the Connect sheet over it (`reveal-connect`), Connect
   * -> Today with the card connected (`reveal-connected`), then Disconnect with settings.json byte for byte as before.
   * In light only, the empty version (`reveal-empty`): the fixture copy's stats-cache.json and history.jsonl moved aside
   * and put back, never in a run on a real folder.
   */
  async function revealFlow(theme: 'light' | 'dark'): Promise<void> {
    const file = path.join(configDir(), 'settings.json')
    const before = await fsp.readFile(file)
    emit('system:reveal', null)
    await waitFor(`document.querySelector('.reveal__stats[aria-busy="false"]') && !document.querySelector('.places')`, 'the reveal with its numbers')
    await shoot(theme, 'reveal')
    await click('Connect to Claude Code', `document.querySelector('.reveal')`)
    await waitFor(`document.querySelector('dialog[open] .diff') && document.querySelectorAll('dialog[open] input[type=checkbox]:checked').length === 2`, 'the Connect sheet over the reveal')
    await shoot(theme, 'reveal-connect')
    await click('Connect', `document.querySelector('dialog[open]')`)
    await waitFor(`!document.querySelector('.reveal') && !document.querySelector('dialog[open]') && [...document.querySelectorAll('.lim button')].some((b) => b.textContent.trim() === 'Disconnect')`, 'Today, connected')
    await js(`document.querySelectorAll('.toast__close').forEach((b) => b.click())`)
    await shoot(theme, 'reveal-connected')
    await click('Disconnect')
    await waitFor(`document.querySelector('dialog[open] .diff')`, 'the Disconnect dialog')
    await click('Disconnect', `document.querySelector('dialog[open]')`)
    await waitFor(`!document.querySelector('dialog[open]') && [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Connect to Claude Code')`, 'the disconnect')
    await js(`document.querySelectorAll('.toast__close').forEach((b) => b.click())`)
    if (!before.equals(await fsp.readFile(file))) throw new Error('reveal: settings.json is not byte for byte what it was before connecting')

    if (theme !== 'light' || process.env.CLAUDOCK_READONLY === '1' || !configDir().includes(`${path.sep}.shots${path.sep}.tmp-`)) return
    const hidden = ['stats-cache.json', 'history.jsonl'].map((n) => path.join(configDir(), n))
    await Promise.all(hidden.map((f) => fsp.rename(f, `${f}.shot`)))
    try {
      emit('system:reveal', null)
      await waitFor(`document.querySelector('.reveal__none') && document.querySelector('.reveal__share')?.disabled`, 'the empty reveal')
      await shoot(theme, 'reveal-empty')
      await click('Not now', `document.querySelector('.reveal')`)
      await waitFor(`!document.querySelector('.reveal') && document.querySelector('.places')`, 'Today after Not now')
    } finally {
      await Promise.all(hidden.map((f) => fsp.rename(`${f}.shot`, f)))
    }
  }

  /**
   * The session archive (the Sessions screen): every transcript is held as a hard link; Claude Code's cleanup is played
   * by deleting the oldest session's transcript and folder from the copy -> it shows as Archived; a search for a word of
   * its title opens it at the line that matched (shot `archive-search`); Copy resume command puts it back byte for byte,
   * dated now (shot `archive-resume`); its Markdown starts with its title. Only ever on the shot's own copy.
   */
  async function archiveFlow(theme: 'light' | 'dark'): Promise<void> {
    if (process.env.CLAUDOCK_READONLY === '1' || !configDir().includes(`${path.sep}.shots${path.sep}.tmp-`)) return
    await sweepNow()
    const rows = (await archiveList()).sessions
    const target = rows.filter((r) => !r.archived && r.title && r.messages > 1).at(-1)
    if (!target) throw new Error('archive: no session in the fixture to delete')
    const live = path.join(configDir(), 'projects', target.projectId, `${target.id}.jsonl`)
    const held = path.join(archiveRootOf(configDir()), 'projects', target.projectId, `${target.id}.jsonl`)
    const bytes = await fsp.readFile(live)
    if ((await fsp.stat(held)).ino !== (await fsp.stat(live)).ino) throw new Error('archive: the transcript is not hard-linked into the archive')
    // Claude Code's cleanup
    await fsp.rm(live)
    await fsp.rm(path.join(configDir(), 'projects', target.projectId, target.id), { recursive: true, force: true })
    await sweepNow()
    if (!(await archiveList()).sessions.find((r) => r.key === target.key)?.archived) throw new Error('archive: the deleted session is not shown as archived')

    const word = target.title.split(/[^A-Za-z]+/).sort((a, b) => b.length - a.length)[0]?.toLowerCase() ?? ''
    emit('system:navigate', { screen: 'archive' })
    await sleep(150)
    await js(`(() => {
      const input = document.querySelector('.ldl__list .search-field__input')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(word)})
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
    // a hit row: its title is the session's (another session's snippet may quote it)
    const hitRow = `[...document.querySelectorAll('.list-row')].find((r) => r.querySelector('.ses-snippet') && r.querySelector('.list-row__title')?.textContent === ${JSON.stringify(target.title)})`
    await waitFor(hitRow, 'the search hit')
    await js(`${hitRow}.querySelector('button').click()`)
    await waitFor(`document.querySelector('.detail-pane__title')?.textContent === ${JSON.stringify(target.title)} && document.querySelector('.tx__focus')`, 'the hit opened at its line')
    await shoot(theme, 'archive-search')
    await js(`(() => {
      const input = document.querySelector('.ldl__list .search-field__input')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)

    const kept = `[...document.querySelectorAll('.detail-pane .facts__row')].some((r) => r.textContent === 'Kept byArchive')`
    await waitFor(`${kept} && !document.querySelector('.toast')`, 'the fact that only the archive has it, no toast left')
    await click('Copy resume command', `document.querySelector('.detail-pane')`)
    // put back: the fact goes once the list reloads
    await waitFor(
      `document.querySelector('.ses-cmd')?.textContent.includes('--resume ${target.id}') && !${kept}`,
      'the session put back and its resume command'
    )
    const back = await fsp.readFile(live)
    if (!back.equals(bytes)) throw new Error('archive: the session put back is not byte for byte what Claude Code deleted')
    if (Date.now() - (await fsp.stat(live)).mtimeMs > 60_000) throw new Error('archive: the session put back is not dated now')
    await shoot(theme, 'archive-resume')

    const md = await markdownOf(target.key)
    if (!md.text.startsWith(`# ${target.title}\n`) || !md.text.includes('\n## You')) throw new Error('archive: the Markdown export is missing its title or prompts')

    // a word of Claude's first reply, not of any title, finds it in the full text and in ⌘K
    const titles = new Set(rows.flatMap((r) => r.title.toLowerCase().split(/[^a-z]+/)))
    const reply = md.text.split('\n## Claude')[1]?.split('\n## ')[0] ?? ''
    const rare = reply.split(/[^A-Za-z]+/).filter((w) => w.length >= 6 && !titles.has(w.toLowerCase())).sort((a, b) => b.length - a.length)[0]
    if (!rare) throw new Error('archive: no word in the first reply to search for')
    const hit = (await archiveSearch(rare)).find((h) => h.key === target.key)
    if (!hit || hit.offset < 0 || !hit.marks.length) throw new Error(`archive: searching "${rare}" did not find the session at a line`)
    emit('system:openPalette', null)
    await sleep(150)
    await js(`(() => {
      const input = document.querySelector('.palette__input')
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(rare)})
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })()`)
    await waitFor(`[...document.querySelectorAll('.palette__item')].some((i) => i.textContent.toLowerCase().includes(${JSON.stringify(rare.toLowerCase())}))`, 'a full-text session hit in ⌘K')
    await js(`document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}))`)
    // nothing of this flow in the shots after it
    await waitFor(`!document.querySelector('.palette') && !document.querySelector('.toast')`, 'the palette and the toast gone')
  }

  /**
   * Storage's folder ledger and age card: the ledger's breakdown open (shot `storage-ledger`, Claudock's real size below
   * the Finder sum, the archive's links hatched), "See them" opens Sessions on that age (shot `archive-older`, as many
   * rows as the card counts), the confirm dialog (shot `storage-trash`). In dark it then moves them: every one of those
   * sessions must be gone from Claude Code's folder, from the archive and from the list. Only on the shot's own copy.
   */
  /**
   * Update and What's new (U1 + W1), without a download: the footer offers the next minor version with three notes
   * (`update-pop`, its popover open), then shows the phases main would send: downloading 41 of 98 MB
   * (`update-progress`) and ready (`update-restart`). Then What's new for the running version, opened as the footer's
   * version does (`whatsnew`); Done must close it and leave "Unofficial · vX" in the footer.
   */
  async function updateFlow(theme: 'light' | 'dark'): Promise<void> {
    emit('system:navigate', { screen: 'today' })
    await sleep(150)
    const [maj, min] = __APP_VERSION__.split('.').map(Number)
    const next = `${maj}.${min + 1}.0`
    const notes = [
      { title: 'Update from inside Claudock', text: 'Update downloads the new version, swaps the app and restarts it. No more release page or npx command.', screen: null },
      { title: "What's new, after every update", text: 'This sheet. Open it again from the version in the folder menu.', screen: null },
      { title: 'Auto delete listens again', text: 'In Storage, its switch turns off, and a new age sticks, without a run first.', screen: 'storage' as ScreenId }
    ]
    emit('system:update', await showUpdateForShot(next, notes, 98_400_000))
    await waitFor(`document.querySelector('.update-trigger')`, 'the header offering the update')
    await js(`document.querySelector('.update-trigger').click()`)
    await waitFor(`document.querySelectorAll('.update-pop__list li').length === 3 && document.querySelector('.update-pop small')?.textContent === '98 MB'`, 'the popover with three highlights and the size')
    await shoot(theme, 'update-pop')
    await js(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`)
    showStatusForShot({ phase: 'downloading', version: next, received: 41_200_000, total: 98_400_000 })
    await waitFor(`document.querySelector('.update-prog')?.textContent.includes('41 / 98 MB')`, 'the progress bar at 41 of 98 MB')
    await sleep(300) // the bar's width transition
    await shoot(theme, 'update-progress')
    showStatusForShot({ phase: 'ready', version: next })
    await waitFor(`document.querySelector('.update-trigger')?.textContent.includes('Restart to update')`, 'Restart to update')
    await shoot(theme, 'update-restart')
    showStatusForShot({ phase: 'idle' })
    clearUpdateForShot()
    emit('system:update', null)
    await waitFor(`!document.querySelector('.update')`, 'the plain header')
    await cacheNotes(__APP_VERSION__, `https://github.com/behkha/claudock/releases/tag/v${__APP_VERSION__}`, notes)
    await js(`document.querySelector('.titlebar__profile').click()`)
    await waitFor(`document.querySelector('.profile-menu__version')?.textContent.endsWith('v${__APP_VERSION__}')`, 'the version in the folder menu')
    await js(`document.querySelector('.profile-menu__version').click()`)
    await waitFor(`document.querySelectorAll('dialog[open] .whatsnew__note').length === 3 && document.querySelector('dialog[open] .whatsnew__link')?.textContent === 'Open Storage'`, "What's new with three notes")
    await shoot(theme, 'whatsnew')
    await click('Done', `document.querySelector('dialog[open]')`)
    await waitFor(`!document.querySelector('dialog[open]') && !document.querySelector('.profile-menu')`, "What's new closed")
  }

  async function diskFlow(theme: 'light' | 'dark'): Promise<void> {
    if (process.env.CLAUDOCK_READONLY === '1' || !configDir().includes(`${path.sep}.shots${path.sep}.tmp-`)) return
    await sweepNow()
    emit('system:navigate', { screen: 'storage' })
    await sleep(150)
    await waitFor(`document.querySelector('.ledger__finder') && document.querySelector('.ages__q')`, 'the ledger with the Finder sum and the age card')
    await js(`document.querySelector('.ledger__more').click()`)
    await waitFor(`document.querySelectorAll('.ledger__tile').length >= 4`, 'the breakdown tiles')
    await shoot(theme, 'storage-ledger')
    const card = await js<string>(`document.querySelector('.ages__q').textContent`)
    const m = /untouched for (\d+) days: ([\d,]+) session/.exec(card)
    if (!m) throw new Error(`disk-cost: the age card reads "${card}"`)
    const days = Number(m[1])
    const count = Number(m[2].replace(/,/g, ''))

    await click('See them', `document.querySelector('.ages')`)
    await waitFor(`[...document.querySelectorAll('.chip')].some((c) => c.textContent.startsWith('Older than ${days} days'))`, 'the Sessions age chip')
    await waitFor(`document.querySelectorAll('.ldl__list .list-row').length > 0`, 'the older sessions')
    const shown = await js<number>(`document.querySelectorAll('.ldl__list .list-row').length`)
    const chip = await js<string>(`[...document.querySelectorAll('.chip')].find((c) => c.textContent.startsWith('Older than')).textContent`)
    if (!chip.endsWith(` ${count}`)) throw new Error(`disk-cost: the card counts ${count}, the Sessions chip reads "${chip}"`)
    if (count <= 20 && shown !== count) throw new Error(`disk-cost: the card counts ${count}, Sessions lists ${shown}`)
    await shoot(theme, 'archive-older')

    emit('system:navigate', { screen: 'storage' })
    await sleep(150)
    await waitFor(`document.querySelector('.ages__q')`, 'the age card again')
    await click(`Move ${count} to Trash`, `document.querySelector('.ages')`)
    await waitFor(`document.querySelector('dialog[open]')`, 'the confirm dialog')
    await shoot(theme, 'storage-trash')
    if (theme === 'light') {
      await click('Cancel', `document.querySelector('dialog[open]')`)
      await waitFor(`!document.querySelector('dialog[open]')`, 'the dialog closed')
      await autoFlow(theme)
      return
    }

    const cutoff = Date.now() - days * 86_400_000
    const going = (await archiveList()).sessions.filter((r) => r.mtimeMs <= cutoff)
    if (going.length !== count) throw new Error(`disk-cost: the card counts ${count}, the archive ${going.length}`)
    await click('Move to Trash', `document.querySelector('dialog[open]')`)
    await waitFor(`!document.querySelector('dialog[open]')`, 'the sessions moved')
    const root = archiveRootOf(configDir())
    for (const r of going) {
      for (const base of [configDir(), root]) {
        const left = [path.join(base, 'projects', r.projectId, `${r.id}.jsonl`), path.join(base, 'projects', r.projectId, r.id)]
        for (const f of left) if (await fsp.lstat(f).catch(() => null)) throw new Error(`disk-cost: ${path.relative(base, f)} is still there`)
      }
    }
    const after = new Set((await archiveList()).sessions.map((r) => r.key))
    if (going.some((r) => after.has(r.key))) throw new Error('disk-cost: a moved session is still listed')
    await waitFor(`!document.querySelector('.toast')`, 'the toast gone')
    await autoFlow(theme)
  }

  /**
   * Auto delete, the row under the age card. Light: the row off (shot `storage-auto-off`) and the dialog turning it on
   * asks (`storage-auto-confirm`), cancelled. Dark (after the age card moved everything old): three sessions made 120
   * days old and one 60, the switch turned on at 90 days must name exactly three, move exactly those now (both Claude
   * Code's files and the archive's) and keep the 60-day one (`storage-auto-on`); then one more made 100 days old goes in a
   * forced run (the 24 h gate bypassed, screenshot mode only) and the last-run line counts it (`storage-auto-run`, and
   * `storage-auto-on` again in light).
   */
  async function autoFlow(theme: 'light' | 'dark'): Promise<void> {
    const sw = `document.querySelector('.ages__auto [role=switch]')`
    const into = (): Promise<unknown> => js(`document.querySelector('.ages__auto').scrollIntoView({ block: 'center' })`)
    if (theme === 'light') {
      await waitFor(`${sw}?.getAttribute('aria-checked') === 'false'`, 'the auto delete switch, off')
      if (await js<boolean>(`!!document.querySelector('.ages__last')`)) throw new Error('auto delete: a last run is shown before any run')
      await into()
      await shoot(theme, 'storage-auto-off')
      await js(`${sw}.click()`)
      await waitFor(`document.querySelector('dialog[open]')`, 'the auto delete dialog')
      if ((await js<string>(`${sw}.getAttribute('aria-checked')`)) !== 'false') throw new Error('auto delete: the switch shows on before the dialog is confirmed')
      await shoot(theme, 'storage-auto-confirm')
      await click('Cancel', `document.querySelector('dialog[open]')`)
      await waitFor(`!document.querySelector('dialog[open]') && ${sw}.getAttribute('aria-checked') === 'false'`, 'the switch still off')
      return
    }
    const DAY = 86_400_000
    const live = (r: { projectId: string; id: string }): string => path.join(configDir(), 'projects', r.projectId, `${r.id}.jsonl`)
    // the oldest live sessions (later flows read the newest)
    const rows = (await archiveList()).sessions.filter((r) => !r.archived).reverse()
    if (rows.length < 8) throw new Error(`auto delete: only ${rows.length} live sessions left to age`)
    const [a, b, c, young, later] = rows
    const age = async (r: { projectId: string; id: string }, days: number): Promise<void> => {
      const t = new Date(Date.now() - days * DAY)
      await fsp.utimes(live(r), t, t)
    }
    for (const r of [a, b, c]) await age(r, 120)
    await age(young, 60)
    await sweepNow()
    await click('Measure again')
    await waitFor(`${sw}?.getAttribute('aria-checked') === 'false' && document.querySelector('.ages__q')`, 'the auto delete switch with old sessions')
    await into()
    await shoot(theme, 'storage-auto-off')

    await js(`${sw}.click()`)
    await waitFor(`document.querySelector('dialog[open]')`, 'the auto delete dialog')
    const said = await js<string>(`document.querySelector('dialog[open]').textContent`)
    if (!said.includes('3 sessions untouched for 90 days')) throw new Error(`auto delete: the dialog reads "${said}"`)
    await shoot(theme, 'storage-auto-confirm')
    await click('Turn on', `document.querySelector('dialog[open]')`)
    await waitFor(`!document.querySelector('dialog[open]') && document.querySelector('.ages__last')?.textContent.includes(': 3 sessions,')`, 'the last run: 3 sessions')
    const root = archiveRootOf(configDir())
    const gone = async (r: { projectId: string; id: string }): Promise<boolean> => {
      for (const base of [configDir(), root]) {
        for (const f of [path.join(base, 'projects', r.projectId, `${r.id}.jsonl`), path.join(base, 'projects', r.projectId, r.id)]) {
          if (await fsp.lstat(f).catch(() => null)) return false
        }
      }
      return true
    }
    for (const r of [a, b, c]) if (!(await gone(r))) throw new Error(`auto delete: ${r.key} is still there`)
    if (!(await fsp.lstat(live(young)).catch(() => null))) throw new Error('auto delete: a session 60 days old went at 90 days')
    await waitFor(`!document.querySelector('.toast')`, 'no toast')
    await into()
    await shoot(theme, 'storage-auto-on')

    // the daily run, forced: it ran a moment ago, so only screenshot mode may run it again now
    await age(later, 100)
    await sweepNow()
    await click('Measure again')
    await waitFor(`document.querySelector('.ages__q')?.textContent.includes('30 days: 2 sessions')`, 'the age card counting the 60- and 100-day sessions')
    await autoDeleteNow()
    // Storage counts again by itself after the run
    await waitFor(
      `document.querySelector('.ages__last')?.textContent.includes(': 1 session,') && document.querySelector('.ages__q')?.textContent.includes('30 days: 1 session')`,
      'the last run: 1 session, and the age card counted again'
    )
    if (!(await gone(later))) throw new Error(`auto delete: ${later.key} is still there after the forced run`)
    if (!(await fsp.lstat(live(young)).catch(() => null))) throw new Error('auto delete: the forced run took a session 60 days old')
    const listed = new Set((await archiveList()).sessions.map((r) => r.key))
    if ([a, b, c, later].some((r) => listed.has(r.key))) throw new Error('auto delete: a moved session is still listed')
    await into()
    await shoot(theme, 'storage-auto-run')
    await setTheme('light', false)
    await sleep(300)
    await into()
    await shoot('light', 'storage-auto-on')
    await setTheme('dark', false)
    await sleep(300)

    // the switch turns off and the age changes, on and off, and each stays as picked (they used to snap back)
    const sel = `document.querySelector('.ages__auto select')`
    const pickAge = (d: number): Promise<unknown> =>
      js(`(() => { const s = ${sel}; Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, '${d}'); s.dispatchEvent(new Event('change', { bubbles: true })) })()`)
    const holds = async (on: boolean, days: number, what: string): Promise<void> => {
      await sleep(800)
      const now = await js<string>(`${sw}.getAttribute('aria-checked') + ' ' + ${sel}.value + ' ' + !!document.querySelector('dialog[open]')`)
      if (now !== `${on} ${days} false`) throw new Error(`auto delete: ${what} reads "${now}"`)
    }
    await js(`${sw}.click()`)
    await holds(false, 90, 'turned off')
    await pickAge(180)
    await holds(false, 180, '180 days while off')
    await js(`${sw}.click()`)
    await waitFor(`document.querySelector('dialog[open]')`, 'the dialog turning it on at 180 days')
    await click('Turn on', `document.querySelector('dialog[open]')`)
    await holds(true, 180, 'turned on at 180 days')
    await pickAge(365)
    await holds(true, 365, '365 days while on')
    await js(`${sw}.click()`)
    await holds(false, 365, 'turned off again')
  }

  /**
   * Context: the numbers come from the fixture's newest session; turn the github server and two skills off from their
   * switches (deniedMcpServers, skillOverrides user-invocable-only; release-notes had "on", which must come back),
   * open a row's counted text, shoot, turn them back on, and fail unless settings.json is byte for byte as before.
   */
  async function contextFlow(theme: 'light' | 'dark'): Promise<void> {
    if (process.env.CLAUDOCK_READONLY === '1' || !configDir().includes(`${path.sep}.shots${path.sep}.tmp-`)) return
    const settingsFile = path.join(configDir(), 'settings.json')
    const before = await fsp.readFile(settingsFile)
    const l = await listContext(true)
    const item = (id: string): (typeof l.items)[number] => {
      const i = l.items.find((x) => x.id === id)
      if (!i) throw new Error(`context: no ${id} row`)
      return i
    }
    const gh = item('mcp:github')
    if (gh.tools !== 28 || gh.measured !== 'session' || !gh.tokens) throw new Error(`context: github is not measured from the session (${JSON.stringify(gh)})`)
    if (item('mcp:docs-search').uses !== 2 || item('mcp:github').uses !== 0) throw new Error('context: MCP tool calls are not counted')
    if (item('mcp:claude.ai Linear').missing !== 'needs-auth') throw new Error('context: the connector that needs a login has a number')
    if (item('skill:release-notes').measured !== 'session' || item('skill:release-notes').uses !== 12) throw new Error('context: release-notes is not measured from the listing')
    if (item('skill:big-assets').on) throw new Error('context: a skill that is off counts')
    const memory = l.items.filter((i) => i.kind === 'memory').map((i) => i.name).sort()
    if (memory.join() !== 'CLAUDE.md,rules/git.md,rules/security.md') throw new Error(`context: the instruction files are ${memory.join()}`)
    if (l.tokens !== l.items.reduce((n, i) => n + (i.on && i.tokens ? i.tokens : 0), 0)) throw new Error('context: the total is not the sum of its rows')

    emit('system:navigate', { screen: 'context' })
    await sleep(150)
    const flip = async (name: string, on: boolean): Promise<void> => {
      const sw = `document.querySelector('[role=switch][aria-label=${JSON.stringify(`${name} in context`)}]')`
      await waitFor(`${sw} && !${sw}.disabled && ${sw}.getAttribute('aria-checked') === ${JSON.stringify(String(!on))}`, `the ${name} switch`)
      await js(`${sw}.click()`)
      await waitFor(`${sw}?.getAttribute('aria-checked') === ${JSON.stringify(String(on))} && !${sw}.disabled`, `${name} switched ${on ? 'on' : 'off'}`)
    }
    await flip('github', false)
    await flip('db-migrations', false)
    await flip('release-notes', false)
    const off = JSON.parse(await fsp.readFile(settingsFile, 'utf8')) as { deniedMcpServers?: unknown; skillOverrides?: Record<string, unknown> }
    if (JSON.stringify(off.deniedMcpServers) !== JSON.stringify([{ serverName: 'github' }])) throw new Error(`context: deniedMcpServers is ${JSON.stringify(off.deniedMcpServers)}`)
    for (const k of ['db-migrations', 'release-notes']) if (off.skillOverrides?.[k] !== 'user-invocable-only') throw new Error(`context: ${k} was not hidden from Claude with /name kept`)
    await js(`[...document.querySelectorAll('.ctx__name')].find((b) => b.querySelector('.ctx__label')?.textContent === 'docs-search')?.click()`)
    await waitFor(`document.querySelector('.ctx__text')?.textContent.includes('mcp__docs-search__search') && !document.querySelector('.toast')`, 'the counted text, no toast left')
    await shoot(theme, 'context-off')
    await js(`document.querySelector('.ctx__row--open .ctx__name')?.click()`)
    await flip('github', true)
    await flip('db-migrations', true)
    await flip('release-notes', true)
    if (!(await fsp.readFile(settingsFile)).equals(before)) throw new Error('context: settings.json is not byte for byte as before after switching back on')
    await waitFor(`!document.querySelector('.toast')`, 'the toasts gone')
  }

  /**
   * Shortcuts on the fixture copy's keybindings.json (Chat: External editor moved to ctrl+e, stash off, /compact on
   * meta+g, one unknown action on ctrl+q). Moves Newline to ctrl+n with recorded keys and Enter (`shortcuts-moved`) and
   * undoes it byte for byte; records the used ctrl+l (`shortcuts-conflict`) and replaces, leaving one action on it, then
   * undoes; records the reserved ctrl+c (`shortcuts-reserved`), which must leave the file alone; records the chord
   * ctrl+k ctrl+t for Toggle todos in Global (`shortcuts-chord`, "1 chord" on k) and walks into it (`shortcuts-chord-in`);
   * gives ctrl+b in Chat to /standup (`shortcuts-command`); resets Toggle todos, then all (`shortcuts-reset`), keeping
   * the unknown entry; shows the file broken (`shortcuts-broken`) and absent (`shortcuts-nofile`, nothing written until
   * a change, which writes $schema and $docs). A change to an existing file must leave a snapshot. The file ends byte
   * for byte as it began.
   */
  async function shortcutsFlow(theme: 'light' | 'dark'): Promise<void> {
    if (process.env.CLAUDOCK_READONLY === '1' || !configDir().includes(`${path.sep}.shots${path.sep}.tmp-`)) return
    const file = path.join(configDir(), 'keybindings.json')
    const before = await fsp.readFile(file)
    const read = async (): Promise<{ context: string; bindings: Record<string, string | null> }[]> =>
      (JSON.parse(await fsp.readFile(file, 'utf8')) as { bindings: { context: string; bindings: Record<string, string | null> }[] }).bindings
    const block = async (c: string): Promise<Record<string, string | null> | undefined> => (await read()).find((b) => b.context === c)?.bindings
    const same = async (what: string): Promise<void> => {
      if (!(await fsp.readFile(file)).equals(before)) throw new Error(`shortcuts: ${what}: the file is not byte for byte as before`)
    }
    const row = (name: string): string => `[...document.querySelectorAll('.sc-row')].find((r) => r.querySelector('.sc-row__name b')?.textContent === ${JSON.stringify(name)})`
    const keycap = async (name: string): Promise<void> => {
      await waitFor(`${row(name)}?.querySelector('.sc-keybtn:not(:disabled)')`, `the ${name} keycap`)
      await js(`${row(name)}.querySelector('.sc-keybtn').click()`)
      await waitFor(`document.querySelector('.sc-slot')`, 'the recording slot')
    }
    const press = (code: string, key: string, mods: { ctrl?: boolean } = {}): Promise<unknown> =>
      js(`window.dispatchEvent(new KeyboardEvent('keydown', { code: ${JSON.stringify(code)}, key: ${JSON.stringify(key)}, ctrlKey: ${!!mods.ctrl}, bubbles: true, cancelable: true }))`)
    const closeToasts = (): Promise<unknown> => js(`document.querySelectorAll('.toast__close').forEach((b) => b.click())`)
    const undo = async (): Promise<void> => {
      await waitFor(`[...document.querySelectorAll('.toast__action')].some((b) => b.textContent === 'Undo')`, 'Undo')
      await js(`[...document.querySelectorAll('.toast__action')].filter((b) => b.textContent === 'Undo').pop().click()`)
    }
    const chip = (name: string): Promise<unknown> => js(`[...document.querySelectorAll('.sc-chips .chip')].find((b) => b.firstChild?.textContent === ${JSON.stringify(name)})?.click()`)
    const ctrlOn = (): Promise<unknown> => js(`(() => { const b = [...document.querySelectorAll('.sc-key--mod')].find((k) => k.textContent === 'ctrl'); if (b && b.getAttribute('aria-pressed') !== 'true') b.click() })()`)
    const keyTitled = (t: string): string => `document.querySelector('.sc-key[title=${JSON.stringify(t)}]')`
    const reloadScreen = (): Promise<unknown> => js(`window.dispatchEvent(new Event('focus'))`)
    const snaps = (await listSnapshots()).length

    try {
      emit('system:navigate', { screen: 'shortcuts' })
      await sleep(150)
      await waitFor(`${keyTitled('ctrl+e')}?.classList.contains('sc-key--chg') && ${row('External editor')}`, 'the Chat board with ctrl held')
      if (await js<boolean>(`!${row('chat:quickOpen')}?.textContent.includes('Unknown action')`)) throw new Error('shortcuts: the unknown action has no row')
      // labels that do not fit their key (a word wider than the key, or more lines than it holds), for the report
      const clipped = await js<string[]>(`[...document.querySelectorAll('.sc-key span')].filter((e) => e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().bottom > e.parentElement.getBoundingClientRect().bottom - 2 || [...e.textContent.split(' ')].some((w) => { const r = document.createRange(); const t = document.createElement('span'); t.textContent = w; t.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;font:inherit;letter-spacing:inherit'; e.appendChild(t); const wide = t.getBoundingClientRect().width > e.clientWidth + 0.5; t.remove(); return wide })).map((e) => e.parentElement.title + '=' + e.textContent)`)
      console.log(`SHORTCUTS_CLIPPED ${theme} ${clipped.length ? clipped.join(', ') : 'none'} (key width ${await js<number>(`Math.round(document.querySelector('.sc-key[title="ctrl+q"]').getBoundingClientRect().width)`)} px)`)
      // two columns of actions, one under a 1000 px window
      const cols = await js<string>(`getComputedStyle(document.querySelector('.sc-two')).columnCount + ' ' + innerWidth`)
      if (cols.split(' ')[0] !== (Number(cols.split(' ')[1]) < 1000 ? '1' : '2')) throw new Error(`shortcuts: the list has ${cols} (columns, window width)`)

      // 2. move: Newline from ctrl+j to ctrl+n, then Undo
      await keycap('Newline')
      await press('KeyN', 'n', { ctrl: true })
      await press('Enter', 'Enter')
      await waitFor(`${row('Newline')}?.querySelector('.sc-dot')`, 'Newline changed')
      const moved = await block('Chat')
      if (moved?.['ctrl+j'] !== null || moved?.['ctrl+n'] !== 'chat:newline') throw new Error(`shortcuts: move wrote ${JSON.stringify(moved)}`)
      if ((await listSnapshots()).length <= snaps) throw new Error('shortcuts: a change left no snapshot in Backups')
      await shoot(theme, 'shortcuts-moved')
      await undo()
      await waitFor(`!${row('Newline')}?.querySelector('.sc-dot')`, 'Newline back')
      await same('undo of a move')
      await closeToasts()

      // 3. conflict: Newline onto ctrl+l (Clear input) -> Replace -> one action on ctrl+l
      await keycap('Newline')
      await press('KeyL', 'l', { ctrl: true })
      await press('Enter', 'Enter')
      await waitFor(`document.querySelector('.sc-notice') && ${keyTitled('ctrl+l')}?.classList.contains('sc-key--conf')`, 'the Replace notice')
      await same('a conflict before Replace')
      await js(`document.querySelector('.sc-notice').scrollIntoView({ block: 'center' })`)
      await shoot(theme, 'shortcuts-conflict')
      await click('Replace')
      await waitFor(`!document.querySelector('.sc-notice') && ${row('Newline')}?.querySelector('.sc-dot')`, 'the replace')
      const replaced = await block('Chat')
      const onL = Object.entries(replaced ?? {}).filter(([k, v]) => k === 'ctrl+l' && v)
      if (onL.length !== 1 || onL[0][1] !== 'chat:newline' || replaced?.['ctrl+j'] !== null) throw new Error(`shortcuts: replace wrote ${JSON.stringify(replaced)}`)
      await undo()
      await waitFor(`!${row('Newline')}?.querySelector('.sc-dot')`, 'Newline back after the replace')
      await same('undo of a replace')
      await closeToasts()

      // 4. reserved: ctrl+c is refused with its reason
      await keycap('Newline')
      await press('KeyC', 'c', { ctrl: true })
      await press('Enter', 'Enter')
      await waitFor(`document.querySelector('.sc-notice')?.textContent.includes('ctrl+c always interrupts')`, 'the reserved notice')
      await js(`document.querySelector('.sc-notice').scrollIntoView({ block: 'center' })`)
      await shoot(theme, 'shortcuts-reserved')
      await same('a reserved key')
      await click('Pick another')
      await click('Cancel')

      // 5. chord: Toggle todos in Global on ctrl+k ctrl+t
      await chip('Global')
      await waitFor(`${row('Toggle todos')}`, 'the Global list')
      await keycap('Toggle todos')
      await press('KeyK', 'k', { ctrl: true })
      await press('KeyT', 't', { ctrl: true })
      await press('Enter', 'Enter')
      await waitFor(`${row('Toggle todos')}?.querySelector('.sc-dot')`, 'the chord')
      const chord = await block('Global')
      if (chord?.['ctrl+t'] !== null || chord?.['ctrl+k ctrl+t'] !== 'app:toggleTodos') throw new Error(`shortcuts: the chord wrote ${JSON.stringify(chord)}`)
      await ctrlOn()
      await waitFor(`${keyTitled('ctrl+k')}?.textContent.endsWith('1 chord')`, '"1 chord" on k')
      await closeToasts()
      await shoot(theme, 'shortcuts-chord')
      await js(`${keyTitled('ctrl+k')}.click()`)
      await waitFor(`${keyTitled('ctrl+k t')}`, 'the chord layer')
      await ctrlOn()
      await waitFor(`${keyTitled('ctrl+k ctrl+t')}?.textContent.includes('Toggle todos')`, 'Toggle todos in the chord layer')
      await shoot(theme, 'shortcuts-chord-in')
      await click('Back')

      // 7. a slash command on ctrl+b in Chat
      await chip('Chat')
      await ctrlOn()
      await waitFor(`${keyTitled('ctrl+b')}?.classList.contains('sc-key--free')`, 'ctrl+b free in Chat')
      await js(`${keyTitled('ctrl+b')}.click()`)
      await waitFor(`[...document.querySelectorAll('.sc-insp select option')].some((o) => o.value === 'command:standup')`, 'the slash commands in Give it to…')
      await js(`(() => {
        const s = document.querySelector('.sc-insp select')
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'command:standup')
        s.dispatchEvent(new Event('change', { bubbles: true }))
      })()`)
      await waitFor(`${row('Run /standup')}`, 'the Run /standup row')
      if ((await block('Chat'))?.['ctrl+b'] !== 'command:standup') throw new Error('shortcuts: /standup was not written on ctrl+b')
      await closeToasts()
      await shoot(theme, 'shortcuts-command')

      // 6. reset Toggle todos, then all; the unknown entry stays
      await chip('Global')
      await waitFor(`${row('Toggle todos')}?.querySelector('[aria-label="Back to default"]')`, 'Toggle todos reset')
      await js(`${row('Toggle todos')}.querySelector('[aria-label="Back to default"]').click()`)
      await waitFor(`!${row('Toggle todos')}?.querySelector('.sc-dot')`, 'Toggle todos back')
      if (await block('Global')) throw new Error('shortcuts: an empty Global block was left')
      await click('Reset all 4')
      await waitFor(`![...document.querySelectorAll('.words__tools button')].some((b) => b.textContent.startsWith('Reset all'))`, 'everything back')
      const after = await read()
      if (JSON.stringify(after) !== JSON.stringify([{ context: 'Chat', bindings: { 'ctrl+q': 'chat:quickOpen' } }])) throw new Error(`shortcuts: reset all left ${JSON.stringify(after)}`)
      await chip('Chat')
      await closeToasts()
      await shoot(theme, 'shortcuts-reset')

      // 8. broken, then absent
      await fsp.writeFile(file, '{ "bindings": [ broken')
      await reloadScreen()
      await waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Open file')`, 'the broken state')
      await shoot(theme, 'shortcuts-broken')
      await fsp.rm(file)
      await reloadScreen()
      await waitFor(`${row('External editor')} && !document.querySelector('.sc-dot')`, 'the defaults with no file')
      await shoot(theme, 'shortcuts-nofile')
      await sleep(500)
      if (await fsp.stat(file).then(() => true, () => false)) throw new Error('shortcuts: a file was written with no change')
      await js(`${keyTitled('ctrl+b')}.click()`)
      await waitFor(`document.querySelector('.sc-insp select')`, 'Give it to…')
      await js(`(() => {
        const s = document.querySelector('.sc-insp select')
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'chat:stash')
        s.dispatchEvent(new Event('change', { bubbles: true }))
      })()`)
      await waitFor(`${row('Stash')}?.querySelector('.sc-dot')`, 'the first change')
      const first = JSON.parse(await fsp.readFile(file, 'utf8')) as Record<string, unknown>
      if (JSON.stringify(first) !== JSON.stringify({ $schema: 'https://www.schemastore.org/claude-code-keybindings.json', $docs: 'https://code.claude.com/docs/en/keybindings', bindings: [{ context: 'Chat', bindings: { 'ctrl+b': 'chat:stash' } }] }))
        throw new Error(`shortcuts: the first change wrote ${JSON.stringify(first)}`)
      await undo()
      await waitFor(`!document.querySelector('.sc-dot')`, 'the undo of the first change')
      if (await fsp.stat(file).then(() => true, () => false)) throw new Error('shortcuts: undo of the first change left a file')
      await closeToasts()
    } finally {
      await fsp.writeFile(file, before)
      await reloadScreen()
      await closeToasts()
    }
  }

  /**
   * Shortcuts › Desktop app on the pretend Claude data root in the temp HOME (src/main/demo/desktopFixture.ts: personal,
   * closed and tab-indented; work, running, with an invented MCP token; Default, custom keys off). Switches to Desktop
   * app (`shortcuts-desktop`: cmd layer, grouped list, Anywhere on the Mac first), moves Toggle terminal to cmd+e in
   * personal (written at once, tab indent kept, a snapshot, Undo puts the file back byte for byte), the same in work
   * while its Claude runs (file untouched, the bar counts 1: `shortcuts-desktop-pending`; written once its Claude is
   * seen closed, the token never in full in the snapshot), Discard, Turn off (null) and Back to default, a taken key
   * (`shortcuts-desktop-clash`, Replace turns the other off), a key without cmd or ctrl and a kept key refused
   * (`shortcuts-desktop-refused`), Default read only (`shortcuts-desktop-readonly`), a broken file
   * (`shortcuts-desktop-broken`), Quick Entry and Voice changed (`shortcuts-desktop-macwide`), one folder (no picker)
   * and none (no switch). Every file ends byte for byte as it began.
   */
  async function shortcutsDesktopFlow(theme: 'light' | 'dark'): Promise<void> {
    if (process.platform !== 'darwin' || process.env.CLAUDOCK_READONLY === '1' || !configDir().includes(`${path.sep}.shots${path.sep}.tmp-`)) return
    const root = path.join(os.homedir(), 'Library', 'Application Support', 'Claude')
    if (!root.includes(`${path.sep}.shots${path.sep}.tmp-`)) throw new Error('shortcuts-desktop: HOME is not the temp one')
    const personal = path.join(root, 'personal')
    const work = path.join(root, 'work')
    const cfg = (d: string): string => path.join(d, 'claude_desktop_config.json')
    const running = path.join(work, '.claudock-running')
    const before = new Map<string, Buffer>()
    for (const d of [root, personal, work]) before.set(d, await fsp.readFile(cfg(d)))
    const same = async (d: string, what: string): Promise<void> => {
      if (!(await fsp.readFile(cfg(d))).equals(before.get(d) as Buffer)) throw new Error(`shortcuts-desktop: ${what}: ${path.basename(d)} is not byte for byte as before`)
    }
    const custom = async (d: string): Promise<Record<string, unknown> | undefined> =>
      (JSON.parse(await fsp.readFile(cfg(d), 'utf8')) as { preferences?: { epitaxyPrefs?: { customShortcuts?: Record<string, unknown> } } }).preferences?.epitaxyPrefs?.customShortcuts
    const prefOf = async (d: string, k: string): Promise<unknown> => (JSON.parse(await fsp.readFile(cfg(d), 'utf8')) as { preferences?: Record<string, unknown> }).preferences?.[k]
    const row = (id: string): string => `document.querySelector('.sc-row[data-id=${JSON.stringify(id)}]')`
    const keyTitled = (t: string): string => `document.querySelector('.sc-key[title=${JSON.stringify(t)}]')`
    const press = (code: string, key: string, mods: { meta?: boolean; alt?: boolean; ctrl?: boolean; shift?: boolean } = {}): Promise<unknown> =>
      js(
        `window.dispatchEvent(new KeyboardEvent('keydown', { code: ${JSON.stringify(code)}, key: ${JSON.stringify(key)}, metaKey: ${!!mods.meta}, altKey: ${!!mods.alt}, ctrlKey: ${!!mods.ctrl}, shiftKey: ${!!mods.shift}, bubbles: true, cancelable: true }))`
      )
    const keycap = async (id: string): Promise<void> => {
      await waitFor(`${row(id)}?.querySelector('.sc-keybtn:not(:disabled), .sc-nokey:not(:disabled)')`, `the ${id} keycap`)
      await js(`${row(id)}.querySelector('.sc-keybtn, .sc-nokey').click()`)
      await waitFor(`document.querySelector('.sc-slot')`, 'the recording slot')
    }
    const closeToasts = (): Promise<unknown> => js(`document.querySelectorAll('.toast__close').forEach((b) => b.click())`)
    const undo = async (): Promise<void> => {
      await waitFor(`[...document.querySelectorAll('.toast__action')].some((b) => b.textContent === 'Undo')`, 'Undo')
      await js(`[...document.querySelectorAll('.toast__action')].filter((b) => b.textContent === 'Undo').pop().click()`)
    }
    const reloadScreen = (): Promise<unknown> => js(`window.dispatchEvent(new Event('focus'))`)
    const pickFolder = async (name: string): Promise<void> => {
      await waitFor(`[...document.querySelectorAll('.sc-folder select option')].some((o) => o.textContent === ${JSON.stringify(name)})`, `the folder ${name}`)
      await js(`(() => {
        const s = document.querySelector('.sc-folder select')
        const v = [...s.options].find((o) => o.textContent === ${JSON.stringify(name)}).value
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, v)
        s.dispatchEvent(new Event('change', { bubbles: true }))
      })()`)
      await waitFor(`[...document.querySelectorAll('.sc-folder select option')].find((o) => o.selected)?.textContent === ${JSON.stringify(name)} && !document.querySelector('.sc-slot')`, `${name} open`)
      await sleep(300)
    }
    const toDesktop = async (): Promise<void> => {
      emit('system:navigate', { screen: 'shortcuts' })
      await sleep(150)
      await waitFor(`[...document.querySelectorAll('[role=radiogroup][aria-label="App"] [role=radio]')].some((b) => b.textContent === 'Desktop app')`, 'the app switch')
      await js(`[...document.querySelectorAll('[role=radiogroup][aria-label="App"] [role=radio]')].find((b) => b.textContent === 'Desktop app').click()`)
      await waitFor(`document.querySelector('.sc-grp')`, 'the desktop list')
    }
    const outsideSnaps = async (): Promise<number> => (await listOutsideSnapshots()).length
    const moved: string[] = []

    try {
      await toDesktop()
      await pickFolder('personal')
      // 1. the cmd layer with real defaults, the shift layer, the list in groups with the Mac-wide one first
      await waitFor(`${keyTitled('cmd+b')}?.classList.contains('sc-key--used') && ${keyTitled('cmd+b')}.textContent.includes('Toggle sidebar')`, 'cmd+b Toggle sidebar')
      if (!(await js<boolean>(`${keyTitled('cmd+q')}?.classList.contains('sc-key--locked')`))) throw new Error('shortcuts-desktop: cmd+q is not kept')
      const groups = await js<string[]>(`[...document.querySelectorAll('.sc-grp > header h2')].map((h) => h.textContent)`)
      if (groups[0] !== 'Anywhere on the Mac' || !groups.includes('General') || !groups.includes('Composer')) throw new Error(`shortcuts-desktop: groups ${groups.join(', ')}`)
      if (await js<boolean>(`!!document.querySelector('.sc-chips')`)) throw new Error('shortcuts-desktop: place chips on the desktop side')
      await js(`[...document.querySelectorAll('.sc-key--mod')].find((k) => k.textContent === 'shift').click()`)
      await waitFor(`${keyTitled('shift+cmd+d')}?.textContent.includes('Toggle changes')`, 'the shift+cmd layer')
      await js(`[...document.querySelectorAll('.sc-key--mod')].find((k) => k.textContent === 'shift').click()`)
      await waitFor(`${keyTitled('cmd+b')}`, 'back on the cmd layer')
      await shoot(theme, 'shortcuts-desktop')

      // 2. Claude closed: written at once, tab indent kept, a snapshot, Undo back byte for byte
      let snaps = await outsideSnaps()
      await keycap('toggle_terminal_pane')
      await press('KeyE', 'e', { meta: true })
      await waitFor(`${row('toggle_terminal_pane')}?.querySelector('.sc-dot')`, 'Toggle terminal changed')
      const text = await fsp.readFile(cfg(personal), 'utf8')
      if ((await custom(personal))?.toggle_terminal_pane !== 'cmd+e' || !text.includes('\n\t"preferences"') || JSON.parse(text).preferences.menuBarEnabled !== false)
        throw new Error(`shortcuts-desktop: the personal write is ${text}`)
      if ((await outsideSnaps()) <= snaps) throw new Error('shortcuts-desktop: a write left no snapshot')
      moved.push(`personal after move: ${JSON.stringify(await custom(personal))}`)
      await undo()
      await waitFor(`!${row('toggle_terminal_pane')}?.querySelector('.sc-dot')`, 'Toggle terminal back')
      await same(personal, 'undo of a move')
      await closeToasts()

      // 3. Claude running: nothing written, the change waits and shows; written once that Claude is seen closed
      await pickFolder('work')
      await keycap('toggle_terminal_pane')
      await press('KeyE', 'e', { meta: true })
      await waitFor(`document.querySelector('.sc-pend')?.textContent.includes('1 change waits for Claude to close') && ${keyTitled('cmd+e')}?.classList.contains('sc-key--chg')`, 'the pending bar')
      await same(work, 'a change while Claude runs')
      await closeToasts()
      await shoot(theme, 'shortcuts-desktop-pending')
      snaps = await outsideSnaps()
      await fsp.rm(running)
      await reloadScreen()
      await waitFor(`!document.querySelector('.sc-pend')`, 'the bar gone after Claude closed')
      const w = await custom(work)
      if (w?.toggle_terminal_pane !== 'cmd+e' || w?.toggle_side_chat !== null || w?.future_action !== 'ctrl+cmd+u') throw new Error(`shortcuts-desktop: the waiting write is ${JSON.stringify(w)}`)
      const wrote = JSON.parse(await fsp.readFile(cfg(work), 'utf8')) as Record<string, unknown>
      if (JSON.stringify(wrote.mcpServers) !== JSON.stringify(JSON.parse(before.get(work)!.toString()).mcpServers)) throw new Error('shortcuts-desktop: mcpServers changed')
      moved.push(`work after Claude closed: ${JSON.stringify(w)}`)
      const snap = (await listOutsideSnapshots()).slice(0, (await outsideSnaps()) - snaps).find((s) => s.files.includes('claude_desktop_config.json'))
      if (!snap) throw new Error('shortcuts-desktop: the waiting write left no snapshot')
      if ((await fsp.readFile(await snapshotFilePath(snap.id, 'claude_desktop_config.json'), 'utf8')).includes(DESKTOP_FAKE_SECRET)) throw new Error('shortcuts-desktop: the snapshot holds the token in full')
      // 4. Back to default removes the entry; Turn off writes null; Discard drops what waits
      await js(`${row('toggle_terminal_pane')}.querySelector('[aria-label="Back to default"]').click()`)
      await waitFor(`!${row('toggle_terminal_pane')}?.querySelector('.sc-dot')`, 'Toggle terminal back to default')
      if ('toggle_terminal_pane' in ((await custom(work)) ?? {})) throw new Error('shortcuts-desktop: Back to default left the entry')
      await closeToasts()
      await js(`${keyTitled('cmd+b')}.click()`)
      await click('Turn off')
      await waitFor(`${row('toggle_sidebar')}?.querySelector('.sc-nokey')`, 'Toggle sidebar off')
      if ((await custom(work))?.toggle_sidebar !== null) throw new Error('shortcuts-desktop: Turn off did not write null')
      await undo()
      await waitFor(`!${row('toggle_sidebar')}?.querySelector('.sc-nokey')`, 'Toggle sidebar back')
      await closeToasts()
      await same(work, 'back to default and undo of turn off')
      await fsp.writeFile(running, '')
      await reloadScreen()
      await js(`${keyTitled('cmd+b')}.click()`)
      await click('Turn off')
      await waitFor(`document.querySelector('.sc-pend')`, 'a change waiting')
      await click('Discard')
      await waitFor(`!document.querySelector('.sc-pend') && !${row('toggle_sidebar')}?.querySelector('.sc-nokey')`, 'Discard')
      await closeToasts()
      await same(work, 'Discard')

      // 5. a taken key asks Replace or Cancel; keys Claude drops are refused with the reason
      await fsp.rm(running)
      await pickFolder('personal')
      await keycap('toggle_terminal_pane')
      await press('KeyB', 'b', { meta: true })
      await waitFor(`${row('toggle_terminal_pane')}?.querySelector('.sc-notice')?.textContent.includes('Toggle sidebar') && ${keyTitled('cmd+b')}?.classList.contains('sc-key--conf')`, 'the Replace notice')
      await same(personal, 'a clash before Replace')
      await js(`document.querySelector('.sc-notice').scrollIntoView({ block: 'center' })`)
      await shoot(theme, 'shortcuts-desktop-clash')
      await click('Replace')
      await waitFor(`!document.querySelector('.sc-notice') && ${row('toggle_terminal_pane')}?.querySelector('.sc-dot')`, 'the replace')
      const rep = await custom(personal)
      if (rep?.toggle_terminal_pane !== 'cmd+b' || rep?.toggle_sidebar !== null) throw new Error(`shortcuts-desktop: Replace wrote ${JSON.stringify(rep)}`)
      await undo()
      await waitFor(`!${row('toggle_terminal_pane')}?.querySelector('.sc-dot')`, 'undo of the replace')
      await same(personal, 'undo of a replace')
      await closeToasts()
      await keycap('toggle_terminal_pane')
      await press('KeyK', 'k', { alt: true })
      await waitFor(`document.querySelector('.sc-notice')?.textContent.includes('Claude only takes keys with cmd or ctrl.')`, 'the refused key')
      await js(`document.querySelector('.sc-notice').scrollIntoView({ block: 'center' })`)
      await shoot(theme, 'shortcuts-desktop-refused')
      await click('Pick another')
      await press('KeyQ', 'q', { meta: true })
      await waitFor(`document.querySelector('.sc-notice')?.textContent.includes('Quit. Claude does not let this key change.')`, 'the kept key')
      await click('Pick another')
      await click('Cancel')
      await same(personal, 'refused keys')

      // 8. Quick Entry and Voice
      await keycap('quickEntryDictationShortcut')
      await js(`[...${row('quickEntryDictationShortcut')}.querySelectorAll('button')].find((b) => b.textContent === 'caps').click()`)
      await waitFor(`${row('quickEntryDictationShortcut')}?.querySelector('.sc-dot')`, 'Voice on caps')
      if ((await prefOf(personal, 'quickEntryDictationShortcut')) !== 'capslock') throw new Error('shortcuts-desktop: Voice was not written')
      await closeToasts()
      await keycap('quickEntryShortcut')
      await press('Space', ' ', { ctrl: true, shift: true })
      await waitFor(`${row('quickEntryShortcut')}?.querySelector('.sc-dot')`, 'Quick Entry on a key')
      if (JSON.stringify(await prefOf(personal, 'quickEntryShortcut')) !== JSON.stringify({ accelerator: 'Control+Shift+Space' })) throw new Error(`shortcuts-desktop: Quick Entry wrote ${JSON.stringify(await prefOf(personal, 'quickEntryShortcut'))}`)
      moved.push(`personal Mac-wide: ${JSON.stringify({ quickEntryShortcut: await prefOf(personal, 'quickEntryShortcut'), quickEntryDictationShortcut: await prefOf(personal, 'quickEntryDictationShortcut') })}`)
      await closeToasts()
      await js(`${row('quickEntryShortcut')}.scrollIntoView({ block: 'center' })`)
      await shoot(theme, 'shortcuts-desktop-macwide')
      await click('Reset all 2')
      await waitFor(`!${row('quickEntryShortcut')}?.querySelector('.sc-dot') && !${row('quickEntryDictationShortcut')}?.querySelector('.sc-dot')`, 'Mac-wide keys back')
      await closeToasts()
      await same(personal, 'Mac-wide keys reset')

      // 7. read only, then broken
      await pickFolder('Default')
      await waitFor(`document.querySelector('.sc-insp')?.textContent.includes('Claude has custom keys off in this folder.') && !document.querySelector('.sc-grp .sc-keybtn[data-x], .sc-grp:not([aria-label="Anywhere on the Mac"]) .sc-keybtn')`, 'the read-only board')
      await js(`window.scrollTo(0, 0)`)
      await shoot(theme, 'shortcuts-desktop-readonly')
      await pickFolder('personal')
      await fsp.writeFile(cfg(personal), '{ "preferences": { broken')
      await reloadScreen()
      await waitFor(`[...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Show in Finder')`, 'the broken state')
      await shoot(theme, 'shortcuts-desktop-broken')
      await fsp.writeFile(cfg(personal), before.get(personal) as Buffer)

      // 6. one folder: no picker; none: no switch
      const aside = path.join(os.homedir(), 'aside')
      await fsp.mkdir(aside, { recursive: true })
      await fsp.rename(cfg(personal), path.join(aside, 'personal.json'))
      await fsp.rename(cfg(root), path.join(aside, 'root.json'))
      try {
        emit('system:navigate', { screen: 'today' })
        await sleep(150)
        await toDesktop()
        await waitFor(`!document.querySelector('.sc-folder') && document.querySelector('.sc-grp')`, 'one folder, no picker')
        await fsp.rename(cfg(work), path.join(aside, 'work.json'))
        emit('system:navigate', { screen: 'today' })
        await sleep(150)
        emit('system:navigate', { screen: 'shortcuts' })
        await waitFor(`document.querySelector('.sc-board') && !document.querySelector('[role=radiogroup][aria-label="App"]')`, 'no folder, no switch')
      } finally {
        for (const [d, n] of [[personal, 'personal'], [root, 'root'], [work, 'work']] as const) await fsp.rename(path.join(aside, `${n}.json`), cfg(d)).catch(() => undefined)
        await fsp.rmdir(aside).catch(() => undefined)
      }
      console.log(`SHORTCUTS_DESKTOP ${theme} ${moved.join(' | ')}`)
    } finally {
      for (const [d, b] of before) await fsp.writeFile(cfg(d), b)
      await fsp.writeFile(running, '')
      await closeToasts().catch(() => undefined)
      emit('system:navigate', { screen: 'today' })
      await sleep(150)
    }
    for (const d of [root, personal, work]) await same(d, 'the end')
  }

  /**
   * The saved-rules check, on the fixture's projects (HOME/shop-api, whose settings.local.json git ignores, HOME/docs-site,
   * where it is tracked, and Team mode's acme-web): Permissions › Projects on "To check" with the six rules that hold an
   * invented secret, each covered (`permissions-projects`), "Runs any script" (`permissions-broad`), "All"
   * (`permissions-all`), the sheet of a flagged rule in the ignored file (`permissions-sheet`) and in the tracked one
   * (`permissions-sheet-tracked`), and no project with rules (`permissions-empty`). Remove rule must take exactly its own
   * line out of the file and leave a snapshot that holds no secret in full, which Backups names by the file's real path,
   * shows with the token covered (`backups-rule`) and restores byte for byte except that the removed token comes back
   * covered (the file's other secrets stay in full); Not a secret must keep the rule's id only and leave the file alone, and
   * Undo flags it again. Fails if a fixture secret reaches the window, in the rows the main process sends or in the page's text.
   */
  async function rulesFlow(theme: 'light' | 'dark'): Promise<void> {
    if (process.env.CLAUDOCK_READONLY === '1' || !configDir().includes(`${path.sep}.shots${path.sep}.tmp-`)) return
    const SECRETS = /FAKEfake0000|fake-db-pass|fake-key-0000|fake0000bearer|fake-pass-do-not-use|fake-netlify-token/
    const t = await projectRules()
    if (t.toCheck !== 6 || t.broad !== 4 || t.total !== 24 || t.unreadable !== 0) throw new Error(`rules: counted ${JSON.stringify({ toCheck: t.toCheck, broad: t.broad, total: t.total, unreadable: t.unreadable })}`)
    if (SECRETS.test(JSON.stringify(t))) throw new Error('rules: a fixture secret is in the rows sent to the window')
    const gitOf = (project: string, file: string): string | null | undefined => t.rules.find((r) => r.projectName === project && r.file === file)?.git
    if (gitOf('docs-site', 'settings.local.json') !== 'tracked' || gitOf('shop-api', 'settings.local.json') !== 'ignored') {
      throw new Error(`rules: git says ${gitOf('docs-site', 'settings.local.json')} for docs-site and ${gitOf('shop-api', 'settings.local.json')} for shop-api`)
    }
    const rows = `document.querySelectorAll('.pm-prow').length`
    const chip = (label: string): string => `[...document.querySelectorAll('.pm-filters .chip')].find((c) => c.firstChild.textContent === ${JSON.stringify(label)})`
    const dialog = `document.querySelector('dialog[open]')`
    emit('system:navigate', { screen: 'permissions', id: 'projects' })
    await waitFor(`${chip('To check')}?.getAttribute('aria-pressed') === 'true' && ${chip('To check')}.textContent === 'To check6' && ${rows} === 6 && document.querySelectorAll('.pm-dot').length === 6`, 'Projects on To check with six flagged rules')
    if (await js<boolean>(`${SECRETS}.test(document.body.innerText)`)) throw new Error('rules: a fixture secret is on the page')
    await shoot(theme, 'permissions-projects')
    await js(`${chip('Runs any script')}.click()`)
    await waitFor(`${rows} === 4 && !document.querySelector('.pm-dot')`, 'the four rules that run any script')
    await shoot(theme, 'permissions-broad')
    await js(`${chip('All')}.click()`)
    await waitFor(`${rows} === 24 && ${chip('All')}.textContent === 'All24'`, 'all 24 rules')
    if (await js<boolean>(`${SECRETS}.test(document.body.innerText)`)) throw new Error('rules: a fixture secret is on the page')
    await shoot(theme, 'permissions-all')
    const open = (start: string): Promise<void> => js(`[...document.querySelectorAll('.pm-prow__open')].find((b) => b.textContent.startsWith(${JSON.stringify(start)})).click()`)
    await open('Bash(API_TOKEN=ghp_')
    await waitFor(`${dialog}?.querySelector('.dialog__title')?.textContent === 'This rule holds a secret' && ${dialog}.textContent.includes('shop-api · .claude/settings.local.json') && ${dialog}.textContent.includes(' · ignored by git')`, 'the sheet of the rule in the ignored file')
    await shoot(theme, 'permissions-sheet')
    await js(`${dialog}.dispatchEvent(new Event('cancel', { cancelable: true }))`)
    await waitFor(`!${dialog}`, 'the sheet closed')
    await open('Bash(NETLIFY_AUTH_TOKEN=')
    await waitFor(`${dialog}?.textContent.includes('docs-site · .claude/settings.local.json') && ${dialog}.textContent.includes(' · tracked by git')`, 'the sheet of the rule in the tracked file')
    await shoot(theme, 'permissions-sheet-tracked')
    await js(`${dialog}.dispatchEvent(new Event('cancel', { cancelable: true }))`)
    await waitFor(`!${dialog}`, 'the sheet closed')

    // Remove rule: exactly that line leaves the file, a snapshot is kept, and Backups puts the file back byte for byte
    const ruleFile = path.join(os.homedir(), 'shop-api', '.claude', 'settings.local.json')
    const fileBefore = await fsp.readFile(ruleFile, 'utf8')
    const line = fileBefore.split('\n').find((l) => l.includes('API_TOKEN=ghp_'))
    if (!line) throw new Error('rules: the fixture rule with a token is not in the file')
    await open('Bash(API_TOKEN=ghp_')
    await click('Remove rule', dialog)
    await waitFor(`!${dialog} && ${chip('To check')}.textContent === 'To check5' && ${rows} === 23`, 'the rule removed')
    if ((await fsp.readFile(ruleFile, 'utf8')) !== fileBefore.replace(`${line}\n`, '')) throw new Error('rules: Remove rule changed more than its own line')
    // the snapshot it took holds the file with every secret covered: no fixture secret anywhere in Claudock's snapshots
    const snapshots = path.join(userDataDir(), 'snapshots')
    for (const rel of await fsp.readdir(snapshots, { recursive: true })) {
      const abs = path.join(snapshots, String(rel))
      if ((await fsp.stat(abs)).isFile() && SECRETS.test(await fsp.readFile(abs, 'utf8'))) throw new Error(`rules: the snapshot file ${rel} holds a fixture secret`)
    }
    await waitFor(`!document.querySelector('.toast')`, 'the toast gone')
    emit('system:navigate', { screen: 'backups' })
    const snapRow = `[...document.querySelectorAll('.list-row')].find((r) => r.textContent.includes('Remove an allow rule from shop-api/.claude/settings.local.json'))`
    await waitFor(snapRow, 'the snapshot in Backups')
    await js(`${snapRow}.querySelector('button').click()`)
    await waitFor(`document.querySelector('.bk__file .bk__mono')?.textContent === ${JSON.stringify(ruleFile)} && document.querySelector('.bk__diff')?.textContent.includes('API_TOKEN=ghp_••••••')`, "the project file's snapshot, named by its real path, with the token covered")
    if (await js<boolean>(`${SECRETS}.test(document.body.innerText)`)) throw new Error('rules: a fixture secret is on the Backups page')
    await shoot(theme, 'backups-rule')
    await click('Restore this file')
    await click('Restore', dialog)
    await waitFor(`!${dialog}`, 'the restore')
    // restored: byte for byte what it was, except that the removed rule's token comes back covered (it was never kept);
    // the five secrets the file still held are there in full, not replaced by dots
    const token = /ghp_[A-Za-z0-9]{20,}/.exec(line)?.[0] ?? ''
    if (!token || (await fsp.readFile(ruleFile, 'utf8')) !== fileBefore.replace(token, 'ghp_••••••')) throw new Error('rules: the file restored from Backups is not what it was with the removed token covered')
    await waitFor(`!document.querySelector('.toast')`, 'the toast gone')
    // the next checks start from the fixture's file again
    await fsp.writeFile(ruleFile, fileBefore)
    await projectRules()

    // Not a secret: the flag goes and only the rule's id is kept; Undo flags it again
    emit('system:navigate', { screen: 'permissions', id: 'projects:to-check' })
    await waitFor(`${chip('To check')}?.textContent === 'To check6' && ${rows} === 6`, 'six flagged rules again')
    await open('Bash(PGPASSWORD=')
    await click('Not a secret', dialog)
    await waitFor(`!${dialog} && ${chip('To check')}.textContent === 'To check5' && ${rows} === 5`, 'the rule marked as not a secret')
    const kept = path.join(userDataDir(), 'rules.dev', `${folderKey(configDir())}.json`)
    const keptText = await fsp.readFile(kept, 'utf8')
    if (SECRETS.test(keptText) || (JSON.parse(keptText) as { dismissed: string[] }).dismissed.length !== 1) throw new Error(`rules: "Not a secret" kept ${keptText}`)
    if ((await fsp.readFile(ruleFile, 'utf8')) !== fileBefore) throw new Error('rules: "Not a secret" changed the file')
    await click('Undo', `document.querySelector('.toast')`)
    await waitFor(`${chip('To check')}.textContent === 'To check6' && ${rows} === 6`, 'the rule flagged again')
    if ((JSON.parse(await fsp.readFile(kept, 'utf8')) as { dismissed: string[] }).dismissed.length !== 0) throw new Error('rules: Undo left the rule marked')
    await waitFor(`!document.querySelector('.toast')`, 'the toast gone')

    // Today's chip and the alert: off by default, so a rule saved now alerts nobody; switched
    // on, a rule saved after that alerts exactly once, however often the files are read again
    emit('system:navigate', { screen: 'today' })
    const chipText = `[...document.querySelectorAll('.today__chip')].map((c) => c.textContent).find((t) => t.includes('to check'))`
    await waitFor(`${chipText} === '6 rules to check'`, "Today's chip at 6")
    await shoot(theme, 'today-rules')
    const docsFile = path.join(os.homedir(), 'docs-site', '.claude', 'settings.local.json')
    const docsBefore = await fsp.readFile(docsFile)
    const docsTimes = await fsp.stat(docsFile)
    const save = async (rule: string): Promise<void> => {
      const o = JSON.parse(await fsp.readFile(docsFile, 'utf8')) as { permissions: { allow: string[] } }
      o.permissions.allow.push(rule)
      await fsp.writeFile(docsFile, JSON.stringify(o, null, 2) + '\n')
      await projectRules()
    }
    const was = await alertPrefs()
    const said = postedAlertTexts().length
    try {
      if (was.ruleSecret) throw new Error('rules: the alert is on by default')
      // a rule that alerted once never alerts again, so each pass saves its own
      await save(`Bash(STRIPE_SECRET_KEY=fake-stripe-key-${theme} npm run seed)`)
      await waitFor(`${chipText} === '7 rules to check'`, 'the chip at 7')
      await setAlertPrefs({ ruleSecret: true })
      await save(`Bash(SENTRY_AUTH_TOKEN=fake-sentry-token-${theme} npm run release)`)
      await projectRules()
      await waitFor(`${chipText} === '8 rules to check'`, 'the chip at 8')
    } finally {
      await setAlertPrefs({ ruleSecret: was.ruleSecret })
      await fsp.writeFile(docsFile, docsBefore)
      await fsp.utimes(docsFile, docsTimes.atime, docsTimes.mtime)
      await projectRules()
    }
    const posted = postedAlertTexts().slice(said)
    if (JSON.stringify(posted) !== JSON.stringify([{ title: 'A saved rule holds a secret', body: 'docs-site' }])) throw new Error(`rules: expected one alert for the rule saved after the switch, got ${JSON.stringify(posted)}`)
    await waitFor(`${chipText} === '6 rules to check'`, 'the chip back at 6')
    // the chip opens Projects on To check
    await js(`[...document.querySelectorAll('.today__chip')].find((c) => c.textContent.includes('to check')).click()`)
    await waitFor(`${chip('To check')}?.getAttribute('aria-pressed') === 'true' && ${rows} === 6`, 'Projects on To check, from the chip')

    // after all of the above (a rule removed, restored, marked and unmarked, two saved and alerted about): no fixture
    // secret anywhere in Claudock's own data, the browser's caches included
    for (const rel of await fsp.readdir(userDataDir(), { recursive: true })) {
      const abs = path.join(userDataDir(), String(rel))
      const st = await fsp.stat(abs).catch(() => null)
      if (!st?.isFile() || st.size > 16 * 1024 * 1024) continue
      if (SECRETS.test((await fsp.readFile(abs)).toString('latin1'))) throw new Error(`rules: ${rel} in Claudock's data holds a fixture secret`)
    }

    // no project with rules: the copy's global state file without its projects, then put back byte for byte
    const state = globalStateFile()
    const bytes = await fsp.readFile(state)
    const { atime, mtime } = await fsp.stat(state)
    try {
      await fsp.writeFile(state, JSON.stringify({ ...(JSON.parse(bytes.toString('utf8')) as object), projects: {} }))
      emit('system:navigate', { screen: 'today' })
      await sleep(150)
      emit('system:navigate', { screen: 'permissions', id: 'projects' })
      await waitFor(`document.querySelector('.empty__title')?.textContent === 'No rules saved in your projects' && !document.querySelector('.pm-filters')`, 'Projects with no rules')
      await shoot(theme, 'permissions-empty')
    } finally {
      await fsp.writeFile(state, bytes)
      await fsp.utimes(state, atime, mtime)
      emit('system:navigate', { screen: 'today' })
      await sleep(150)
    }
  }

  /**
   * Team mode on the fixture's team folder (HOME/team-repo, where Team's folder dialog lands in screenshots): New team
   * setup (`team-new`), Choose with the github server and the fmt.sh hook ticked (`team-choose`), Review with their two
   * blockers (`team-review`), both fixed (`team-review-clear`), Written (`team-written`), and Team with a new and a
   * changed item (`team-states`), then a teammate's edits in the repo (`team-both`: changed in the repo with its diff open, changed in both, only in the repo, removed) the repo's release-notes taken back, Connect a project (`team-connect`) and Invite (`team-invite`); the written plugin installed twice into ~/.claude-work as Claude Code does, whose Team shows what the update changed (`team-joined`) with the same ≈ tokens per skill as here. Fails unless the written tree is what the review showed, no file holds the fixture's
   * fake tokens, a second write writes nothing, and settings.json and the global state file are byte for byte as
   * before; `claude plugin validate` checks the plugin and the marketplace when `claude` is on the path.
   */
  async function teamFlow(theme: 'light' | 'dark'): Promise<void> {
    if (process.env.CLAUDOCK_READONLY === '1' || !configDir().includes(`${path.sep}.shots${path.sep}.tmp-`)) return
    const repo = path.join(os.homedir(), 'team-repo')
    const settingsFile = path.join(configDir(), 'settings.json')
    const before = { settings: await fsp.readFile(settingsFile), state: await fsp.readFile(globalStateFile()) }
    const skillFile = path.join(configDir(), 'skills', 'db-migrations', 'SKILL.md')
    const skillBefore = await fsp.readFile(skillFile)
    const notesFile = path.join(configDir(), 'skills', 'release-notes', 'SKILL.md')
    const notesBefore = await fsp.readFile(notesFile)
    // each pass starts with no setup and an empty repo
    const reset = async (): Promise<void> => {
      await team.forget()
      for (const n of await fsp.readdir(repo)) if (n !== '.git' && n !== '.claudock-fixture') await fsp.rm(path.join(repo, n), { recursive: true, force: true })
    }
    await reset()
    const dialog = `document.querySelector('dialog[open]')`
    // a teammate: the second fixture profile, with the written plugin installed the way Claude Code installs it
    const home = configDir()
    const work = path.join(os.homedir(), '.claude-work')
    const workSettings = path.join(work, 'settings.json')
    const workSettingsBefore = await fsp.readFile(workSettings)
    const install = async (version: string, at: number): Promise<void> => {
      const cache = path.join(work, 'plugins', 'cache', 'claude-setup', 'team')
      for (const old of await fsp.readdir(cache).catch(() => [] as string[])) await fsp.writeFile(path.join(cache, old, '.orphaned_at'), String(at))
      const dir = path.join(cache, version)
      await fsp.cp(path.join(repo, 'plugins', 'team'), dir, { recursive: true })
      const iso = new Date(at).toISOString()
      await fsp.writeFile(path.join(work, 'plugins', 'installed_plugins.json'), JSON.stringify({ version: 2, plugins: { 'team@claude-setup': [{ scope: 'user', installPath: dir, version, installedAt: iso, lastUpdated: iso, gitCommitSha: version.padEnd(40, '0') }] } }, null, 2))
      await fsp.writeFile(path.join(work, 'plugins', 'known_marketplaces.json'), JSON.stringify({ 'claude-setup': { source: { source: 'github', repo: 'acme/claude-setup' }, installLocation: path.join(work, 'plugins', 'marketplaces', 'claude-setup'), lastUpdated: iso } }, null, 2))
      const st = JSON.parse(workSettingsBefore.toString('utf8')) as Record<string, unknown>
      await fsp.writeFile(workSettings, JSON.stringify({ ...st, enabledPlugins: { ...((st.enabledPlugins as object) ?? {}), 'team@claude-setup': true } }, null, 2) + '\n')
      await fsp.utimes(path.join(dir, '.claudock.json'), new Date(at), new Date(at))
    }
    const tick = (name: string): Promise<void> =>
      js(`(() => {
        const row = [...document.querySelectorAll('tr')].find((r) => r.querySelector('.ctx__label')?.textContent === ${JSON.stringify(name)})
        const box = row?.querySelector('input[type=checkbox]')
        if (!box) throw new Error('team: no tick for ${name}')
        if (!box.checked) box.click()
      })()`)
    const ticked = (name: string): string => `[...document.querySelectorAll('tr')].some((r) => r.querySelector('.ctx__label')?.textContent === ${JSON.stringify(name)} && r.querySelector('input[type=checkbox]')?.checked && !r.querySelector('input[type=checkbox]').disabled)`
    const clickStarting = (prefix: string, scope = 'document'): Promise<void> =>
      waitFor(`[...((${scope})?.querySelectorAll('button') ?? [])].some((b) => b.textContent.trim().startsWith(${JSON.stringify(prefix)}) && !b.disabled)`, `a button "${prefix}…"`).then(() =>
        js(`[...(${scope}).querySelectorAll('button')].find((b) => b.textContent.trim().startsWith(${JSON.stringify(prefix)}) && !b.disabled).click()`)
      )
    try {
      emit('system:navigate', { screen: 'team' })
      await sleep(150)
      await click('New team setup')
      await waitFor(`${dialog}?.querySelector('input')?.value === 'claude-setup'`, 'the names filled in from the remote')
      await shoot(theme, 'team-new')
      await click('Create', dialog)
      await waitFor(`!${dialog} && document.querySelector('.tm__repo')?.textContent.startsWith('acme/claude-setup')`, 'the Team view')
      await click('Choose')
      await waitFor(`document.querySelector('.tm__tick')`, 'the Choose list')
      await tick('github')
      await waitFor(ticked('github'), 'github ticked')
      await tick('fmt.sh')
      await waitFor(ticked('fmt.sh'), 'fmt.sh ticked')
      await shoot(theme, 'team-choose')
      await click('Done')
      await clickStarting('Review ')
      await waitFor(`${dialog}?.querySelectorAll('.tm-find').length >= 2 && ${dialog}.querySelector('.tm-sheet[aria-busy="false"]')`, 'the review')
      const r1 = await team.review()
      const blockers = r1.findings.filter((f) => f.blocks && !f.fix).map((f) => `${f.itemName}:${f.code}`)
      if (blockers.sort().join() !== 'fmt.sh:script,github:secret') throw new Error(`team: the blockers are ${blockers.join(', ')}`)
      if (r1.canWrite) throw new Error('team: Write is on with blockers left')
      await shoot(theme, 'team-review')
      await click('Ask each teammate', dialog)
      await waitFor(`${dialog}.querySelectorAll('.tm-find__dot--done').length === 1`, 'the token fixed')
      await click('Copy it in', dialog)
      await waitFor(`${dialog}.querySelectorAll('.tm-find__dot--done').length === 2 && [...${dialog}.querySelectorAll('button')].some((b) => b.textContent.startsWith('Write ') && !b.disabled)`, 'Write on')
      await shoot(theme, 'team-review-clear')
      const r2 = await team.review()
      await clickStarting('Write ', dialog)
      await waitFor(`${dialog}?.querySelector('.dialog__title')?.textContent.endsWith('written')`, 'the Written sheet')
      await shoot(theme, 'team-written')

      // the tree is what the review showed: nothing is left to write, and every file it listed is there
      const r3 = await team.review()
      if (r3.files.length) throw new Error(`team: after the write, the review still lists ${r3.files.map((f) => f.rel).join(', ')}`)
      for (const f of r2.files) if (f.change !== 'remove' && !(await fsp.stat(path.join(repo, f.rel)).catch(() => null))) throw new Error(`team: ${f.rel} was not written`)
      for (const rel of await fsp.readdir(repo, { recursive: true })) {
        const abs = path.join(repo, String(rel))
        if (String(rel).startsWith('.git') || !(await fsp.stat(abs)).isFile()) continue
        const text = await fsp.readFile(abs, 'utf8')
        if (/ghp_FAKEDONOTUSE|fake-key-do-not-use/.test(text)) throw new Error(`team: ${rel} holds a fixture token`)
      }
      const again = await team.write(r3.token)
      if (again.files !== 0 || again.removed !== 0) throw new Error(`team: a second write with nothing changed wrote ${again.files} and removed ${again.removed}`)
      await click('Done', dialog)
      await install('a1b2c3d4e5f6', Date.now() - 2 * 86_400_000)
      const mine = await listContext(true)

      // a new item and one changed here
      await team.setTicked(['skill:team-notes'], true)
      await fsp.appendFile(skillFile, '\n- Check the lock timeout first.\n')
      emit('system:navigate', { screen: 'today' })
      await sleep(150)
      emit('system:navigate', { screen: 'team' })
      await waitFor(`[...document.querySelectorAll('.tm__state')].some((t) => t.textContent === 'New') && [...document.querySelectorAll('.tm__state')].some((t) => t.textContent === 'Changed here')`, 'New and Changed here on Team')
      await shoot(theme, 'team-states')

      // both ways: a teammate changed release-notes and db-migrations in the repo and added onboarding; pdf-extract is unticked
      const plugin = path.join(repo, 'plugins', 'team')
      await fsp.appendFile(path.join(plugin, 'skills', 'release-notes', 'SKILL.md'), '\n4. Thank first-time contributors.\n')
      await fsp.appendFile(path.join(plugin, 'skills', 'db-migrations', 'SKILL.md'), '\n- Run it on a copy first.\n')
      await fsp.mkdir(path.join(plugin, 'skills', 'onboarding'), { recursive: true })
      await fsp.writeFile(path.join(plugin, 'skills', 'onboarding', 'SKILL.md'), '---\nname: onboarding\ndescription: Walk a new teammate through the repo.\n---\n\nStart with the README.\n')
      await team.setTicked(['skill:pdf-extract'], false)
      const st = await team.get()
      const stateOfItem = (id: string): string | null | undefined => st.items.find((i) => i.id === id)?.state
      const want: Record<string, string> = { 'skill:release-notes': 'changed-repo', 'skill:db-migrations': 'changed-both', 'skill:onboarding': 'repo-only', 'skill:pdf-extract': 'removed' }
      for (const [id, w] of Object.entries(want)) if (stateOfItem(id) !== w) throw new Error(`team: ${id} is ${stateOfItem(id)}, not ${w}`)
      const rb = await team.review()
      if (!rb.findings.some((f) => f.itemId === 'skill:db-migrations' && f.code === 'both' && f.blocks)) throw new Error('team: changed in both is not asked about')
      if (!rb.files.some((f) => f.rel === 'plugins/team/skills/pdf-extract/SKILL.md' && f.change === 'remove')) throw new Error('team: the unticked skill is not removed')
      if (rb.files.some((f) => f.rel.includes('release-notes'))) throw new Error("team: a write would overwrite the repo's release-notes")
      emit('system:navigate', { screen: 'today' })
      await sleep(150)
      emit('system:navigate', { screen: 'team' })
      await waitFor(`[...document.querySelectorAll('.tm__state')].some((t) => t.textContent === 'Only in the repo')`, 'the repo-only row')
      await js(`[...document.querySelectorAll('.ctx__name')].find((b) => b.querySelector('.ctx__label')?.textContent === 'release-notes')?.click()`)
      await waitFor(`document.querySelector('.ctx__detail .diff')`, "release-notes's diff")
      await shoot(theme, 'team-both')
      await click("Take the repo's version")
      await waitFor(`[...document.querySelectorAll('tr')].some((r) => r.querySelector('.ctx__label')?.textContent === 'release-notes' && r.querySelector('.tm__state')?.textContent === 'Published')`, 'release-notes published after taking it')
      const mineNow = await fsp.readFile(path.join(configDir(), 'skills', 'release-notes', 'SKILL.md'))
      if (!mineNow.equals(await fsp.readFile(path.join(plugin, 'skills', 'release-notes', 'SKILL.md')))) throw new Error("team: release-notes is not the repo's after taking it")
      await waitFor(`!document.querySelector('.toast')`, 'the toast gone')

      // the teammate's Team after Claude Code brought the next version: what changed, and the same numbers as here
      await install('0f9e8d7c6b5a', Date.now() - 3_600_000)
      setConfigDir(work)
      try {
        const theirs = await listContext(true)
        for (const id of ['release-notes', 'pdf-extract', 'db-migrations']) {
          const a = mine.items.find((i) => i.id === `skill:${id}`)?.tokens ?? null
          const b = theirs.items.find((i) => i.id === `skill:team:${id}`)?.tokens ?? null
          if (a === null || b === null || Math.abs(a - b) > Math.max(3, 0.15 * Math.max(a, b))) throw new Error(`team: ${id} costs ${a} here and ${b} for a teammate`)
        }
        const joined = (await team.get()).joined
        const changes = Object.fromEntries((joined?.items ?? []).filter((i) => i.change !== 'same').map((i) => [i.name, i.change]))
        const want = { 'db-migrations': 'changed', onboarding: 'new', 'release-notes': 'changed' }
        if (JSON.stringify(Object.fromEntries(Object.entries(changes).sort())) !== JSON.stringify(want)) throw new Error(`team: the teammate sees ${JSON.stringify(changes)}`)
        const badges = await team.members()
        if (badges.plugin !== 'team@claude-setup' || !badges.skills.some((x) => x.endsWith('/skills/release-notes'))) throw new Error(`team: the teammate's badges are ${JSON.stringify(badges)}`)
        emit('system:navigate', { screen: 'today' })
        await sleep(150)
        emit('system:navigate', { screen: 'team' })
        await waitFor(`[...document.querySelectorAll('.tm__sub')].some((h) => h.textContent === 'What changed')`, "the teammate's What changed")
        await js(`[...document.querySelectorAll('.ctx__name')].find((b) => b.querySelector('.ctx__label')?.textContent === 'release-notes')?.click()`)
        await waitFor(`document.querySelector('.ctx__detail .diff')`, 'the change open')
        await shoot(theme, 'team-joined')
        emit('system:navigate', { screen: 'skills' })
        await waitFor(`[...document.querySelectorAll('.list-row')].some((r) => r.textContent.includes('release-notes') && r.querySelector('.badge')?.textContent === 'team')`, 'the team badge on Skills')
      } finally {
        setConfigDir(home)
        emit('system:navigate', { screen: 'today' })
        await sleep(150)
        emit('system:navigate', { screen: 'team' })
        await sleep(150)
      }
      await waitFor(`document.querySelector('.tm__repo')`, 'the Team view again')

      // Connect a project: the fixture's acme-web gains exactly the two keys, and Disconnect puts its file back byte for byte
      const projectFile = path.join(os.homedir(), 'acme-web', '.claude', 'settings.json')
      const projectBefore = await fsp.readFile(projectFile)
      await click('Connect a project')
      await waitFor(`${dialog}?.querySelector('.diff') && [...${dialog}.querySelectorAll('.add-profile__dir')].some((d) => d.textContent === 'acme-web')`, 'the Connect sheet with its diff')
      await shoot(theme, 'team-connect')
      await click('Connect', dialog)
      await waitFor(`!${dialog} && [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Connected · 1')`, 'one project connected')
      const pointed = JSON.parse(await fsp.readFile(projectFile, 'utf8')) as Record<string, unknown>
      const was = JSON.parse(projectBefore.toString('utf8')) as Record<string, unknown>
      const added = Object.keys(pointed).filter((k) => !(k in was))
      if (added.sort().join() !== 'enabledPlugins,extraKnownMarketplaces') throw new Error(`team: the project gained ${added.join(', ')}`)
      if (JSON.stringify(pointed.permissions) !== JSON.stringify(was.permissions)) throw new Error("team: the project's other keys changed")
      if (JSON.stringify(pointed.extraKnownMarketplaces) !== JSON.stringify({ 'claude-setup': { source: { source: 'github', repo: 'acme/claude-setup' }, autoUpdate: true } })) throw new Error(`team: the pointer is ${JSON.stringify(pointed.extraKnownMarketplaces)}`)
      if (JSON.stringify(pointed.enabledPlugins) !== JSON.stringify({ 'team@claude-setup': true })) throw new Error(`team: enabledPlugins is ${JSON.stringify(pointed.enabledPlugins)}`)
      await click('Invite')
      await waitFor(`${dialog}?.querySelectorAll('.tm-cmd').length >= 2`, 'the Invite sheet')
      await shoot(theme, 'team-invite')
      await click('Done', dialog)
      const project = (await team.get()).projects.find((x) => x.connected)
      if (!project) throw new Error('team: the connected project is not listed as connected')
      await team.disconnect(project.id)
      if (!(await fsp.readFile(projectFile)).equals(projectBefore)) throw new Error("team: the project's settings.json is not byte for byte as before after Disconnect")

      if (theme === 'light') {
        // the plugin and the marketplace as Claude Code itself reads them, when it is installed here
        for (const target of [path.join(repo, 'plugins', 'team'), repo]) {
          // its own empty home and config folder: validating must not touch the fixture copy
          const own = await fsp.mkdtemp(path.join(os.tmpdir(), 'claudock-validate-'))
          const v = spawnSync('claude', ['plugin', 'validate', target], { encoding: 'utf8', timeout: 60_000, env: { ...process.env, HOME: own, USERPROFILE: own, CLAUDE_CONFIG_DIR: path.join(own, '.claude') } })
          await fsp.rm(own, { recursive: true, force: true })
          if (v.error && (v.error as NodeJS.ErrnoException).code === 'ENOENT') break
          if (v.status !== 0) throw new Error(`team: claude plugin validate ${path.relative(repo, target) || '.'} failed: ${(v.stdout + v.stderr).trim().slice(0, 400)}`)
          console.log(`TEAM validate ${path.relative(repo, target) || '.'}: ok`)
        }
      }
    } finally {
      await fsp.writeFile(skillFile, skillBefore)
      await fsp.writeFile(notesFile, notesBefore)
      await fsp.writeFile(workSettings, workSettingsBefore)
      await fsp.rm(path.join(work, 'plugins'), { recursive: true, force: true })
      await reset()
      // leave Team, so the next visit shows it from the start
      emit('system:navigate', { screen: 'today' })
      await sleep(150)
    }
    if (!(await fsp.readFile(settingsFile)).equals(before.settings)) throw new Error('team: settings.json is not byte for byte as before')
    if (!(await fsp.readFile(globalStateFile())).equals(before.state)) throw new Error('team: the global state file is not byte for byte as before')
  }

  /**
   * Optimize: each finding of the fixture on the screen, the prompt's text saved as `prompt.txt`; a switch flipped in the
   * drawing and one in the sheet, both followed by the other (`optimize-off`) and kept across a visit, all off with Copy
   * disabled, then on again and copied (never to the clipboard in screenshot mode); that copy dated 4 days back, the
   * findings with both numbers and two of them fixed (`optimize-after`); the work folder with nothing to change
   * (`optimize-none`), a folder with no sessions (`optimize-few`), a measurement under way (`optimize-measuring`) and a
   * failed one with Try again (`optimize-error`). settings.json must be byte for byte as before.
   */
  async function optimizeFlow(theme: 'light' | 'dark'): Promise<void> {
    if (process.env.CLAUDOCK_READONLY === '1' || !configDir().includes(`${path.sep}.shots${path.sep}.tmp-`)) return
    const home = configDir()
    const settingsFile = path.join(home, 'settings.json')
    const before = await fsp.readFile(settingsFile)
    const stored = path.join(userDataDir(), 'optimize.dev', `${folderKey(home)}.json`)
    const visit = async (): Promise<void> => {
      emit('system:navigate', { screen: 'today' })
      await sleep(150)
      emit('system:navigate', { screen: 'optimize' })
      await sleep(150)
    }
    const ready = `document.querySelectorAll('.opt__pick').length > 0`
    const pick = (name: string): string => `[...document.querySelectorAll('.opt__pick')].find((g) => g.getAttribute('aria-label').startsWith(${JSON.stringify(name)}))`
    const sw = (name: string): string => `document.querySelector('.opt__row [role=switch][aria-label=${JSON.stringify(name)}]')`
    const both = (name: string, on: boolean): string => `${pick(name)}?.getAttribute('aria-checked') === '${on}' && ${sw(name)}?.getAttribute('aria-checked') === '${on}'`
    const names = ['Long sessions', 'Cold returns', 'Sub-agents on Opus', 'Command output', 'CLAUDE.md & rules', 'Unused skills']
    try {
      await visit()
      await waitFor(`${ready} && document.querySelectorAll('.opt__pick').length === ${names.length} && ${names.map((n) => both(n, true)).join(' && ')}`, 'all six findings, on')
      const prompt = await promptForShot()
      const shown = await js<string>(`[...document.querySelectorAll('.opt__para')].map((p) => p.textContent).join('\\n\\n')`)
      if (shown !== prompt) throw new Error('optimize: the sheet is not the text that is copied')
      if (/code\/(app|api-server|reports)|report\/build|quarterly/i.test(prompt)) throw new Error('optimize: the prompt names a project, a path or an argument')
      await fsp.writeFile(path.join(opts.dir, 'prompt.txt'), prompt)

      await js(`${pick('Long sessions')}.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }))`)
      await js(`${sw('CLAUDE.md & rules')}.click()`)
      await waitFor(`${both('Long sessions', false)} && ${both('CLAUDE.md & rules', false)} && document.querySelectorAll('.opt__row--off').length === 2`, 'two findings off, in both places')
      await sleep(1000)
      await visit()
      await waitFor(`${both('Long sessions', false)} && ${both('CLAUDE.md & rules', false)}`, 'the switches as they were left')
      await shoot(theme, 'optimize-off')
      for (const n of names) await js(`if (${sw(n)}.getAttribute('aria-checked') === 'true') ${sw(n)}.click()`)
      await waitFor(`[...document.querySelectorAll('.opt__head button')].some((b) => b.disabled)`, 'Copy disabled with everything off')
      for (const n of names) await js(`${sw(n)}.click()`)
      await waitFor(names.map((n) => both(n, true)).join(' && '), 'everything on again')
      await sleep(300)
      await click('Copy prompt')
      await waitFor(`[...document.querySelectorAll('.opt__head button')].some((b) => b.textContent === 'Copied')`, 'Copied')

      // the same copy, four days ago: the sessions since are the fixture's newest
      const kept = JSON.parse(await fsp.readFile(stored, 'utf8')) as { copied: { at: number; findings: unknown[] } }
      if (kept.copied.findings.length !== names.length) throw new Error(`optimize: ${kept.copied.findings.length} findings were kept, not ${names.length}`)
      kept.copied.at = Date.now() - 4 * 86_400_000
      await fsp.writeFile(stored, JSON.stringify(kept))
      // a finished measurement is reused for 5 s
      await sleep(5200)
      await visit()
      await waitFor(`document.querySelectorAll('.opt__bars').length === ${names.length} && document.querySelectorAll('.opt__pick--fixed').length >= 2 && ${pick('Cold returns')}?.textContent.includes('→') && ${sw('Cold returns')}?.disabled`, 'both numbers for each finding, and the fixed ones')
      await shoot(theme, 'optimize-after')
      await js(`document.querySelector('.opt__row:last-child').scrollIntoView({ block: 'end' })`)
      await sleep(150)
      await shoot(theme, 'optimize-after-rows')

      for (const [dir, what, text] of [
        [path.join(os.homedir(), '.claude-work'), 'optimize-none', 'Nothing worth changing'],
        [path.join(os.homedir(), '.claude-empty'), 'optimize-few', 'Not enough sessions yet']
      ]) {
        await fsp.mkdir(dir, { recursive: true })
        setConfigDir(dir)
        await visit()
        await waitFor(`document.querySelector('.opt .empty__title')?.textContent === ${JSON.stringify(text)}`, text)
        await shoot(theme, what)
      }
      setConfigDir(home)

      let done: () => void = () => undefined
      optimizeForShot.before = () => new Promise((r) => (done = r))
      await visit()
      emit('optimize:progress', { done: 4.4 * 1024 ** 3, total: 7.1 * 1024 ** 3 })
      await waitFor(`document.querySelector('.opt [role=progressbar]') && document.querySelector('.opt .opt__num')?.textContent === '4.4 of 7.1 GB'`, 'Measuring')
      await sleep(300)
      await capture(theme, 'optimize-measuring')
      optimizeForShot.before = () => Promise.reject(new Error('The projects folder could not be read (EACCES)'))
      done()
      await waitFor(ready, 'the measurement done')
      await visit()
      await waitFor(`[...document.querySelectorAll('.opt button')].some((b) => b.textContent.trim() === 'Try again')`, 'the error')
      await shoot(theme, 'optimize-error')
      optimizeForShot.before = null
      await click('Try again')
      await waitFor(ready, 'the findings after Try again')
    } finally {
      optimizeForShot.before = null
      setConfigDir(home)
      // the next pass starts with every switch on and nothing copied
      await fsp.rm(stored, { force: true })
      await sleep(5200)
      emit('system:navigate', { screen: 'today' })
      await sleep(150)
    }
    if (!(await fsp.readFile(settingsFile)).equals(before)) throw new Error('optimize: settings.json is not byte for byte as before')
  }

  /**
   * Share stats: the week's numbers against the limits scan's (each day's tokens the same as Today's), the value as the
   * sum of its days and of its models; Today -> Share opens on the week, Max 20x goes beside the value (kept per profile
   * in Claudock's own data), the prices it used open (`share-week`, `card-week.png`), a week back and forward again,
   * then all time (`share`, `card.png`). The Monday recap: on, one notification for last week at 09:30 on this week's
   * Monday (none when it had no sessions) and not a second, its click opening Share on that week. settings.json must be
   * byte for byte as before.
   */
  async function shareFlow(theme: 'light' | 'dark'): Promise<void> {
    const dir = configDir()
    const settingsFile = path.join(dir, 'settings.json')
    const before = await fsp.readFile(settingsFile)
    const stored = path.join(userDataDir(), 'share.dev', `${folderKey(dir)}.json`)
    const now = Date.now()
    const w = await weekIn(dir, null, now)
    if (w.sessions === 0 || !w.usd || w.prompts === 0) throw new Error(`share: this week has no numbers (${JSON.stringify({ sessions: w.sessions, usd: w.usd, prompts: w.prompts })})`)
    for (const d of sumActivity(await transcriptUsage(), now).days) {
      const mine = w.days.find((x) => x.date === d.date)
      if (mine && mine.tokens !== d.tokens) throw new Error(`share: ${d.date} has ${mine.tokens} tokens, Today ${d.tokens}`)
    }
    const sum = (xs: number[]): number => xs.reduce((a, b) => a + b, 0)
    if (Math.abs(sum(w.days.map((d) => d.usd)) - w.usd) > 1e-6 || Math.abs(sum(w.models.map((m) => m.usd ?? 0)) - w.usd) > 1e-6) throw new Error('share: the value is not the sum of its days and its models')
    if (!w.models.some((m) => m.name === 'Opus 5.5') || w.prices.rows.length === 0) throw new Error(`share: the models are ${w.models.map((m) => m.name).join(', ')}`)
    const storedIs = async (want: Record<string, unknown>): Promise<void> => {
      for (let i = 0; i < 100; i++) {
        const got = (await fsp.readFile(stored, 'utf8').then((t) => JSON.parse(t) as Record<string, unknown>, () => ({}))) as Record<string, unknown>
        if (Object.entries(want).every(([k, v]) => got[k] === v)) return
        await sleep(100)
      }
      throw new Error(`share: the profile's share settings never became ${JSON.stringify(want)}`)
    }
    const ready = `document.querySelector('.share__canvas[data-ready="true"]')`
    const range = (a: string, b: string): string => `document.querySelector('.share__range')?.textContent === ${JSON.stringify(formatRange(a, b))}`

    emit('system:navigate', { screen: 'today' })
    await sleep(150)
    await openShare()
    await waitFor(range(w.start, w.end), 'Share on this week')
    await js(`(() => {
      const s = document.querySelector('.share select')
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(s, 'max20')
      s.dispatchEvent(new Event('change', { bubbles: true }))
    })()`)
    await storedIs({ plan: 'max20' })
    await click('Prices', `document.querySelector('.share')`)
    await waitFor(`document.querySelector('.share__prices') && ${ready}`, 'the prices and the week card')
    await shoot(theme, 'share-week')
    if (theme === 'light') await saveCard('card-week.png')

    await js(`document.querySelector('.share [aria-label="Previous week"]').click()`)
    const prev = addLocalDays(w.start, -7)
    await waitFor(`${range(prev, addLocalDays(prev, 6))} && (${ready} || document.querySelector('.share .empty'))`, 'the week before')
    await js(`document.querySelector('.share [aria-label="Next week"]').click()`)
    await waitFor(`${range(w.start, w.end)} && ${ready}`, 'this week again')

    await js(`[...document.querySelectorAll('.share [role=radio]')].find((b) => b.textContent.trim() === 'All time').click()`)
    await waitFor(`!document.querySelector('.share__range') && ${ready}`, 'the all-time card')
    await shoot(theme, 'share')
    if (theme === 'light') await saveCard('card.png')

    await js(`[...document.querySelectorAll('.share [role=radio]')].find((b) => b.textContent.trim() === 'Week').click()`)
    await waitFor(`[...document.querySelectorAll('.share [role=switch]')].some((b) => b.closest('.share__recap') && b.getAttribute('aria-checked') === 'false')`, 'the recap switch')
    await js(`document.querySelector('.share__recap [role=switch]').click()`)
    await storedIs({ recap: true })
    await closeShare()
    await sleep(200)

    const monday = midnightOf(mondayOf(now)) + 9.5 * 3_600_000
    if (isPaused(currentAlertPrefs(), monday)) throw new Error('share: alerts are paused, so no recap can be checked')
    const last = await weekIn(dir, addLocalDays(w.start, -7), monday)
    const n = postedAlerts().length
    await checkRecaps(monday)
    await checkRecaps(monday + 3_600_000)
    const sent = postedAlerts().slice(n)
    const want = last.sessions > 0 ? ['Your week in Claude Code'] : []
    if (JSON.stringify(sent) !== JSON.stringify(want)) throw new Error(`share: the recap posted ${JSON.stringify(sent)}, not ${JSON.stringify(want)}`)
    if (last.sessions > 0) {
      openRecap({ id: folderKey(dir), dir }, last.start)
      await waitFor(`${range(last.start, last.end)} && ${ready}`, 'Share on the recap\'s week')
      await closeShare()
      await sleep(200)
    }
    // the next pass (and the shots after it) start from no settings
    await fsp.rm(stored, { force: true })
    if (!(await fsp.readFile(settingsFile)).equals(before)) throw new Error('share: settings.json is not byte for byte as before')
  }

  const fail = (e: unknown): void => {
    errors.push(`SHOT_FAILED ${(e as Error).message}`)
    console.log(`SHOT_FAILED ${(e as Error).message}`)
  }
  // --state loading: every IPC answer is held back (src/main/ipcx.ts), and the shot is taken while the screen waits
  const LOADING = process.env.CLAUDOCK_SHOT_LOADING === '1'
  const shoot = (theme: 'light' | 'dark', what: string, w: BrowserWindow = win): Promise<void> =>
    (LOADING ? sleep(400) : settle(theme, what, w)).then(() => capture(theme, what, w)).catch(fail)
  // --size 960x640: the window's content size for this run (the smallest the window goes is 960x640)
  const size = /^(\d+)x(\d+)$/.exec(process.env.CLAUDOCK_SHOT_SIZE ?? '')
  if (size) win.setContentSize(Number(size[1]), Number(size[2]))

  await fsp.mkdir(opts.dir, { recursive: true })
  const screens = SCREENS.filter((s) => opts.only.length === 0 || opts.only.includes(s.id))

  try {
    // wait for the shell
    const deadline = Date.now() + 30_000
    while (!(await js<boolean>(`!!document.querySelector('[data-app-ready]')`))) {
      if (Date.now() > deadline) throw new Error('app not ready after 30 s')
      await sleep(100)
    }
    // the Sessions screen shows every session read, not the first pass's "Reading…"
    await sweepNow()

    for (const theme of ['light', 'dark'] as const) {
      await setTheme(theme, false)
      for (const s of screens) {
        emit('system:navigate', { screen: s.id as ScreenId })
        await sleep(150)
        await shoot(theme, s.id)
      }
      if (opts.only.length === 0 || opts.only.includes('settings-json')) {
        emit('system:navigate', { screen: 'settings' })
        await sleep(150)
        await prepareSettingsJson().then(() => shoot(theme, 'settings-json'), fail)
        await restoreSettingsJson().catch(() => undefined)
        // leave Settings so it remounts in the Form view, then return to where the loop ended (the start screen when it
        // visited none): the palette shot below sits over that screen
        emit('system:navigate', { screen: 'today' })
        await sleep(150)
        emit('system:navigate', { screen: (screens[screens.length - 1]?.id ?? 'today') as ScreenId })
        await sleep(150)
      }
      if (process.platform !== 'win32' && (opts.only.length === 0 || opts.only.includes('connect'))) {
        emit('system:navigate', { screen: 'today' })
        await sleep(150)
        await connectFlow(theme).catch(fail)
      }
      if (process.platform !== 'win32' && (opts.only.length === 0 || opts.only.includes('menubar'))) {
        emit('system:navigate', { screen: 'today' })
        await sleep(150)
        await menubarFlow(theme).catch(fail)
      }
      if (process.platform !== 'win32' && (opts.only.length === 0 || opts.only.includes('profiles'))) {
        emit('system:navigate', { screen: 'today' })
        await sleep(150)
        await profilesFlow(theme).catch(fail)
      }
      if (process.platform !== 'win32' && (opts.only.length === 0 || opts.only.includes('reveal'))) {
        emit('system:navigate', { screen: 'today' })
        await sleep(150)
        await revealFlow(theme).catch(fail)
      }
      if (opts.only.length === 0 || opts.only.includes('archive')) {
        await archiveFlow(theme).catch(fail)
      }
      if (opts.only.length === 0 || opts.only.includes('update')) {
        await updateFlow(theme).catch(fail)
      }
      if (opts.only.length === 0 || opts.only.includes('disk-cost')) {
        await diskFlow(theme).catch(fail)
      }
      if (opts.only.length === 0 || opts.only.includes('context')) {
        await contextFlow(theme).catch(fail)
      }
      if (opts.only.length === 0 || opts.only.includes('optimize')) {
        await optimizeFlow(theme).catch(fail)
      }
      if (opts.only.length === 0 || opts.only.includes('shortcuts')) {
        await shortcutsFlow(theme).catch(fail)
      }
      if (opts.only.length === 0 || opts.only.includes('shortcuts-desktop')) {
        await shortcutsDesktopFlow(theme).catch(fail)
      }
      if (opts.only.length === 0 || opts.only.includes('saved-rules')) {
        await rulesFlow(theme).catch(fail)
      }
      if (opts.only.length === 0 || opts.only.includes('team')) {
        await teamFlow(theme).catch(fail)
      }
      if (opts.only.length === 0 || opts.only.includes('mods') || opts.only.includes('mods-draft')) {
        emit('system:navigate', { screen: 'mods' })
        await sleep(150)
        await selectDraft().then(() => shoot(theme, 'mods-draft'), fail)
      }
      if (opts.only.length === 0 || opts.only.includes('palette')) {
        emit('system:openPalette', null)
        await sleep(150)
        await shoot(theme, 'palette')
        await js(`document.dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true}))`)
        await sleep(200)
      }
      if (opts.only.length === 0 || opts.only.includes('share')) {
        await shareFlow(theme).catch(fail)
        await closeShare()
        await sleep(200)
      }
    }
  } catch (e) {
    fail(e)
  }

  console.log(errors.length ? `SHOT_DONE with ${errors.length} error(s)` : 'SHOT_DONE ok')
  app.exit(errors.length ? 1 : 0)
}
