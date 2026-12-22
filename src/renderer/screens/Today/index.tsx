import { useCallback, useEffect, useRef, useState } from 'react'
import { Share2 } from 'lucide-react'
import type { SessionsState } from '@shared/api/sessions'
import type { TodayDay, TodaySession } from '@shared/api/today'
import { formatBytes, formatCount } from '@shared/format'
import { formatTokens } from '@shared/limits'
import { Card, IconButton, PageLayout } from '@/components'
import { api, useApi, useEvent } from '@/lib/api'
import { cx } from '@/lib/cx'
import { clock } from '@/lib/dates'
import { useNav, type ScreenProps } from '@/lib/nav'
import { useFindings } from '../Storage/useFindings'
import { ShareDialog } from './ShareDialog'
import { useNow } from './useNow'
import './today.css'

const REFRESH_MS = 60_000
/** Sessions report every tool they run: today's list follows them at most this often. */
const FOLLOW_MS = 10_000

const HALF = /\s?[AP]M$/i
/** "2:00–2:30 PM", "11:40 AM–12:10 PM", "14:00–14:30": the half of the day is said once when both ends share it. */
function between(first: number, last: number): string {
  const [a, b] = [clock(first), clock(last)]
  if (last - first < 60_000) return a
  return `${HALF.exec(a)?.[0] === HALF.exec(b)?.[0] ? a.replace(HALF, '') : a}–${b}`
}

/**
 * The home screen (checklist item 10): what is running now as stacks of containers with today's other sessions below;
 * beside them the limits and the last 7 days of tokens. What to check or clear is a chip in the tools. `selectId`
 * 'disconnect' opens the Disconnect dialog (the Hooks screen's Claudock row); a Monday recap opens Share on its week.
 */
