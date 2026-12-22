import { formatCount, formatDateTime, tildify } from '@shared/format'
import { Button, DetailPane, EmptyState, Spinner, useToast } from '@/components'
import { api, useApi } from '@/lib/api'

export function HistoryDetail({ id, home }: { id: number; home: string }): JSX.Element {
  const toast = useToast()
  const res = useApi(() => api.history.get(id), [id])
  const { error, loading } = res
  // useApi keeps the previous entry while the next one loads or fails: never show or copy another entry's prompt
  const data = loading || error ? undefined : res.data

  if (error) {
    return <EmptyState title="Entry not found" description={error} />
  }
  if (!data) {
    return (
      <DetailPane title="Prompt">
        <Spinner />
      </DetailPane>
    )
  }

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(data!.display)
      toast('Copied the prompt.', { kind: 'success' })
    } catch {
      toast('Could not copy. Select the text and copy it by hand.', { kind: 'error' })
    }
  }

  return (
    <DetailPane
      title={formatDateTime(data.ts)}
      facts={[
        ['Length', `${formatCount(data.display.length)} characters`],
        data.pasted > 0 && ['Pasted', `${formatCount(data.pasted)} (${data.pastedKinds.join(', ')})`],
        !!data.sessionId && ['Session', <span className="his-mono selectable">{data.sessionId}</span>]
      ]}
      path={data.project ? tildify(data.project, home) : undefined}
      pathName="Project"
      reveal={false}
      actions={
        <Button variant="primary" onClick={() => void copy()}>
          Copy prompt
        </Button>
      }
    >
      <pre className="his-prompt selectable">{data.display}</pre>
    </DetailPane>
  )
}
