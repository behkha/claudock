import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ExternalLink, Plus, RotateCcw } from 'lucide-react'
import {
  KEYBINDINGS_FILE,
  actionLabel,
  actionsOf,
  changedCount,
  conflictsOf,
  defaultKeysOf,
  effective,
  isChanged,
  isKnownAction,
  kbModel,
  keyProblem,
  keysOf,
  normalizeKey,
  reservedIn,
  type KbModel,
  type KbOverrides,
  type ShortcutsEdit,
  type ShortcutsResult,
  type ShortcutsState
} from '@shared/api/keybindings'
import { Badge, Button, Chip, EmptyState, PageLayout, Segmented, Select, Spinner, useToast } from '@/components'
import { api, useApi } from '@/lib/api'
import { cx } from '@/lib/cx'
import type { ScreenProps } from '@/lib/nav'
import { errorMessage } from '../_ext/ui'
import DesktopSide from './Desktop'
import { BoardRows, Keys, MODS, TypedSlot, useRecorderKeys, type KeyFace, type Mods } from './parts'
import './shortcuts.css'

/**
 * Shortcuts: a switch in the title row picks the app, Claude Code in a terminal or the Claude desktop app (./Desktop.tsx;
 * shown when a Claude data folder exists). Both use the same board, recorder, rows and toast (./parts.tsx).
 *
 * Terminal: every Claude Code keyboard shortcut, one context ("place") at a time, on a drawn keyboard. Modifier keys
 * are toggles that also follow the modifiers held down; each key shows what it runs here, everywhere (Global), that it
 * starts chords (click to walk in), that Claude Code fixes it, or that it is free. The place's actions are listed below.
 * Every kept change is written at once (main: domains/shortcuts.ts), with Undo and a snapshot in Backups.
 */

interface Rec {
  c: string
  a: string
  /** The key being changed (null: adding another key). */
  replace: string | null
  parts: string[]
  typing?: boolean
  pending?: { key: string; others: Array<{ key: string; action: string }> }
  err?: string
}

const CHIPS = 6

type App = 'term' | 'desk'

export default function ShortcutsScreen(_props: ScreenProps): JSX.Element {
  const desk = useApi(() => api.desktopShortcuts.load(null), [])
  const [app, setApp] = useState<App>('term')
  const hasDesk = !!desk.data && desk.data.kind !== 'none'
  const switcher = hasDesk ? (
    <Segmented<App>
      className="sc-switch"
      aria-label="App"
      value={app}
      onChange={setApp}
      options={[
        { value: 'term', label: 'Terminal' },
        { value: 'desk', label: 'Desktop app' }
      ]}
    />
  ) : null
  if (app === 'desk' && desk.data && desk.data.kind !== 'none') return <DesktopSide initial={desk.data} switcher={switcher} />
  return <TerminalSide switcher={switcher} />
}

function TerminalSide({ switcher }: { switcher: ReactNode }): JSX.Element {
  const badge = (
    <>
      {switcher}
      <Badge tone="oat">Claude Code in a terminal</Badge>
    </>
  )
  const loaded = useApi(() => api.shortcuts.load(), [])
  const { reload } = loaded
  // a write answers with the file as it is afterwards
  const [after, setAfter] = useState<ShortcutsState>()
  useEffect(() => setAfter(undefined), [loaded.data])
  const data = after ?? loaded.data
  const commands = useApi(() => api.commands.list(), [])
  const toast = useToast()

  // the file changes outside Claudock (Claude Code's /keybindings, an editor): read again when the window comes back
  useEffect(() => {
    window.addEventListener('focus', reload)
    return () => window.removeEventListener('focus', reload)
  }, [reload])

  if (loaded.error && !data) return <EmptyState title="Could not read the shortcuts" description={loaded.error} action={<Button onClick={reload}>Try again</Button>} />
  if (!data)
    return (
      <PageLayout title="Shortcuts" className="sc" actions={badge}>
        <div className="sc-center">
          <Spinner />
        </div>
      </PageLayout>
    )
  if (data.kind === 'broken')
    return (
      <PageLayout title="Shortcuts" className="sc" actions={badge}>
        <EmptyState
          title={`${KEYBINDINGS_FILE} could not be read`}
          description={data.error}
          action={
            <Button icon={<ExternalLink size={14} />} onClick={() => void api.system.openInEditor(KEYBINDINGS_FILE).catch((e: unknown) => toast(errorMessage(e), { kind: 'error' }))}>
              Open file
            </Button>
          }
        />
      </PageLayout>
    )
  return (
    <Editor
      badge={badge}
      state={data}
      commands={(commands.data?.commands ?? []).map((c) => c.name)}
      onState={setAfter}
      onFailed={(e) => {
        toast(errorMessage(e), { kind: 'error' })
        reload()
      }}
    />
  )
}

