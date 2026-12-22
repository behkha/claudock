import type { ReactNode } from 'react'
import { cx } from '@/lib/cx'
import { ScreenTools } from '@/lib/tools'

/**
 * The list screens' frame: list (300px) | the open item. A DetailPane splits its part again into content and facts.
 *   <ListDetailLayout list={<ListPane .../>} detail={<DetailPane .../> or <EmptyState .../>} />
 */
export function ListDetailLayout({ list, detail, className }: { list: ReactNode; detail: ReactNode; className?: string }): JSX.Element {
  return (
    <div className={cx('ldl', className)}>
      <div className="ldl__list">{list}</div>
      <div className="ldl__detail">{detail}</div>
    </div>
  )
}

export interface PageLayoutProps {
  /** The screen's name, read out only: the row of screen names above already shows it. */
  title: string
  /** The screen's buttons and switches, at the right end of the row of screen names. */
  actions?: ReactNode
  /** Filters and fields above the content. */
  toolbar?: ReactNode
  children: ReactNode
  className?: string
}

/** Full-width screen frame (Today, Settings, Storage): a scrolling page on the ground. */
export function PageLayout({ title, actions, toolbar, children, className }: PageLayoutProps): JSX.Element {
  return (
    <div className={cx('page', className)}>
      {actions ? <ScreenTools>{actions}</ScreenTools> : null}
      <div className="page__inner">
        <h1 className="sr-only">{title}</h1>
        {toolbar ? <div className="page__toolbar">{toolbar}</div> : null}
        {children}
      </div>
    </div>
  )
}

export interface CardProps {
  title?: ReactNode
  description?: ReactNode
  actions?: ReactNode
  children?: ReactNode
  /** Remove inner padding (tables, lists). */
  flush?: boolean
  className?: string
}

/** A block on the ground. */
export function Card({ title, description, actions, children, flush, className }: CardProps): JSX.Element {
  return (
    <section className={cx('card', className)}>
      {title || actions ? (
        <header className="card__header">
          <div>
            {title ? <h2 className="card__title">{title}</h2> : null}
            {description ? <p className="card__description">{description}</p> : null}
          </div>
          {actions ? <div className="card__actions">{actions}</div> : null}
        </header>
      ) : null}
      <div className={cx('card__body', flush && 'card__body--flush')}>{children}</div>
    </section>
  )
}
