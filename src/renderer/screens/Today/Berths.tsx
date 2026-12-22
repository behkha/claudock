import { useEffect, useRef } from 'react'
import type { LiveSession } from '@shared/api/sessions'
import { formatTokens } from '@shared/limits'
import { activityText, waitText } from '@shared/sessions'
import { Badge, useToast } from '@/components'
import { waited } from '@/components/live'
import { api } from '@/lib/api'
import { cx } from '@/lib/cx'
import { clock } from '@/lib/dates'
import './berths.css'

/** One container is this many tokens of context. */
const CONTAINER = 25_000
/** A stack is drawn this many containers tall, or taller when a session carries more: a scale, not a model's window. */
const CONTAINERS = 40

const STATE = { waiting: 'Needs you', working: 'Working', done: 'Done' } as const

function fact(s: LiveSession, now: number): string {
  if (s.status === 'waiting') return `${waitText(s)} · ${waited(now - s.since)}`
  if (s.status === 'done') return `Finished ${clock(s.since)}`
  if (!s.activity) return `Started ${waited(now - s.since)}${now - s.since < 60_000 ? '' : ' ago'}`
  const ms = now - s.activity.at
  return `${activityText(s.activity.tool)} ${ms < 60_000 ? 'just now' : `${waited(ms)} ago`}`
}

/**
 * The running sessions, each a stack of containers: what it carries in its context, filled from the bottom, one
 * container for 25k tokens. The ones that wait for you are clay and lead (`SessionsState` already sorts them so); a
 * dashed line runs at the context alert when one is set, and a session at or over it has a strong figure. With more
 * than three, the next stack shows its edge. A click anywhere on a berth brings its terminal forward.
 */
export function Berths({ sessions, now, line }: { sessions: LiveSession[]; now: number; line: number | null }): JSX.Element {
  const toast = useToast()
  const show = (id: string): void => void api.sessions.show(id).catch((e: Error) => toast(e.message, { kind: 'error' }))
  // a session that starts to wait comes first: the row goes back to its start so it is in view
  const row = useRef<HTMLUListElement>(null)
  const waits = sessions
    .filter((s) => s.status === 'waiting')
    .map((s) => s.id)
    .join()
  useEffect(() => {
    if (waits) row.current?.scrollTo({ left: 0 })
  }, [waits])
  // a session alone gets the whole width: the same containers, wider than tall
  const across = sessions.length === 1 ? 10 : 5
  const most = Math.max(0, ...sessions.map((s) => s.context ?? 0), line ?? 0)
  const rows = Math.max(CONTAINERS, Math.ceil(most / CONTAINER / across) * across) / across
  return (
    <ul ref={row} className="berths" aria-label="Running sessions" style={{ '--across': across, '--rows': rows, '--shown': sessions.length > 3 ? 3.3 : sessions.length } as React.CSSProperties}>
      {sessions.map((s, i) => {
        const waiting = s.status === 'waiting'
        const name = s.title ?? s.name
        const over = line !== null && s.context !== null && s.context >= line
        const size = s.context === null ? null : /^([\d.]+)(\D*)$/.exec(formatTokens(s.context))
        const open = (
          <button type="button" className={waiting ? 'btn btn--primary berth__open' : 'berth__name berth__open'} title={s.cwd ?? undefined} onClick={() => show(s.id)}>
            {waiting ? (
              <>
                Open terminal<span className="sr-only">, {name}</span>
              </>
            ) : (
              name
            )}
          </button>
        )
        return (
          <li key={s.id} className={cx('berth', `berth--${s.status}`, over && 'berth--over')}>
            <div className="berth__top">
              {size ? (
                <span className="berth__fig" title="Tokens of context">
                  {size[1]}
                  <small>{size[2]}</small>
                  <span className="sr-only"> tokens of context</span>
                </span>
              ) : null}
              <Badge tone={waiting ? 'waiting' : s.status === 'done' ? 'success' : 'neutral'}>{STATE[s.status]}</Badge>
            </div>
            <Stack tokens={s.context ?? 0} across={across} rows={rows} line={line} labelled={i === Math.min(3, sessions.length) - 1} />
            <h2 className="berth__title">{waiting ? name : open}</h2>
            <p className="berth__fact">
              {s.title ? `${s.name} · ` : ''}
              {fact(s, now)}
            </p>
            {waiting ? open : null}
          </li>
        )
      })}
    </ul>
  )
}

function Stack({ tokens, across, rows, line, labelled }: { tokens: number; across: number; rows: number; line: number | null; labelled: boolean }): JSX.Element {
  const load = tokens / CONTAINER
  return (
    <div className="berth__stack" aria-hidden>
      {Array.from({ length: across * rows }, (_, i) => {
        // the grid runs from the top left; the load from the bottom left
        const k = (rows - 1 - Math.floor(i / across)) * across + (i % across)
        const part = Math.min(1, Math.max(0, load - k))
        return <i key={i} className={part === 1 ? 'is-full' : part > 0 ? 'is-part' : undefined} style={part > 0 && part < 1 ? ({ '--part': `${Math.max(12, part * 100)}%` } as React.CSSProperties) : undefined} />
      })}
      {line !== null ? (
        <span className="berth__line" style={{ bottom: `${(line / CONTAINER / across / rows) * 100}%` }}>
          {labelled ? <span>Alert at {formatTokens(line)}</span> : null}
        </span>
      ) : null}
    </div>
  )
}
