import type { ReactNode } from 'react'
import { cx } from '@/lib/cx'

export interface BadgeProps {
  children: ReactNode
  /** `waiting` is solid clay: only for a session that needs you. */
  tone?: 'neutral' | 'accent' | 'success' | 'danger' | 'oat' | 'waiting'
  className?: string
}

export function Badge({ children, tone = 'neutral', className }: BadgeProps): JSX.Element {
  return <span className={cx('badge', `badge--${tone}`, className)}>{children}</span>
}
