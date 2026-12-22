import { createPortal } from 'react-dom'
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
  onSave: () => void
  onDiscard: () => void
}

/** The dark bar at the foot of the window while the open screen holds edits. Render it only then: it is the "unsaved" mark. */
export function SaveDock({ label = 'Unsaved changes', problem, saveLabel = 'Save', discardLabel = 'Discard', saving, disabled, onSave, onDiscard }: SaveDockProps): JSX.Element {
  return createPortal(
    <div className="save-dock" role="region" aria-label="Unsaved changes">
      <span className="save-dock__label" role="status">
        {problem ?? label}
      </span>
      <Button onClick={onDiscard} disabled={saving}>
        {discardLabel}
      </Button>
      <Button variant="primary" onClick={onSave} loading={saving} disabled={disabled || !!problem}>
        {saveLabel}
      </Button>
    </div>,
    document.body
  ) as JSX.Element
}