function Editor({
  badge,
  state,
  commands,
  onState,
  onFailed
}: {
  badge: ReactNode
  state: Extract<ShortcutsState, { kind: 'ok' }>
  commands: string[]
  onState: (s: ShortcutsState) => void
  onFailed: (e: unknown) => void
}): JSX.Element {
  const m: KbModel = useMemo(() => kbModel(state.catalogue), [state.catalogue])
  const u: KbOverrides = state.overrides
  const toast = useToast()
  const [ctx, setCtx] = useState('Chat')
  const [toggled, setMods] = useState<Mods>({ ctrl: true })
  // modifiers held down show on the board while they are held; the toggles come back when they are let go
  const [held, setHeld] = useState<Mods>({})
  const mods = MODS.some((x) => held[x]) ? held : toggled
  const [prefix, setPrefix] = useState<string | null>(null)
  const [sel, setSel] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [rec, setRecState] = useState<Rec | null>(null)
  const recRef = useRef<Rec | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>()
  const setRec = useCallback((r: Rec | null) => {
    recRef.current = r
    setRecState(r)
    if (!r) clearTimeout(timer.current)
  }, [])

  /* ---------------------------------------------------------------- writes */

  async function write(edit: ShortcutsEdit, done: string): Promise<void> {
    setBusy(true)
    try {
      const r: ShortcutsResult = await api.shortcuts.edit(edit)
      onState(r.state)
      const undo = r.undo
      if (undo)
        toast(done, {
          kind: 'success',
          action: { label: 'Undo', onClick: () => void api.shortcuts.undo(undo).then(onState, onFailed) }
        })
    } catch (e) {
      onFailed(e)
    } finally {
      setBusy(false)
    }
  }

  const apply = (r: Rec, key: string): void => {
    setRec(null)
    void write({ op: 'assign', context: r.c, action: r.a, key, replace: r.replace }, key.split(/[ +]/).includes('cmd') ? 'Saved. Most terminals never send cmd.' : 'Saved')
  }

  /** Keep the recorded keys: refused when fixed, asked when they clash, else written. */
  const commit = useCallback(() => {
    const r = recRef.current
    if (!r) return
    clearTimeout(timer.current)
    const key = normalizeKey(r.parts.join(' '))
    if (!key) return setRec(null)
    const fixed = reservedIn(m, key)
    if (fixed) return setRec({ ...r, parts: key.split(' '), err: `${fixed}. Claude Code does not let this key change.` })
    const slip = keyProblem(key)
    if (slip) return setRec({ ...r, parts: key.split(' '), err: slip })
    const others = conflictsOf(m, u, r.c, key, r.a, r.replace)
    if (others.length) return setRec({ ...r, parts: key.split(' '), pending: { key, others } })
    apply(r, key)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m, u])

  /* ---------------------------------------------------------------- keyboard: recording, and the board following held modifiers */

  useRecorderKeys({ recRef, setRec, setRecState, commit, timer, setHeld })

  /* ---------------------------------------------------------------- the board */

  const c = ctx
  const E = effective(m, u, c)
  const G = c === 'Global' ? {} : effective(m, u, 'Global')
  const recording = !!rec && !rec.pending && !rec.err
  const combo = (k: string): string => (prefix ? prefix + ' ' : '') + [...MODS.filter((x) => mods[x]), k].join('+')
  const textKey = (full: string): string | undefined => (c === 'Chat' && !prefix ? m.textEditing[full] : undefined)

  const startRec = (a: string, replace: string | null): void => setRec({ c, a, replace, parts: [] })

  const clickKey = (full: string): void => {
    if (recording && !rec.typing) {
      clearTimeout(timer.current)
      recRef.current = { ...rec, parts: full.split(' ') }
      commit()
      return
    }
    if (!E[full] && Object.keys(E).some((x) => x.startsWith(full + ' '))) {
      setPrefix(full)
      setMods({})
      setSel(null)
    } else setSel(sel === full ? null : full)
  }

  const face = (full: string): KeyFace => {
    const a = E[full]
    const g = G[full]
    const pre = Object.keys(E).filter((x) => x.startsWith(full + ' ')).length
    const lock = !!m.reserved[full] && !prefix
    const te = textKey(full)
    const cls = lock ? 'locked' : a ? 'used' : pre ? 'pre' : g ? 'glob' : te ? 'locked' : 'free'
    const changed = !!a && m.def[c]?.[full] !== a
    const txt = lock ? (a || g ? actionLabel(a || g) : 'fixed') : a ? actionLabel(a) : pre ? `${pre} chord${pre === 1 ? '' : 's'}` : g ? actionLabel(g) : te ?? ''
    return { cls, txt, changed, sel: sel === full, conf: rec?.pending?.key === full && rec.c === c }
  }
  const board = (
    <BoardRows
      mods={mods}
      onMod={(k) => {
        setMods({ ...toggled, [k]: !toggled[k] })
        setSel(null)
      }}
      combo={combo}
      face={face}
      onKey={clickKey}
    />
  )

  /* ---------------------------------------------------------------- the line under the board */

  const giveOptions = [
    { value: '', label: 'Give it to…' },
    ...actionsOf(m, u, c)
      .filter((x) => isKnownAction(m, x))
      .map((x) => ({ value: x, label: actionLabel(x) })),
    ...(c === 'Chat'
      ? commands
          .map((n) => `command:${n}`)
          .filter((x) => !actionsOf(m, u, c).includes(x))
          .map((x) => ({ value: x, label: actionLabel(x), group: 'Commands' }))
      : [])
  ]

  let insp: JSX.Element | null = null
  if (recording)
    insp = (
      <span>
        Pick a key for <b>{actionLabel(rec.a)}</b> on the board or press it.
      </span>
    )
  else if (sel) {
    const a = E[sel]
    const g = G[sel]
    const te = textKey(sel)
    if (m.reserved[sel] && !prefix)
      insp = (
        <>
          <Keys k={sel} />
          <span>{m.reserved[sel]}. It cannot change.</span>
        </>
      )
    else if (a)
      insp = (
        <>
          <Keys k={sel} />
          <b>{actionLabel(a)}</b>
          <Button className="sc-sm" onClick={() => startRec(a, sel)}>
            Move to another key
          </Button>
          <Button
            className="sc-sm"
            disabled={busy}
            onClick={() => {
              setSel(null)
              void write({ op: 'remove', context: c, key: sel }, 'Turned off')
            }}
          >
            Turn off
          </Button>
        </>
      )
    else
      insp = (
        <>
          <Keys k={sel} />
          <span>
            {g ? (
              <>
                runs <b>{actionLabel(g)}</b> everywhere. In {c} it is
              </>
            ) : te ? (
              <>
                is <b>{te}</b> while you type. A shortcut here takes its place. It is
              </>
            ) : (
              'is'
            )}{' '}
            free.
          </span>
          <Select
            className="sc-give"
            aria-label="Give this key to an action"
            value=""
            options={giveOptions}
            disabled={busy}
            onChange={(v) => {
              if (!v) return
              setSel(null)
              void write({ op: 'assign', context: c, action: v, key: sel }, 'Saved')
            }}
          />
        </>
      )
  } else if (!prefix)
    insp = (
      <span className="sc-legend">
        <span>
          <i className="sc-sw sc-sw--used" />
          runs here
        </span>
        <span>
          <i className="sc-sw sc-sw--glob" />
          runs everywhere
        </span>
        <span>
          <i className="sc-sw sc-sw--pre" />
          starts a chord
        </span>
        <span>
          <i className="sc-sw sc-sw--locked" />
          fixed
        </span>
        <span>
          <i className="sc-sw" />
          free
        </span>
      </span>
    )

  /* ---------------------------------------------------------------- rows */

  // a plain function, not a component: the rows must not remount on every draw (the typed field keeps its text)
  function row(a: string): JSX.Element {
    const known = isKnownAction(m, a)
    const ks = keysOf(m, u, c, a)
    const ch = known && isChanged(m, u, c, a)
    const mine = rec && rec.c === c && rec.a === a ? rec : null
    let keys: JSX.Element
    if (mine && !mine.pending && !mine.err) {
      keys = mine.typing ? (
        <>
          <TypedSlot
            onCancel={() => setRec(null)}
            onKeep={(v) => {
              const key = normalizeKey(v.toLowerCase())
              if (!key) return
              recRef.current = { ...mine, typing: false, parts: key.split(' ') }
              commit()
            }}
          />
          <Button className="sc-sm" onClick={() => setRec(null)}>
            Cancel
          </Button>
        </>
      ) : (
        <>
          <span className={cx('sc-slot', mine.parts.length > 0 && 'sc-slot--has')}>
            {mine.parts.length ? (
              <>
                <Keys k={mine.parts.join(' ')} />
                <em>Enter keeps</em>
              </>
            ) : (
              <em>Press keys</em>
            )}
          </span>
          <Button
            className="sc-sm"
            onClick={() => {
              clearTimeout(timer.current)
              setRec({ ...mine, typing: true })
            }}
          >
            Type it
          </Button>
          <Button className="sc-sm" onClick={() => setRec(null)}>
            Cancel
          </Button>
        </>
      )
    } else {
      const was = ch ? defaultKeysOf(m, c, a).filter((k) => !ks.includes(k)) : []
      keys = (
        <>
          {!known ? <span className="sc-lock">Unknown action</span> : null}
          {was.length ? (
            <span className="sc-was">
              {was.map((k) => (
                <Keys key={k} k={k} />
              ))}
            </span>
          ) : null}
          {ks.map((k) =>
            m.reserved[k] || reservedIn(m, k) || !known ? (
              <Fragment key={k}>
                {known ? <span className="sc-lock">Fixed by Claude Code</span> : null}
                <span className="sc-keystatic">
                  <Keys k={k} />
                </span>
              </Fragment>
            ) : (
              <button key={k} type="button" className="sc-keybtn" title="Change this key" disabled={busy} onClick={() => startRec(a, k)}>
                <Keys k={k} />
              </button>
            )
          )}
          {known && !ks.length ? (
            <button type="button" className="sc-nokey" disabled={busy} onClick={() => startRec(a, null)}>
              No key
            </button>
          ) : null}
          {known && ks.length ? (
            <button type="button" className="sc-ico" title="Add another key" aria-label="Add another key" disabled={busy} onClick={() => startRec(a, null)}>
              <Plus size={14} strokeWidth={1.8} />
            </button>
          ) : null}
          {ch || !known ? (
            <button
              type="button"
              className="sc-ico"
              title={known ? 'Back to default' : 'Remove'}
              aria-label={known ? 'Back to default' : 'Remove'}
              disabled={busy}
              onClick={() => void write({ op: 'reset', context: c, action: a }, known ? 'Back to default' : 'Removed')}
            >
              <RotateCcw size={13} strokeWidth={1.8} />
            </button>
          ) : null}
        </>
      )
    }
    let notice: JSX.Element | null = null
    if (mine?.pending) {
      const [first, ...more] = mine.pending.others
      notice = (
        <div className="sc-notice" role="alert">
          <Keys k={first.key} />
          <span>
            already runs <b>{actionLabel(first.action)}</b>
            {more.length ? ` and ${more.length} more` : ''} in {c}.
          </span>
          <span className="sc-acts">
            <Button className="sc-sm" onClick={() => setRec(null)}>
              Cancel
            </Button>
            <Button className="sc-sm" variant="primary" onClick={() => apply(mine, mine.pending!.key)}>
              Replace
            </Button>
          </span>
        </div>
      )
    }
    if (mine?.err)
      notice = (
        <div className="sc-notice" role="alert">
          <span>{mine.err}</span>
          <span className="sc-acts">
            <Button className="sc-sm" onClick={() => setRec({ ...mine, err: undefined, parts: [] })}>
              Pick another
            </Button>
          </span>
        </div>
      )
    return (
      <div className="sc-row">
        <div className="sc-row__name" title={m.desc[a]}>
          {ch ? <span className="sc-dot" title="Changed" /> : null}
          <b>{known ? actionLabel(a) : a}</b>
        </div>
        <div className="sc-row__keys">{keys}</div>
        {notice}
      </div>
    )
  }

  const acts = actionsOf(m, u, c)
  const effChat = c === 'Chat' ? E : {}
  const top = m.cat.contexts.slice(0, CHIPS)
  const rest = m.cat.contexts.slice(CHIPS)
  const n = changedCount(m, u)
  const goTo = (x: string): void => {
    setCtx(x)
    setPrefix(null)
    setSel(null)
    setRec(null)
  }

  return (
    <PageLayout
      title="Shortcuts"
      className="sc"
      actions={
        <>
          {badge}
          <span className="sc-path">{KEYBINDINGS_FILE}</span>
          {n ? (
            <Button className="sc-sm" disabled={busy} onClick={() => void write({ op: 'resetAll' }, 'All shortcuts are back to default')}>
              Reset all {n}
            </Button>
          ) : null}
        </>
      }
      toolbar={
        <div className="sc-chips" role="group" aria-label="Places">
          {top.map((x) => (
            <Chip key={x} selected={x === c} count={actionsOf(m, u, x).length} onClick={() => goTo(x)}>
              {x}
            </Chip>
          ))}
          <Select
            className="sc-more"
            aria-label="More places"
            value={top.includes(c) ? '' : c}
            options={[{ value: '', label: `${rest.length} more`, disabled: true }, ...rest.map((x) => ({ value: x, label: x }))]}
            onChange={(v) => v && goTo(v)}
          />
        </div>
      }
    >
      <div className={cx('sc-board', recording && 'sc-board--rec')}>{board}</div>
      <div className="sc-insp">
        {prefix ? (
          <>
            <Button
              className="sc-sm"
              onClick={() => {
                setPrefix(null)
                setSel(null)
              }}
            >
              Back
            </Button>
            <Keys k={prefix} />
            <i className="sc-then">then</i>
          </>
        ) : null}
        {insp}
      </div>
      <div className="sc-list">
        <div className="sc-two">
          {acts.map((a) => (
            <Fragment key={a}>{row(a)}</Fragment>
          ))}
          {c === 'Chat'
            ? m.cat.textEditing.map((t) => (
                <div className="sc-row" key={`te:${t.key}`}>
                  <div className="sc-row__name">
                    <b>{t.label}</b>
                  </div>
                  <div className="sc-row__keys">
                    <span className="sc-lock">{effChat[t.key] ? `Now ${actionLabel(effChat[t.key])}` : 'Text editing'}</span>
                    <span className={cx('sc-keystatic', effChat[t.key] && 'sc-was')}>
                      <Keys k={t.key} />
                    </span>
                  </div>
                </div>
              ))
            : null}
        </div>
      </div>
    </PageLayout>
  )
}
