import { Fragment, useEffect, useRef, useState, type MutableRefObject } from 'react'
import { KEY_NAMES } from '@shared/api/keybindings'
import { Button, Kbd } from '@/components'
import { cx } from '@/lib/cx'

/**
 * What both sides of Shortcuts (Claude Code in a terminal, the Claude desktop app) share: the drawn keyboard, keycaps,
 * the keyboard handling of the recorder and the typed field.
 */

export type Mods = Partial<Record<'ctrl' | 'alt' | 'shift' | 'cmd', boolean>>
export const MODS = ['ctrl', 'alt', 'shift', 'cmd'] as const
export const PAUSE_MS = 1300

/** [key, width, kind] */
type Cap = [string, number?, ('gap' | 'mod')?]
export const ROWS: Cap[][] = [
  [['escape', 1.4], ['', 5.2, 'gap'], ['pageup', 1.3], ['pagedown', 1.3], ['home', 1.3], ['end', 1.3], ['delete', 1.4]],
  [['`'], ['1'], ['2'], ['3'], ['4'], ['5'], ['6'], ['7'], ['8'], ['9'], ['0'], ['-'], ['='], ['backspace', 1.8]],
  [['tab', 1.5], ['q'], ['w'], ['e'], ['r'], ['t'], ['y'], ['u'], ['i'], ['o'], ['p'], ['['], [']'], ['\\', 1.3]],
  [['capslock', 1.8], ['a'], ['s'], ['d'], ['f'], ['g'], ['h'], ['j'], ['k'], ['l'], [';'], ["'"], ['enter', 2.05]],
  [['shift', 2.3, 'mod'], ['z'], ['x'], ['c'], ['v'], ['b'], ['n'], ['m'], [','], ['.'], ['/'], ['up', 1.2], ['shift', 1.5, 'mod']],
  [['ctrl', 1.5, 'mod'], ['alt', 1.5, 'mod'], ['cmd', 1.5, 'mod'], ['space', 5.6], ['left', 1.2], ['down', 1.2], ['right', 1.2]]
]

/** Named keys and punctuation by `event.code`; letters and digits come from KeyX / DigitN. */
const CODE: Record<string, string> = {
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
  Space: 'space',
  Escape: 'escape',
  Enter: 'enter',
  Tab: 'tab',
  Backspace: 'backspace',
  Delete: 'delete',
  ArrowUp: 'up',
  ArrowDown: 'down',
  ArrowLeft: 'left',
  ArrowRight: 'right',
  PageUp: 'pageup',
  PageDown: 'pagedown',
  Home: 'home',
  End: 'end'
}
export const MOD_KEYS = ['Control', 'Alt', 'Shift', 'Meta']

/** One press as a stroke (`ctrl+shift+k`); `fkeys`: F1…F19 count too (the desktop app takes them). */
export function stroke(e: KeyboardEvent, fkeys = false): string | null {
  const k = /^Key/.test(e.code) ? e.code.slice(3).toLowerCase() : /^Digit/.test(e.code) ? e.code.slice(5) : fkeys && /^F\d{1,2}$/.test(e.code) ? e.code.toLowerCase() : CODE[e.code]
  if (!k) return null
  return [e.ctrlKey && 'ctrl', e.altKey && 'alt', e.shiftKey && 'shift', e.metaKey && 'cmd', k].filter(Boolean).join('+')
}

const strokeParts = (s: string): string[] => (s.endsWith('++') ? [...s.slice(0, -2).split('+'), '+'] : s.split('+'))

/** A key or chord as keycaps, "then" between strokes. */
export function Keys({ k }: { k: string }): JSX.Element {
  return (
    <>
      {k.split(' ').map((p, i) => (
        <Fragment key={i}>
          {i > 0 ? <i className="sc-then">then</i> : null}
          <span className="sc-kg">
            {strokeParts(p).map((x, j) => (
              <Kbd key={j}>{KEY_NAMES[x] ?? x}</Kbd>
            ))}
          </span>
        </Fragment>
      ))}
    </>
  )
}

/** The recorder's state both sides share. */
export interface RecBase {
  parts: string[]
  typing?: boolean
  pending?: unknown
  err?: string
}

/**
 * Keyboard handling: while recording, each press is a stroke (Enter keeps, Esc cancels; `single`: the first stroke is
 * kept at once, else after a pause); otherwise the board follows the modifiers held down.
 */
