import { useEffect, useRef } from 'react'
import { NAV_GROUPS, SCREEN_BY_ID, SCREENS, type NavGroup, type ScreenId } from '@shared/nav'
import { useNav } from '@/lib/nav'

/** The five places, in the middle of the header. A place opens the screen you last had open there, else its first. */
export function Places(): JSX.Element {
  const { screen, navigate } = useNav()
  const place = SCREEN_BY_ID[screen].group
  const last = useRef<Partial<Record<NavGroup, ScreenId>>>({})
  useEffect(() => {
    last.current[place] = screen
  }, [place, screen])
  return (
    <nav className="places" aria-label="Places">
      {NAV_GROUPS.map((g) => (
        <button
          key={g}
          type="button"
          className="places__item"
          aria-current={g === place ? 'true' : undefined}
          onClick={() => {
            if (g !== place) navigate(last.current[g] ?? SCREENS.find((s) => s.group === g)!.id)
          }}
        >
          {g}
        </button>
      ))}
    </nav>
  )
}

/** The open place's screens as large words, with the open screen's own tools at the right end (lib/tools.tsx). */
export function ScreenWords({ toolsRef }: { toolsRef: (el: HTMLElement | null) => void }): JSX.Element {
  const { screen, navigate } = useNav()
  const place = SCREEN_BY_ID[screen].group
  // however you got here (the palette, a link on another screen), the open screen's word is in view
  const nav = useRef<HTMLElement>(null)
  useEffect(() => {
    nav.current?.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [screen])
  return (
    <div className="words">
      <nav className="words__nav" aria-label={place} ref={nav}>
        {SCREENS.filter((s) => s.group === place).map((s) => (
          <button key={s.id} type="button" className="words__item" aria-current={s.id === screen ? 'page' : undefined} onClick={() => navigate(s.id)}>
            {s.label}
          </button>
        ))}
      </nav>
      <div className="words__tools" ref={toolsRef} />
    </div>
  )
}
