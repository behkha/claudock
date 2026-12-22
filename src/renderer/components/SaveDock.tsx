import { createPortal } from 'react-dom'
import { cx } from '@/lib/cx'
import { Button } from './Button'

export interface SaveDockProps {
  /** What waits: "Unsaved changes" (default), "2 changes", "New hook". */
  label?: string
  /** Why it can't be saved right now, in place of the label. */
  problem?: string | null
  saveLabel?: string
  discardLabel?: string
  saving?: boolean
  disabled?: boolean
  /** Without it the bar only offers to discard. */
  onSave?: () => void
  onDiscard: () => void
  className?: string
}

/** The dark bar at the foot of the window while the open screen holds edits. Render it only then: it is the "unsaved" mark. */
export function SaveDock({ label = 'Unsaved changes', problem, saveLabel = 'Save', discardLabel = 'Discard', saving, disabled, onSave, onDiscard, className }: SaveDockProps): JSX.Element {
  return createPortal(
    <div className={cx('save-dock', className)} role="region" aria-label="Unsaved changes">
      <span className="save-dock__label" role="status" title={problem ?? undefined}>
        {problem ?? label}
      </span>
      <Button onClick={onDiscard} disabled={saving}>
        {discardLabel}
      </Button>
      {onSave ? (
        <Button variant="primary" onClick={onSave} loading={saving} disabled={disabled || !!problem}>
          {saveLabel}
        </Button>
      ) : null}
    </div>,
    document.body
  ) as JSX.Element
}