export function useRecorderKeys<R extends RecBase>(o: {
  recRef: MutableRefObject<R | null>
  setRec: (r: R | null) => void
  setRecState: (r: R) => void
  commit: () => void
  timer: MutableRefObject<ReturnType<typeof setTimeout> | undefined>
  setHeld: (m: Mods) => void
  /** One stroke per key (no chords), F-keys included. */
  single?: boolean
}): void {
  const { recRef, setRec, setRecState, commit, timer, setHeld, single } = o
  useEffect(() => {
    const down = (e: KeyboardEvent): void => {
      const r = recRef.current
      const t = e.target as HTMLElement | null
      if (t?.matches?.('input, select, textarea')) return
      if (!r) {
        if (MOD_KEYS.includes(e.key)) setHeld({ ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, cmd: e.metaKey })
        return
      }
      if (r.pending || r.err) {
        // Esc closes the question as Cancel does
        if (e.key === 'Escape') setRec(null)
        return
      }
      if (r.typing) return
      e.preventDefault()
      e.stopPropagation()
      if (e.key === 'Escape' && !e.ctrlKey) return setRec(null)
      if (e.key === 'Enter' && r.parts.length && !e.ctrlKey && !e.altKey) return commit()
      // a held key repeats: one press is one stroke
      if (e.repeat) return
      const s = stroke(e, single)
      if (!s) return
      const next = { ...r, parts: [...r.parts, s] }
      recRef.current = next
      setRecState(next)
      clearTimeout(timer.current)
      if (single) return commit()
      timer.current = setTimeout(commit, PAUSE_MS)
    }
    const up = (e: KeyboardEvent): void => {
      if (MOD_KEYS.includes(e.key)) setHeld({ ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, cmd: e.metaKey })
    }
    // a modifier let go outside the window (cmd+tab) never sends its keyup
    const blur = (): void => setHeld({})
    window.addEventListener('keydown', down, true)
    window.addEventListener('keyup', up, true)
    window.addEventListener('blur', blur)
    return () => {
      window.removeEventListener('blur', blur)
      window.removeEventListener('keydown', down, true)
      window.removeEventListener('keyup', up, true)
    }
  }, [commit, setRec, recRef, setRecState, timer, setHeld, single])
  useEffect(() => () => clearTimeout(timer.current), [timer])
}

/** One key's look on the board. */
export interface KeyFace {
  cls: string
  txt: string
  changed?: boolean
  sel?: boolean
  conf?: boolean
}

/** The drawn keyboard: modifier keys toggle; every other key shows `face(full)` and calls `onKey(full)`. */
export function BoardRows({
  mods,
  onMod,
  combo,
  face,
  onKey
}: {
  mods: Mods
  onMod: (k: keyof Mods) => void
  combo: (k: string) => string
  face: (full: string) => KeyFace
  onKey: (full: string) => void
}): JSX.Element {
  return (
    <>
      {ROWS.map((row, ri) => (
        <div className="sc-brow" key={ri}>
          {row.map(([k, w = 1, kind], ki) => {
            if (kind === 'gap') return <span key={ki} style={{ flex: `${w} 0 0` }} />
            if (kind === 'mod')
              return (
                <button
                  key={ki}
                  type="button"
                  className={cx('sc-key', 'sc-key--mod', mods[k as keyof Mods] && 'sc-key--on')}
                  style={{ flex: `${w} 0 0` }}
                  aria-pressed={!!mods[k as keyof Mods]}
                  onClick={() => onMod(k as keyof Mods)}
                >
                  <b>{KEY_NAMES[k] ?? k}</b>
                </button>
              )
            const full = combo(k)
            const f = face(full)
            return (
              <button
                key={ki}
                type="button"
                className={cx('sc-key', `sc-key--${f.cls}`, f.changed && 'sc-key--chg', f.sel && 'sc-key--sel', f.conf && 'sc-key--conf')}
                style={{ flex: `${w} 0 0` }}
                title={full}
                onClick={() => onKey(full)}
              >
                <b>{KEY_NAMES[k] ?? k}</b>
                <span>{f.txt}</span>
              </button>
            )
          })}
        </div>
      ))}
    </>
  )
}

export function TypedSlot({ onKeep, onCancel, placeholder = 'ctrl+k ctrl+s' }: { onKeep: (v: string) => void; onCancel: () => void; placeholder?: string }): JSX.Element {
  const [v, setV] = useState('')
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => ref.current?.focus(), [])
  return (
    <span className="sc-slot sc-slot--has">
      <input
        ref={ref}
        value={v}
        placeholder={placeholder}
        aria-label="Type the keys"
        onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') onKeep(v)
          if (e.key === 'Escape') onCancel()
        }}
      />
      <Button className="sc-sm" onClick={() => onKeep(v)}>
        Keep
      </Button>
    </span>
  )
}
