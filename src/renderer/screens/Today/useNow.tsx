import { useEffect, useState } from 'react'
import type { ConnectParts, ConnectPreview } from '@shared/api/connect'
import type { LimitsState } from '@shared/api/limits'
import type { SessionsState } from '@shared/api/sessions'
import { LIMITS_STALE_MS, limitRows } from '@shared/limits'
import { Button, Card, ConfirmDialog, useToast } from '@/components'
import { ChangeDiff, ConnectSheet } from '@/components/ConnectSheet'
import { LimitMeter } from '@/components/live'
import { api, useApi, useEvent } from '@/lib/api'
import { Berths } from './Berths'

const REFRESH_MS = 60_000

export interface Now {
  /** The running sessions, or the button that connects them; null when there is nothing to draw. */
  sessions: JSX.Element | null
  /** Every limit window as Claude Code reported it; null when there is nothing to draw. */
  limits: JSX.Element | null
  dialogs: JSX.Element
}

/**
 * Claude Code right now, on Today: sessions waiting for you, working or done (from the session hooks) and every
 * limit window as Claude Code reported it (from the status line step). "Connect to Claude Code" adds both parts
 * in one write; Disconnect removes both. Re-reads when either part reports and once a minute, so "as of", resets and
 * waiting times stay true. `disconnect` (the navigation's seq) opens the Disconnect dialog, for the Hooks screen's
 * Claudock row. `onSessions` hears the running sessions, so Today lists each session once. Nothing on Windows, where
 * neither part runs yet.
 */
export function useNow({ disconnect, onSessions }: { disconnect?: number; onSessions?: (s: SessionsState) => void }): Now {
  const limits = useApi(() => api.limits.get(), [])
  const live = useApi(() => api.sessions.get(), [])
  // the line drawn across the stacks: set in the menu bar popover's alert settings
  const alerts = useApi(() => api.sessions.alertPrefs(), [])
  const [line, setLine] = useState<number | null>(null)
  useEffect(() => setLine(alerts.data?.contextLine ?? null), [alerts.data])
  useEvent('sessions:alertPrefs', (p) => setLine(p.contextLine))
  const [limitsState, setLimits] = useState<LimitsState | undefined>()
  const [sessionsState, setSessions] = useState<SessionsState | undefined>()
  const [now, setNow] = useState(Date.now())
  const [want, setWant] = useState<ConnectParts | null>(null)
  const [leaving, setLeaving] = useState<ConnectPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const toast = useToast()

  useEffect(() => setLimits(limits.data), [limits.data])
  useEffect(() => setSessions(live.data), [live.data])
  // a new reading moves "just now" and the waiting times along with it
  useEvent('limits:changed', (v) => {
    setNow(Date.now())
    setLimits(v)
  })
  useEvent('sessions:changed', (v) => {
    setNow(Date.now())
    setSessions(v)
  })
  const reloadLimits = limits.reload
  const reloadSessions = live.reload
  useEffect(() => {
    const t = setInterval(() => {
      setNow(Date.now())
      reloadLimits()
      reloadSessions()
    }, REFRESH_MS)
    return () => clearInterval(t)
  }, [reloadLimits, reloadSessions])

  const l = limitsState ?? limits.data
  const s = sessionsState ?? live.data
  const limitsOn = l?.step === 'on'
  const hooksOn = s?.hooks === 'on'
  // decide which buttons to offer only once both parts have answered, so a connected Today never flashes "Connect"
  const known = l !== undefined && s !== undefined
  const supported = known && l.step !== 'unsupported'
  useEffect(() => {
    if (s) onSessions?.(s)
  }, [s, onSessions])

  /** Open the sheet with these parts ticked (the ones that can still be added). */
  const openSheet = (parts: ConnectParts): void => setWant(parts)
  const refresh = (): void => {
    setNow(Date.now())
    reloadLimits()
    reloadSessions()
  }
  const askDisconnect = (): void => {
    void api.connect.previewDisconnect().then(setLeaving, (e: Error) => toast(e.message, { kind: 'error' }))
  }
  useEffect(() => {
    if (disconnect !== undefined) askDisconnect()
    // once per navigation; askDisconnect is recreated every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [disconnect])
  const run = async (fn: () => Promise<unknown>, done: string, close: () => void): Promise<void> => {
    setBusy(true)
    try {
      await fn()
      close()
      refresh()
      toast(done, { kind: 'success' })
    } catch (e) {
      toast((e as Error).message, { kind: 'error' })
    } finally {
      setBusy(false)
    }
  }

  const stale = limitsOn && l?.live ? now - l.live.at > LIMITS_STALE_MS : false
  const sessions = hooksOn ? (s?.sessions ?? []) : []
  const error = limits.error ?? live.error
  const dialogs = (
    <>
      <ConnectSheet want={want} onClose={() => setWant(null)} onConnected={refresh} />
      <ConfirmDialog
        open={leaving !== null}
        title="Disconnect from Claude Code"
        confirmLabel="Disconnect"
        busy={busy}
        description={leaving ? <ChangeDiff preview={leaving} parts={{ statusLine: true, hooks: true }} removing /> : null}
        onConfirm={() => void run(() => api.connect.disconnect(), 'Disconnected from Claude Code', () => setLeaving(null))}
        onCancel={() => setLeaving(null)}
      />
    </>
  )
  if (known && !supported && sessions.length === 0) return { sessions: null, limits: null, dialogs }

  const connect = supported && !limitsOn && !hooksOn
  return {
    dialogs,
    sessions: connect ? (
      <Card title="Running sessions and live limits">
        <Button variant="primary" onClick={() => openSheet({ statusLine: true, hooks: true })}>
          Connect to Claude Code
        </Button>
      </Card>
    ) : sessions.length > 0 ? (
      <Berths sessions={sessions} now={now} line={line} />
    ) : known && limitsOn && !hooksOn ? (
      <Card title="Running sessions">
        <Button onClick={() => openSheet({ statusLine: false, hooks: true })}>Show waiting sessions</Button>
      </Card>
    ) : null,
    limits:
      connect || (!error && !limitsOn && !hooksOn) ? null : (
        <section className="card lim today__limits" aria-label="Limits" aria-busy={(limits.loading && !l) || (live.loading && !s)}>
          {limitsOn ? (
            limitRows(l, now).map((row) => <LimitMeter key={row.key} row={row} at={l?.live?.at} stale={stale} now={now} />)
          ) : known && hooksOn ? (
            <Button onClick={() => openSheet({ statusLine: true, hooks: false })}>Show live limits</Button>
          ) : null}
          {error ? (
            <p className="find__error" role="alert">
              {error}
            </p>
          ) : null}
          {limitsOn || hooksOn ? (
            <button type="button" className="today__leave" onClick={askDisconnect}>
              Disconnect
            </button>
          ) : null}
        </section>
      )
  }
}
