import { useEffect, useState } from 'react'
import { History as HistoryIcon } from 'lucide-react'
import type { SettingsFileName, SettingsHistoryItem } from '@shared/api/settings'
import { formatBytes, formatDateTime } from '@shared/format'
import { Button, ConfirmDialog, DiffView, EmptyState, ListRow, Spinner } from '@/components'
import { api } from '@/lib/api'
import { shortWhen } from '@/lib/dates'

export interface HistoryViewProps {
  file: SettingsFileName
  /** The saved file on disk (not the unsaved draft). */
  current: string
  dirty: boolean
  /** Bumped after a save or restore so the list refreshes. */
  version: number
  onRestore: (id: string, label: string) => Promise<void>
}

export function HistoryView({ file, current, dirty, version, onRestore }: HistoryViewProps): JSX.Element {
  const [items, setItems] = useState<SettingsHistoryItem[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [text, setText] = useState<string | null>(null)
  const [textError, setTextError] = useState<string | null>(null)
  const [confirm, setConfirm] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    setError(null)
    api.settings.history(file).then(
      (r) => {
        if (!live) return
        setItems(r)
        setSelected((s) => (s && r.some((i) => i.id === s) ? s : (r[0]?.id ?? null)))
      },
      (e: Error) => live && setError(e.message)
    )
    return () => {
      live = false
    }
  }, [file, version])

  useEffect(() => {
    if (!selected) return setText(null)
    let live = true
    setText(null)
    setTextError(null)
    api.settings.readHistory(file, selected).then(
      (t) => live && setText(t),
      (e: Error) => live && setTextError(e.message)
    )
    return () => {
      live = false
    }
  }, [file, selected])

  if (error) return <EmptyState title="Could not load history" description={error} />
  if (!items) {
    return (
      <div className="st-center">
        <Spinner />
      </div>
    )
  }
  if (items.length === 0) {
    return (
      <EmptyState
        icon={<HistoryIcon />}
        title="No earlier versions yet"
      />
    )
  }
  const item = items.find((i) => i.id === selected) ?? null

  return (
    <div className="st-history">
      <ul role="list" className="st-history__list" aria-label={`Earlier versions of ${file}`}>
        {items.map((i) => (
          <ListRow
            key={i.id}
            title={i.label}
            subtitle={[i.kind === 'snapshot' ? null : 'Loose copy', i.size === null ? null : formatBytes(i.size)].filter(Boolean).join(' · ') || undefined}
            meta={shortWhen(Date.parse(i.at))}
            selected={i.id === selected}
            onSelect={() => setSelected(i.id)}
          />
        ))}
      </ul>
      <div className="card st-history__detail">
        {item ? (
          <>
            <div className="st-history__bar">
              <h2>{formatDateTime(item.at)}</h2>
              <Button disabled={text === null} onClick={() => setConfirm(true)}>
                Restore
              </Button>
            </div>
            {textError ? (
              <p className="st-error" role="alert">
                {textError}
              </p>
            ) : text === null ? (
              <div className="st-center">
                <Spinner />
              </div>
            ) : (
              <DiffView before={current} after={text} beforeLabel={dirty ? 'Saved file' : 'Current'} afterLabel={item.kind === 'snapshot' ? 'Snapshot' : item.label} context={4} />
            )}
          </>
        ) : null}
      </div>
      <ConfirmDialog
        open={confirm}
        busy={busy}
        title={`Restore ${file}?`}
        description={
          <>
            <p>
              This puts back the version from {item ? formatDateTime(item.at) : ''}. The file as it is now is kept as a snapshot first.
            </p>
            {dirty ? <p>Your unsaved edits to {file} will be dropped.</p> : null}
          </>
        }
        confirmLabel="Restore"
        onCancel={() => setConfirm(false)}
        onConfirm={() => {
          if (!item) return
          setBusy(true)
          onRestore(item.id, item.label).finally(() => {
            setBusy(false)
            setConfirm(false)
          })
        }}
      />
    </div>
  )
}
