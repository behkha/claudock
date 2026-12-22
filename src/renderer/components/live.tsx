import type { LiveSession } from '@shared/api/sessions'
import { formatResetTime, formatTokens, type LimitRow } from '@shared/limits'
import { activityText, waitText } from '@shared/sessions'
import { api } from '@/lib/api'
import { cx } from '@/lib/cx'
import { Badge } from './Badge'
import { useToast } from './Toast'
import './live.css'

/**
 * Claude Code right now, in parts Today and the menu bar popover share: a running session (waiting for you, working
 * or done) and one limit window.
 */

const time = (ms: number): string => new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })

/** "now", "4 min", "2 h". */
export function waited(ms: number): string {
  const min = Math.floor(ms / 60_000)
  if (min < 1) return 'now'
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h`
}

/** "just now", "4 min ago", "2 h ago". */
const ago = (ms: number): string => (ms < 60_000 ? 'just now' : `${waited(ms)} ago`)

/** One piece of a session's bar is this many tokens of context; a bar has twenty. */
const PIECE = 50_000
const PIECES = 20

/**
 * One session, named as Claude Code names it, with its state as a pill. The second line says where it runs, what it
 * needs or did last, and the context it carries, which the bar draws in pieces of 50k tokens. With `line` set (the
 * alert setting "A session's context reaches"), a mark stands on the bar at it, and the number turns strong at or over
 * it. Clicking the row brings its terminal app forward.
 */
export function SessionRow({ s, now, line = null }: { s: LiveSession; now: number; line?: number | null }): JSX.Element {
  const toast = useToast()
  const show = (): void => void api.sessions.show(s.id).catch((e: Error) => toast(e.message, { kind: 'error' }))
  const what = s.status === 'waiting' ? waitText(s) : s.status === 'working' && s.activity ? `${activityText(s.activity.tool)} ${ago(now - s.activity.at)}` : null
  const label = s.title ?? s.name
  // beside the title: the profile (when the list holds several) and the folder
  const where = [s.profile, s.title ? s.name : null].filter(Boolean).join(' · ')
  const size = s.context === null ? null : formatTokens(s.context)
  const over = line !== null && s.context !== null && s.context >= line
  return (
    <li>
      <button
        type="button"
        className={cx('cc__row', `cc__row--${s.status}`)}
        onClick={show}
        title={s.cwd ?? undefined}
        aria-label={`${label}${where ? ` in ${where}` : ''}, ${s.status === 'waiting' ? `waiting ${waited(now - s.since)}` : s.status}${what ? `: ${what}` : ''}${size ? `, context ${size} tokens` : ''}`}
      >
        <span className="cc__name">{label}</span>
        <Badge tone={s.status === 'waiting' ? 'waiting' : s.status === 'done' ? 'success' : 'neutral'}>
          {s.status === 'waiting' ? `Needs you · ${waited(now - s.since)}` : s.status === 'done' ? 'Done' : 'Working'}
        </Badge>
        <span className="cc__what">
          {where ? <span className="cc__folder">{where}</span> : null}
          {what ? <span className="cc__did">{what}</span> : null}
          {size ? <span className={cx('cc__size', over && 'cc__size--over')}>{size}</span> : null}
        </span>
        {s.context !== null ? (
          <span className="cc__bar" aria-hidden>
            {Array.from({ length: PIECES }, (_, i) => (
              <i key={i} className={(i + 0.5) * PIECE < (s.context ?? 0) ? 'is-full' : undefined} />
            ))}
            {line !== null && line < PIECE * PIECES ? <span className="cc__line" style={{ left: `${(line / (PIECE * PIECES)) * 100}%` }} /> : null}
          </span>
        ) : null}
      </button>
    </li>
  )
}

const LIMIT_PIECES = 20

/**
 * One limit window (a row of `limitRows()`), from what Claude Code really recorded: "Limit reached" with the reset time
 * when it refused a request, else the percentage it sent to the status line with a meter, else this window's tokens
 * from the transcripts (sessions in the Claude desktop app never run the status line).
 */
export function LimitMeter({
  row,
  at,
  stale,
  now
}: {
  row: LimitRow
  /** When Claude Code last sent percentages. */
  at: number | undefined
  stale: boolean
  now: number
}): JSX.Element {
  const { name: label, shown, tokens } = row
  const span = row.tokenSpan ?? ''
  if (shown.kind === 'tokens') {
    const value = tokens === null ? '–' : formatTokens(tokens)
    return (
      <div className="lim__meter" role="group" aria-label={`${label} limit: ${value} tokens in the ${span}`}>
        <div className="lim__top">
          <span className="lim__name">{label}</span>
          <b className={cx(tokens === null && 'lim__none')}>
            {value}
            <small className="lim__unit">tokens</small>
          </b>
        </div>
        <div className="lim__foot">{span.charAt(0).toUpperCase() + span.slice(1)}</div>
      </div>
    )
  }
  const reached = shown.kind === 'reached'
  const percent = reached ? 100 : shown.view.percent
  const fill = reached ? 100 : shown.view.fill
  const resetsAt = reached ? shown.resetsAt : (shown.view.resetsAt ?? now)
  const pieces = Math.max(percent ? 1 : 0, Math.round((fill / 100) * LIMIT_PIECES))
  const foot = `Resets ${formatResetTime(resetsAt, now)}${!reached && stale && at ? ` · as of ${time(at)}` : ''}`
  return (
    <div className="lim__meter">
      <div className="lim__top">
        <span className="lim__name">{label}</span>
        <b className={cx(reached && 'lim__reached')}>
          {reached ? (
            'Limit reached'
          ) : percent === null ? (
            '–'
          ) : (
            <>
              {percent}
              <small className="lim__unit">%</small>
            </>
          )}
        </b>
      </div>
      <div
        className={cx('lim__track', reached ? 'lim__track--reached' : stale && 'lim__track--stale')}
        role="meter"
        aria-label={`${label} limit`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={reached ? undefined : (percent ?? undefined)}
        aria-valuetext={reached ? `Limit reached, ${foot}` : `${percent}% used, ${foot}`}
      >
        {Array.from({ length: LIMIT_PIECES }, (_, i) => (
          <i key={i} className={i < pieces ? 'is-full' : undefined} />
        ))}
      </div>
      <div className="lim__foot">{foot}</div>
    </div>
  )
}
