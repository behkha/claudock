import { Fragment, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { FolderOpen, RotateCcw } from 'lucide-react'
import {
  DESKTOP_CONFIG_FILE,
  MAC_WIDE,
  MAC_WIDE_DEFAULT,
  MAC_WIDE_GROUP,
  MAC_WIDE_NAME,
  MAC_WIDE_NAMED,
  NEVER_OFF,
  dkBoard,
  dkChanged,
  dkClashes,
  dkDefaults,
  dkFixed,
  dkKept,
  dkKeys,
  dkModel,
  dkNormalize,
  dkProblem,
  fromAccelerator,
  macWideNow,
  macWideProblem,
  overlay,
  sameValue,
  toAccelerator,
  type DesktopEdit,
  type DesktopResult,
  type DesktopState,
  type DkModel,
  type MacWidePref,
  type MacWideValue
} from '@shared/api/desktopShortcuts'
import { Button, ConfirmDialog, EmptyState, Kbd, PageLayout, Select, useToast } from '@/components'
import { api, useEvent } from '@/lib/api'
import { cx } from '@/lib/cx'
import { errorMessage } from '../_ext/ui'
import { BoardRows, Keys, MODS, TypedSlot, useRecorderKeys, type KeyFace, type Mods } from './parts'

/**
 * Shortcuts › Desktop app: the Claude desktop app's keys in one Claude data folder, on the same board as the terminal's
 * keys. One key per action, no chords, no places. A change is written at once while that Claude is closed; while it
 * runs the change waits (main: domains/desktopShortcuts.ts) and a bar offers Discard and Restart Claude. Keys Claude
 * would drop are refused with the reason before anything is sent.
 */

type Ok = Extract<DesktopState, { kind: 'ok' }>
type Shown = Exclude<DesktopState, { kind: 'none' }>

interface Rec {
  /** An action's id, or one of the two Mac-wide preferences. */
  target: { id: string } | { pref: MacWidePref }
  parts: string[]
  typing?: boolean
  pending?: { key: string; others: string[] }
  err?: string
}

export default function DesktopSide({ initial, switcher }: { initial: Shown; switcher: ReactNode }): JSX.Element {
  const [state, setState] = useState<Shown>(initial)
  const folderRef = useRef(initial.folder)
  folderRef.current = state.folder
  const toast = useToast()
  const reload = useCallback(
    (folder: string = folderRef.current) =>
      void api.desktopShortcuts.load(folder).then(
        (s) => s.kind !== 'none' && setState(s),
        (e: unknown) => toast(errorMessage(e), { kind: 'error' })
      ),
    [toast]
  )
  // the screen opened: write what waits if that Claude closed meanwhile; and again when the window comes back
  useEffect(() => {
    reload()
    window.addEventListener('focus', reload as () => void)
    return () => window.removeEventListener('focus', reload as () => void)
  }, [reload])
  useEvent('desktopShortcuts:changed', (p) => p.folder === folderRef.current && reload())

  const badge = (
    <>
      {switcher}
      {state.folders.length > 1 ? (
        <Select
          className="sc-folder"
          aria-label="Claude folder"
          value={state.folder}
          options={state.folders.map((f) => ({ value: f.path, label: f.name }))}
          onChange={(v) => v && reload(v)}
        />
      ) : null}
    </>
  )

  if (state.kind === 'broken')
    return (
      <PageLayout title="Shortcuts" className="sc" badge={badge}>
        <EmptyState
          title={`${DESKTOP_CONFIG_FILE} could not be read`}
          description={state.error}
          action={
            <Button icon={<FolderOpen size={14} />} onClick={() => void api.desktopShortcuts.reveal(state.folder).catch((e: unknown) => toast(errorMessage(e), { kind: 'error' }))}>
              Show in Finder
            </Button>
          }
        />
      </PageLayout>
    )
  return (
    <DeskEditor
      key={state.folder}
      badge={badge}
      state={state}
      onState={(s) => s.kind !== 'none' && setState(s)}
      onFailed={(e) => {
        toast(errorMessage(e), { kind: 'error' })
        reload()
      }}
    />
  )
}

/** A Mac-wide value as keycaps. */
function MacWideKeys({ v }: { v: MacWideValue }): JSX.Element {
  if (typeof v === 'object') return <Keys k={fromAccelerator(v.accelerator)} />
  const caps = v === 'double-tap-option' ? ['opt', 'opt'] : v === 'capslock' ? ['caps'] : v === 'double-tap-capslock' ? ['caps', 'caps'] : []
  return (
    <span className="sc-kg">
      {caps.map((c, i) => (
        <Kbd key={i}>{c}</Kbd>
      ))}
    </span>
  )
}

function DeskEditor({ badge, state, onState, onFailed }: { badge: ReactNode; state: Ok; onState: (s: DesktopState) => void; onFailed: (e: unknown) => void }): JSX.Element {
  const m: DkModel = useMemo(() => dkModel(state.catalogue, true), [state.catalogue])
  const eff = useMemo(() => overlay(state.custom, state.pending), [state.custom, state.pending])
  const E = useMemo(() => dkBoard(m, eff), [m, eff])
  const name = (id: string): string => m.byId[id]?.name ?? id
  const readOnly = state.latchOff
  const folder = state.folder
  const toast = useToast()
  const [toggled, setMods] = useState<Mods>({ cmd: true })
  const [held, setHeld] = useState<Mods>({})
  const mods = MODS.some((x) => held[x]) ? held : toggled
  const [sel, setSel] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [restarting, setRestarting] = useState<'ask' | 'busy' | null>(null)
  const [rec, setRecState] = useState<Rec | null>(null)
  const recRef = useRef<Rec | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout>>()
  const setRec = useCallback((r: Rec | null) => {
    recRef.current = r
    setRecState(r)
    if (!r) clearTimeout(timer.current)
  }, [])

  /* ---------------------------------------------------------------- writes */

  async function write(edit: DesktopEdit, done: string): Promise<void> {
    setBusy(true)
    try {
      const r: DesktopResult = await api.desktopShortcuts.edit(folder, edit)
      onState(r.state)
      const undo = r.undo
      if (undo)
        toast(r.written ? done : 'Waits for Claude to close', {
          kind: 'success',
          action: { label: 'Undo', onClick: () => void api.desktopShortcuts.edit(folder, undo).then((x) => onState(x.state), onFailed) }
        })
    } catch (e) {
      onFailed(e)
    } finally {
      setBusy(false)
    }
  }

  const apply = (r: Rec, key: string, replace = false): void => {
    setRec(null)
    if ('id' in r.target) void write({ op: 'assign', id: r.target.id, key, replace }, 'Saved')
  }

  /** Keep the recorded key: refused with the reason when Claude would drop it, asked when another action has it, else sent. */
  const commit = useCallback(() => {
    const r = recRef.current
    if (!r) return
    clearTimeout(timer.current)
    if (!r.parts.length) return setRec(null)
    if (r.parts.length > 1) return setRec({ ...r, err: 'Claude takes one key per action, with no chords.' })
    if ('pref' in r.target) {
      const acc = toAccelerator(r.parts[0])
      const why = acc ? macWideProblem(acc) : 'Claude cannot use this key here.'
      if (why || !acc) return setRec({ ...r, err: why ?? undefined })
      setRec(null)
      void write({ op: 'pref', pref: r.target.pref, value: { accelerator: acc } }, 'Saved')
      return
    }
    const key = dkNormalize(r.parts[0]) ?? r.parts[0]
    const why = dkProblem(m.cat, r.target.id, key)
    if (why) return setRec({ ...r, parts: [key], err: why })
    const others = dkClashes(m, eff, r.target.id, key)
    if (others.length) return setRec({ ...r, parts: [key], pending: { key, others } })
    apply(r, key)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [m, eff])

  useRecorderKeys({ recRef, setRec, setRecState, commit, timer, setHeld, single: true })

  /* ---------------------------------------------------------------- the board */

  const recording = !!rec && !rec.pending && !rec.err
  const combo = (k: string): string => [...MODS.filter((x) => mods[x]), k].join('+')
  const startRec = (target: Rec['target']): void => {
    setSel(null)
    setRec({ target, parts: [] })
  }
  const clickKey = (full: string): void => {
    if (recording && !rec.typing) {
      clearTimeout(timer.current)
      recRef.current = { ...rec, parts: [full] }
      commit()
      return
    }
    setSel(sel === full ? null : full)
  }
  const face = (full: string): KeyFace => {
    const a = E[full]
    const kept = dkKept(m.cat, full, a)
    const sh = { sel: sel === full, conf: rec?.pending?.key === full }
    if (kept) return { cls: 'locked', txt: kept, ...sh }
    if (a && dkFixed(m, a)) return { cls: 'locked', txt: name(a), ...sh }
    if (a) return { cls: 'used', txt: name(a), changed: !dkDefaults(m, a).includes(full), ...sh }
    return { cls: 'free', txt: '', ...sh }
  }

  /* ---------------------------------------------------------------- the line under the board */

  const giveOptions = [
    { value: '', label: 'Give it to…' },
    ...m.cat.actions.filter((a) => !dkFixed(m, a.id)).map((a) => ({ value: a.id, label: a.name, group: a.group }))
  ]
  let insp: JSX.Element
  if (recording && 'id' in rec.target)
    insp = (
      <span>
        Pick a key for <b>{name(rec.target.id)}</b> on the board or press it.
      </span>
    )
  else if (recording && 'pref' in rec.target)
    insp = (
      <span>
        Press the keys for <b>{MAC_WIDE_NAME[rec.target.pref]}</b>.
      </span>
    )
  else if (sel) {
    const a = E[sel]
    const kept = dkKept(m.cat, sel, a)
    if (kept)
      insp = (
        <>
          <Keys k={sel} />
          <span>{kept}. It cannot change.</span>
        </>
      )
    else if (a && (dkFixed(m, a) || readOnly))
      insp = (
        <>
          <Keys k={sel} />
          <span>
            <b>{name(a)}</b>. It cannot change.
          </span>
        </>
      )
    else if (a)
      insp = (
        <>
          <Keys k={sel} />
          <b>{name(a)}</b>
          <Button className="sc-sm" onClick={() => startRec({ id: a })}>
            Move to another key
          </Button>
          {a !== NEVER_OFF ? (
            <Button
              className="sc-sm"
              disabled={busy}
              onClick={() => {
                setSel(null)
                void write({ op: 'off', id: a }, 'Turned off')
              }}
            >
              Turn off
            </Button>
          ) : null}
        </>
      )
    else {
      // a free key Claude would drop for any action: say why instead of offering it
      const why = dkProblem(m.cat, '', dkNormalize(sel) ?? sel)
      insp = (
        <>
          <Keys k={sel} />
          {why ? (
            <span>{why}</span>
          ) : (
            <>
              <span>is free.</span>
              {!readOnly ? (
                <Select
                  className="sc-give"
                  aria-label="Give this key to an action"
                  value=""
                  options={giveOptions}
                  disabled={busy}
                  onChange={(v) => {
                    if (!v) return
                    setSel(null)
                    const key = dkNormalize(sel) ?? sel
                    const others = dkClashes(m, eff, v, key)
                    void write({ op: 'assign', id: v, key, replace: others.length > 0 }, 'Saved')
                  }}
                />
              ) : null}
            </>
          )}
        </>
      )
    }
  } else if (readOnly) insp = <span>Claude has custom keys off in this folder.</span>
  else
    insp = (
      <span className="sc-legend">
        <span>
          <i className="sc-sw sc-sw--used" />
          in use
        </span>
        <span>
          <i className="sc-sw sc-sw--locked" />
          kept by macOS or Claude
        </span>
        <span>
          <i className="sc-sw" />
          free
        </span>
      </span>
    )

  /* ---------------------------------------------------------------- rows */

  const slot = (mine: Rec, named: ReactNode = null): JSX.Element =>
    mine.typing ? (
      <>
        <TypedSlot
          placeholder="cmd+shift+k"
          onCancel={() => setRec(null)}
          onKeep={(v) => {
            const key = v.trim().toLowerCase()
            if (!key) return
            recRef.current = { ...mine, typing: false, parts: key.split(/\s+/) }
            commit()
          }}
        />
        <Button className="sc-sm" onClick={() => setRec(null)}>
          Cancel
        </Button>
      </>
    ) : (
      <>
        <span className="sc-slot">
          <em>Press keys</em>
        </span>
        {named}
        <Button className="sc-sm" onClick={() => setRec({ ...mine, typing: true })}>
          Type it
        </Button>
        <Button className="sc-sm" onClick={() => setRec(null)}>
          Cancel
        </Button>
      </>
    )

  const notice = (mine: Rec | null): JSX.Element | null => {
    if (mine?.pending) {
      const [first, ...more] = mine.pending.others
      const key = mine.pending.key
      return (
        <div className="sc-notice" role="alert">
          <Keys k={key} />
          <span>
            already runs <b>{name(first)}</b>
            {more.length ? ` and ${more.length} more` : ''}.
          </span>
          <span className="sc-acts">
            <Button className="sc-sm" onClick={() => setRec(null)}>
              Cancel
            </Button>
            <Button className="sc-sm" variant="primary" onClick={() => apply(mine, key, true)}>
              Replace
            </Button>
          </span>
        </div>
      )
    }
    if (mine?.err)
      return (
        <div className="sc-notice" role="alert">
          <span>{mine.err}</span>
          <span className="sc-acts">
            <Button className="sc-sm" onClick={() => setRec({ ...mine, err: undefined, parts: [] })}>
              Pick another
            </Button>
          </span>
        </div>
      )
    return null
  }

  // plain functions, not components: the rows must not remount on every draw (the typed field keeps its text)
  function row(id: string): JSX.Element {
    const fixed = dkFixed(m, id)
    const ks = dkKeys(m, eff, id)
    const ch = dkChanged(m, eff, id)
    const mine = rec && 'id' in rec.target && rec.target.id === id ? rec : null
    let keys: JSX.Element
    if (mine && !mine.pending && !mine.err) keys = slot(mine)
    else {
      const was = ch ? dkDefaults(m, id).filter((k) => !ks.includes(k)) : []
      keys = (
        <>
          {was.length ? (
            <span className="sc-was">
              {was.map((k) => (
                <Keys key={k} k={k} />
              ))}
            </span>
          ) : null}
          {fixed ? <span className="sc-lock">Fixed by Claude</span> : null}
          {ks.map((k) =>
            fixed || readOnly ? (
              <span key={k} className="sc-keystatic">
                <Keys k={k} />
              </span>
            ) : (
              <button key={k} type="button" className="sc-keybtn" title="Change this key" disabled={busy} onClick={() => startRec({ id })}>
                <Keys k={k} />
              </button>
            )
          )}
          {!fixed && !readOnly && !ks.length ? (
            <button type="button" className="sc-nokey" disabled={busy} onClick={() => startRec({ id })}>
              No key
            </button>
          ) : null}
          {ch && !fixed && !readOnly ? (
            <button type="button" className="sc-ico" title="Back to default" aria-label="Back to default" disabled={busy} onClick={() => void write({ op: 'reset', id }, 'Back to default')}>
              <RotateCcw size={13} strokeWidth={1.8} />
            </button>
          ) : null}
        </>
      )
    }
    return (
      <div className="sc-row" key={id} data-id={id}>
        <div className="sc-row__name">
          {ch ? <span className="sc-dot" title="Changed" /> : null}
          <b>{name(id)}</b>
        </div>
        <div className="sc-row__keys">{keys}</div>
        {notice(mine)}
      </div>
    )
  }

  function macRow(p: MacWidePref): JSX.Element {
    const v = macWideNow(state.prefs, state.pending, p)
    const ch = !sameValue(v, MAC_WIDE_DEFAULT[p])
    const mine = rec && 'pref' in rec.target && rec.target.pref === p ? rec : null
    const named = MAC_WIDE_NAMED[p]
      .filter((x) => !sameValue(x, v))
      .map((x) => (
        <Button
          key={x}
          className="sc-sm"
          onClick={() => {
            setRec(null)
            void write({ op: 'pref', pref: p, value: x }, x === 'off' ? 'Turned off' : 'Saved')
          }}
        >
          {x === 'off' ? 'Turn off' : <MacWideKeys v={x} />}
        </Button>
      ))
    let keys: JSX.Element
    if (mine && !mine.err) keys = slot(mine, named)
    else
      keys = (
        <>
          {v === 'off' ? (
            <button type="button" className="sc-nokey" disabled={busy} onClick={() => startRec({ pref: p })}>
              Off
            </button>
          ) : (
            <button type="button" className="sc-keybtn" title="Change this key" disabled={busy} onClick={() => startRec({ pref: p })}>
              <MacWideKeys v={v} />
            </button>
          )}
          {ch ? (
            <button type="button" className="sc-ico" title="Back to default" aria-label="Back to default" disabled={busy} onClick={() => void write({ op: 'pref', pref: p, value: false }, 'Back to default')}>
              <RotateCcw size={13} strokeWidth={1.8} />
            </button>
          ) : null}
        </>
      )
    return (
      <div className="sc-row" key={p} data-id={p}>
        <div className="sc-row__name">
          {ch ? <span className="sc-dot" title="Changed" /> : null}
          <b>{MAC_WIDE_NAME[p]}</b>
        </div>
        <div className="sc-row__keys">{keys}</div>
        {notice(mine)}
      </div>
    )
  }

  /* ---------------------------------------------------------------- the page */

  const n = m.cat.actions.filter((a) => a.id in eff && a.id !== 'send' && dkChanged(m, eff, a.id)).length + MAC_WIDE.filter((p) => !sameValue(macWideNow(state.prefs, state.pending, p), MAC_WIDE_DEFAULT[p])).length
  const waiting = Object.keys(state.pending.shortcuts).length + Object.keys(state.pending.prefs).length
  const groups = [MAC_WIDE_GROUP, ...m.cat.groups]

  return (
    <PageLayout
      title="Shortcuts"
      className="sc"
      badge={badge}
      actions={
        <>
          <span className="sc-path">{DESKTOP_CONFIG_FILE}</span>
          {n && !readOnly ? (
            <Button className="sc-sm" disabled={busy} onClick={() => void write({ op: 'resetAll' }, 'All shortcuts are back to default')}>
              Reset all {n}
            </Button>
          ) : null}
        </>
      }
    >
      {state.flushError ? (
        <div className="sc-notice" role="alert">
          {state.flushError}
        </div>
      ) : null}
      <div className={cx('sc-board', recording && 'sc-board--rec')}>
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
      </div>
      <div className="sc-insp">{insp}</div>
      {groups.map((g) => {
        const ids = g === MAC_WIDE_GROUP ? [] : m.cat.actions.filter((a) => a.group === g).map((a) => a.id)
        return (
          <section className="sc-list sc-grp" key={g} aria-label={g}>
            <header>
              <h3>{g}</h3>
              <span>{g === MAC_WIDE_GROUP ? MAC_WIDE.length : ids.length}</span>
            </header>
            <div className="sc-two">
              {g === MAC_WIDE_GROUP
                ? MAC_WIDE.map((p) => <Fragment key={p}>{macRow(p)}</Fragment>)
                : ids.map((id) => <Fragment key={id}>{row(id)}</Fragment>)}
            </div>
          </section>
        )
      })}
      {waiting ? (
        <div className="sc-pend" role="status">
          <span>
            {waiting} change{waiting === 1 ? '' : 's'} wait{waiting === 1 ? 's' : ''} for Claude to close
          </span>
          <span className="sc-pend__sp" />
          <Button className="sc-sm" disabled={busy} onClick={() => void api.desktopShortcuts.discard(folder).then(onState, onFailed)}>
            Discard
          </Button>
          {state.running ? (
            <Button className="sc-sm" disabled={busy} onClick={() => setRestarting('ask')}>
              Restart Claude
            </Button>
          ) : null}
        </div>
      ) : null}
      <ConfirmDialog
        open={restarting !== null}
        title="Restart Claude?"
        description="Claude closes, takes your changes and opens again. Sessions that are working stop."
        confirmLabel="Restart Claude"
        busy={restarting === 'busy'}
        onCancel={() => setRestarting(null)}
        onConfirm={() => {
          setRestarting('busy')
          void api.desktopShortcuts
            .restart(folder)
            .then(onState, onFailed)
            .finally(() => setRestarting(null))
        }}
      />
    </PageLayout>
  )
}
