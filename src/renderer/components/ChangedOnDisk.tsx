import { Button } from './Button'

export interface ChangedOnDiskProps {
  file: string
  /** There are unsaved edits: saving waits for a choice. */
  dirty: boolean
  onReload: () => void
  onKeep: () => void
}

/** The open file changed on disk while it was open here. */
export function ChangedOnDisk({ file, dirty, onReload, onKeep }: ChangedOnDiskProps): JSX.Element {
  return (
    <div className="changed" role="alert">
      <span className="changed__text">
        {file} changed on disk.{dirty ? ' Keep your edits and they replace the newer version, which stays in Backups.' : null}
      </span>
      <Button onClick={onReload}>{dirty ? 'Drop my edits' : 'Reload'}</Button>
      {dirty ? <Button onClick={onKeep}>Keep my edits</Button> : null}
    </div>
  )
}
