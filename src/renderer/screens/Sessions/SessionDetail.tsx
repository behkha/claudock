import { useCallback, useState } from 'react'
import type { ArchivedSession } from '@shared/api/archive'
import { formatBytes, formatCount, formatDateTime, tildify } from '@shared/format'
import { Button, ConfirmDialog, DetailPane, useToast, type Fact } from '@/components'
import { api } from '@/lib/api'
import { clock, shortWhen } from '@/lib/dates'
import { useHome } from '@/lib/hooks'
import { Transcript } from '../Projects/Transcript'
import { projectName } from './names'

interface Props {
  session: ArchivedSession
  /** Byte offset of a search hit to open the transcript at. */
  focusOffset?: number
  /** A deleted session was put back in Claude Code's folder. */
  onChanged: () => void
  onTrashed: () => void
}

function facts(s: ArchivedSession): Fact[] {
  const start = s.startMs
  const end = s.endMs ?? start
  const sameDay = start !== null && end !== null && new Date(start).toDateString() === new Date(end).toDateString()
  return [
    ['Project', projectName(s)],
    ['Started', <span title={formatDateTime(start ?? s.mtimeMs)}>{when(start ?? s.mtimeMs)}</span>],
    end !== null && end !== start && ['Ended', <span title={formatDateTime(end)}>{sameDay ? clock(end) : when(end)}</span>],
    ['Messages', formatCount(s.messages)],
    ['On disk', formatBytes(s.bytes)],
    s.archived && ['Kept by', 'Archive']
  ]
}

/** Today by its time alone, any other day with it: "1:49 PM", "Dec 3, 1:49 PM". */
function when(ms: number): string {
  const short = shortWhen(ms)
  return short === clock(ms) ? short : `${short}, ${clock(ms)}`
}

export function SessionDetail({ session, focusOffset, onChanged, onTrashed }: Props): JSX.Element {
  const toast = useToast()
  const home = useHome()
  const [command, setCommand] = useState<string | null>(null)
  const [busy, setBusy] = useState<'resume' | 'export' | 'trash' | null>(null)
  const [confirm, setConfirm] = useState(false)
  const read = useCallback((offset: number, limit: number) => api.archive.read(session.key, offset, limit), [session.key])

  async function resume(): Promise<void> {
    setBusy('resume')
    try {
      const r = await api.archive.resume(session.key)
      setCommand(r.command)
      if (r.restored) onChanged()
      toast(r.restored ? 'Copied · put back in Claude Code’s folder' : 'Copied resume command', { kind: 'success' })
    } catch (e) {
      toast((e as Error).message, { kind: 'error' })
    } finally {
      setBusy(null)
    }
  }

  async function exportMarkdown(): Promise<void> {
    setBusy('export')
    try {
      const r = await api.archive.exportMarkdown(session.key)
      if (r) toast(`Exported to ${tildify(r.path, home)}`, { kind: 'success' })
    } catch (e) {
      toast((e as Error).message, { kind: 'error' })
    } finally {
      setBusy(null)
    }
  }

  async function trash(): Promise<void> {
    setBusy('trash')
    try {
      await api.archive.trash(session.key)
      setConfirm(false)
      toast('Moved to Trash', { kind: 'success' })
      onTrashed()
    } catch (e) {
      toast((e as Error).message, { kind: 'error' })
    } finally {
      setBusy(null)
    }
  }

  const title = session.title || 'Untitled session'
  return (
    <>
      <DetailPane
        className="ses-detail"
        title={title}
        facts={facts(session)}
        path={session.cwd ?? undefined}
        pathName="Folder"
        reveal={false}
        actions={
          <>
            <Button variant="primary" loading={busy === 'resume'} disabled={busy !== null} onClick={() => void resume()}>
              Copy resume command
            </Button>
            <Button loading={busy === 'export'} disabled={busy !== null} onClick={() => void exportMarkdown()}>
              Export…
            </Button>
            <Button variant="danger" disabled={busy !== null} onClick={() => setConfirm(true)}>
              Move to Trash
            </Button>
          </>
        }
      >
        {command ? <code className="ses-cmd selectable">{command}</code> : null}
        <Transcript source={session.key} read={read} focusOffset={focusOffset} />
      </DetailPane>
      <ConfirmDialog
        open={confirm}
        tone="danger"
        title="Move this session to Trash?"
        description={`“${title}” · ${formatBytes(session.bytes)}`}
        confirmLabel="Move to Trash"
        busy={busy === 'trash'}
        onConfirm={() => void trash()}
        onCancel={() => setConfirm(false)}
      />
    </>
  )
}
