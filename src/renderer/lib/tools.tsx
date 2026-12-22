import { createContext, useContext, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

/** The right end of the row of screen names (shell/Places.tsx), where the open screen puts its buttons and switches. */
export const ToolsSlot = createContext<HTMLElement | null>(null)

/** Draws `children` at the right end of the row of screen names. Page and ListPane send their `actions` here. */
export function ScreenTools({ children }: { children: ReactNode }): JSX.Element | null {
  const slot = useContext(ToolsSlot)
  return slot ? <>{createPortal(children, slot)}</> : null
}
