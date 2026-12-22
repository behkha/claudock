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
  // however you got here (the palette, a link on another screen), the open screen's word is in view, also once its tools
  // have taken their room; the row fades at an edge that cuts it
  const nav = useRef<HTMLElement>(null)
  useEffect(() => {
    const el = nav.current
    if (!el) return
    const edges = (): void => {
      el.toggleAttribute('data-more-before', el.scrollLeft > 1)
      el.toggleAttribute('data-more-after', el.scrollLeft + el.clientWidth < el.scrollWidth - 1)
    }
    const show = (): void => {
      el.querySelector('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      edges()
    }
    show()
    const ro = new ResizeObserver(show)
    ro.observe(el)
    el.addEventListener('scroll', edges, { passive: true })
    return () => {
      ro.disconnect()
      el.removeEventListener('scroll', edges)
    }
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
      <div className="words__tools" role="region" aria-label="Tools" ref={toolsRef} />
    </div>
  )
}
