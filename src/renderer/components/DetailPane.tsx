import { createContext, useContext, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft } from 'lucide-react'
import { cx } from '@/lib/cx'
import { IconButton } from './IconButton'
import { PathLabel } from './PathLabel'

/** A name and its value; falsy ones are left out, so a list can hold conditions. */
export type Fact = readonly [name: string, value: ReactNode] | false | null | undefined

/** The right end of the open item's title row. */
const DetailSlot = createContext<HTMLElement | null>(null)

/** Draws `children` at the right end of the title row, from anywhere inside a DetailPane: how the content is shown (Read, Edit). */
export function DetailTools({ children }: { children: ReactNode }): JSX.Element | null {
  const slot = useContext(DetailSlot)
  return slot ? <>{createPortal(children, slot)}</> : null
}

export interface DetailPaneProps {
  title: ReactNode
  /** Back to the list this item was opened from, when that list is not the one on the left. */
  back?: { label: string; onClick: () => void }
  /** A state worth a pill beside the title. Everything else goes in `facts`. */
  badges?: ReactNode
  /** What is known about the item, one row each, beside the content. */
  facts?: readonly Fact[]
  /** The file or folder, as the last fact (middle-truncated; click reveals). Absolute or config-relative. */
  path?: string
  /** The name of that fact: "File" (default) or "Folder". */
  pathName?: string
  /** Path passed to Reveal if different from `path`. Pass `false` to make the path non-clickable (e.g. plugin cache). */
  reveal?: string | false
  /** Buttons under the facts: the main one first, the one that removes something last. */
  actions?: ReactNode
  children?: ReactNode
  /** Remove the body padding (for full-bleed editors). */
  flush?: boolean
  className?: string
}

/** The open item: its content as one block, its facts and buttons beside it (above it in a narrow window). */
export function DetailPane({ title, back, badges, facts, path, pathName = 'File', reveal, actions, children, flush, className }: DetailPaneProps): JSX.Element {
  const rows = (facts ?? []).filter((f): f is readonly [string, ReactNode] => !!f)
  const [tools, setTools] = useState<HTMLElement | null>(null)
  const side = rows.length > 0 || path || actions
  return (
    <article className={cx('detail-pane', !side && 'detail-pane--bare', className)}>
      <header className="detail-pane__header">
        {back ? <IconButton aria-label={back.label} icon={<ArrowLeft />} onClick={back.onClick} /> : null}
        <h1 className="detail-pane__title">{title}</h1>
        {badges ? <div className="detail-pane__badges">{badges}</div> : null}
        <div className="detail-pane__tools" ref={setTools} />
      </header>
      {side ? (
        <div className="detail-pane__side">
          {rows.length > 0 || path ? (
            <dl className="facts">
              {rows.map(([name, value]) => (
                <div key={name} className="facts__row">
                  <dt>{name}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
              {path ? (
                <div className="facts__row">
                  <dt>{pathName}</dt>
                  <dd>
                    <PathLabel path={path} reveal={reveal} />
                  </dd>
                </div>
              ) : null}
            </dl>
          ) : null}
          {actions ? <div className="detail-pane__actions">{actions}</div> : null}
        </div>
      ) : null}
      <div className={cx('detail-pane__body', flush && 'detail-pane__body--flush')}>
        <DetailSlot.Provider value={tools}>{children}</DetailSlot.Provider>
      </div>
    </article>
  )
}
