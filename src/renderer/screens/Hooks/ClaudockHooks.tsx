import type { HookEntry } from '@shared/api/hooks'
import { Button, DetailPane } from '@/components'

/**
 * Claudock's own hooks (Connect to Claude Code), as one read-only entry. They are added and removed together, so the
 * only action is Disconnect, which opens the Disconnect dialog on Today.
 */
export function ClaudockHooks({
  entries,
  filePath,
  fileName,
  onDisconnect
}: {
  entries: HookEntry[]
  filePath: string
  fileName: string
  onDisconnect: () => void
}): JSX.Element {
  return (
    <DetailPane
      title="Connect to Claude Code"
      path={filePath}
      reveal={fileName}
      actions={<Button onClick={onDisconnect}>Disconnect…</Button>}
    >
      <dl className="hk-ours">
        {entries.map((e) => (
          <div key={e.id} className="hk-ours__row">
            <dt>{e.event}</dt>
            <dd>{e.matcher ?? 'All'}</dd>
          </div>
        ))}
      </dl>
    </DetailPane>
  )
}