export default function TodayScreen({ selectId }: ScreenProps): JSX.Element {
  const { navigate, seq } = useNav()
  const today = useApi(() => api.today.get(), [])
  const wrapped = useApi(() => api.overview.wrapped(), [])
  const found = useFindings()
  // rules saved in projects that hold a secret (Permissions › Projects › To check): a chip while there are any
  const rules = useApi(() => api.permissions.projectRules(), [])
  const [toCheck, setToCheck] = useState(0)
  useEffect(() => setToCheck(rules.data?.toCheck ?? 0), [rules.data])
  useEvent('permissions:rules', (p) => setToCheck(p.toCheck))
  /** The Share dialog, on a week (null: this one). */
  const [sharing, setSharing] = useState<{ week: string | null } | null>(null)
  const [live, setLive] = useState<Set<string>>(new Set())

  const reload = today.reload
  const loadedAt = useRef(Date.now())
  const follow = useCallback(() => {
    if (Date.now() - loadedAt.current < FOLLOW_MS) return
    loadedAt.current = Date.now()
    reload()
  }, [reload])
  useEffect(() => {
    const t = setInterval(() => {
      loadedAt.current = Date.now()
      reload()
    }, REFRESH_MS)
    return () => clearInterval(t)
  }, [reload])
  useEvent('sessions:changed', follow)
  // a Monday recap clicked: main keeps its week until this profile's Today asks (on opening, or navigated here again)
  useEffect(() => {
    let stale = false
    api.overview.takeShare().then(
      (w) => void (w && !stale && setSharing({ week: w })),
      () => undefined
    )
    return () => {
      stale = true
    }
  }, [seq])
  const onSessions = useCallback((s: SessionsState) => setLive(new Set(s.hooks === 'on' ? s.sessions.map((x) => x.id) : [])), [])

  const t = today.data
  const earlier = t ? t.sessions.filter((s) => !live.has(s.id)) : []
  const flagged = found.findings.reduce((n, f) => n + (f.bytes ?? 0), 0)
  const look = found.findings.length > 0 ? (flagged > 0 ? `${formatBytes(flagged)} to clear` : `${formatCount(found.findings.length)} to look at`) : null
  const now = useNow({ disconnect: selectId === 'disconnect' ? seq : undefined, onSessions })

  return (
    <PageLayout
      title="Today"
      actions={
        <>
          {toCheck > 0 ? (
            <button type="button" className="chip chip--button today__chip" onClick={() => navigate('permissions', 'projects:to-check')}>
              {toCheck === 1 ? '1 rule to check' : `${formatCount(toCheck)} rules to check`}
            </button>
          ) : null}
          {look ? (
            <button type="button" className="chip chip--button today__chip" onClick={() => navigate('storage')}>
              {look}
            </button>
          ) : null}
          <IconButton
            variant="secondary"
            aria-label="Share"
            icon={<Share2 aria-hidden />}
            onClick={() => setSharing({ week: null })}
            disabled={!wrapped.data?.total && !t?.days.some((d) => d.tokens > 0)}
          />
        </>
      }
    >
      <div className="today">
        <div className="today__col">
          {now.sessions}
          {today.error ? (
            <p className="find__error" role="alert">
              {today.error}
            </p>
          ) : t && t.sessions.length === 0 ? (
            <Card title="No sessions yet today" />
          ) : earlier.length > 0 ? (
            <Card
              title={
                <>
                  {live.size > 0 ? 'Earlier today' : 'Sessions today'} <span className="today__count">{formatCount(earlier.length)}</span>
                </>
              }
            >
              <ul className="hist" aria-label="Today's sessions">
                {earlier.map((s) => (
                  <HistoryRow key={s.id} s={s} onOpen={() => navigate('projects', `${s.projectId}/${s.id}`)} />
                ))}
              </ul>
            </Card>
          ) : null}
        </div>
        <div className="today__col">
          {now.limits}
          <Card title={<span aria-live="polite">{t ? `${formatTokens(t.tokens)} tokens today` : 'Tokens today'}</span>}>{t ? <Week days={t.days} /> : <div className="week" aria-hidden />}</Card>
        </div>
      </div>
      {now.dialogs}
      <ShareDialog open={sharing !== null} stats={wrapped.data} week={sharing?.week ?? null} onClose={() => setSharing(null)} />
    </PageLayout>
  )
}

/** One of today's sessions; opens its transcript in Projects. */
function HistoryRow({ s, onOpen }: { s: TodaySession; onOpen: () => void }): JSX.Element {
  return (
    <li>
      <button type="button" className="hist__row" onClick={onOpen}>
        <span className="hist__name">{s.title || s.folder}</span>
        <span className="hist__folder">{s.title ? s.folder : ''}</span>
        <span className="hist__time">{between(s.first, s.last)}</span>
        <span className="hist__tokens">
          {formatTokens(s.tokens)}
          <span className="sr-only"> tokens</span>
        </span>
      </button>
    </li>
  )
}

/** Tokens per day for the last 7 days, to scale, today lit. */
function Week({ days }: { days: TodayDay[] }): JSX.Element {
  const max = Math.max(1, ...days.map((d) => d.tokens))
  const named = days.map((d, i) => {
    const [y, m, day] = d.date.split('-').map(Number)
    const date = new Date(y, m - 1, day)
    return { ...d, short: date.toLocaleDateString(undefined, { weekday: 'narrow' }), long: date.toLocaleDateString(undefined, { weekday: 'long' }), today: i === days.length - 1 }
  })
  return (
    <figure className="week" role="img" aria-label={`Tokens this week: ${named.map((d) => `${d.long} ${formatTokens(d.tokens)}`).join(', ')}`}>
      {named.map((d) => (
        <span key={d.date} className={cx('week__day', d.today && 'week__day--today')} title={`${d.long}: ${formatTokens(d.tokens)} tokens`}>
          <span className="week__track">
            <i style={{ height: `${(d.tokens / max) * 100}%` }} />
          </span>
          {d.short}
        </span>
      ))}
    </figure>
  )
}
