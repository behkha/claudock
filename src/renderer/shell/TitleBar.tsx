import { useEffect, useRef, useState } from 'react'
import { Monitor, Moon, Search, Sun } from 'lucide-react'
import type { SessionsState } from '@shared/api/sessions'
import { THEME_PREFS, type ThemePref } from '@shared/types'
import { formatBytes, tildify } from '@shared/format'
import { IconButton } from '@/components'
import { api, isMac, useApi, useEvent } from '@/lib/api'
import { onRefreshCounts } from '@/lib/counts'
import { useNav } from '@/lib/nav'
import { useThemePref } from '@/lib/theme'
import { Places } from './Places'
import { ProfileMenu } from './ProfileMenu'
import { useUpdates } from './Updates'

const THEME_ICON: Record<ThemePref, JSX.Element> = { system: <Monitor aria-hidden />, light: <Sun aria-hidden />, dark: <Moon aria-hidden /> }
const THEME_LABEL: Record<ThemePref, string> = { system: 'System', light: 'Light', dark: 'Dark' }

/** The header: the profile, the five places, then what needs you, an update, search and the theme. `bare` (the first-run reveal) leaves the places and the update out. */
export function TitleBar({ bare }: { bare?: boolean }): JSX.Element {
  const { setPaletteOpen } = useNav()
  const mac = isMac()
  const theme = useThemePref()
  const nextTheme = THEME_PREFS[(THEME_PREFS.indexOf(theme) + 1) % THEME_PREFS.length]
  const info = useApi(() => api.system.configInfo(), [])
  // after an in-app write (success toast) measure again, past the size cache: a cleanup can free a lot
  const force = useRef(false)
  const size = useApi(() => api.system.configSize(force.current ? { force: true } : undefined), [])
  const reloadSize = size.reload // stable across renders
  useEffect(
    () =>
      onRefreshCounts(() => {
        force.current = true
        reloadSize()
      }),
    [reloadSize]
  )
  const updates = useUpdates()

  const dir = info.data ? tildify(info.data.configDir, info.data.home) : '~/.claude'
  const sizeText = size.data ? formatBytes(size.data.bytes) : size.error ? 'size unavailable' : 'measuring…'

  return (
    <header className={mac ? 'titlebar titlebar--mac' : 'titlebar'}>
      <ProfileMenu dir={info.data?.configDir ?? dir} home={info.data?.home ?? ''} size={sizeText} version={bare ? '' : updates.version} onVersion={updates.openNotes} />
      {bare ? <span /> : <Places />}
      <div className="titlebar__end">
        {bare ? null : <NeedsYou />}
        {bare ? null : updates.pill}
        <IconButton
          variant="secondary"
          aria-label="Search skills, rules, sessions… (command palette)"
          title={`Search (${mac ? '⌘K' : 'Ctrl K'})`}
          aria-keyshortcuts={mac ? 'Meta+K' : 'Control+K'}
          icon={<Search aria-hidden />}
          onClick={() => setPaletteOpen(true)}
        />
        <IconButton
          variant="secondary"
          aria-label={`Theme: ${THEME_LABEL[theme]}`}
          title={`Theme: ${THEME_LABEL[theme]}. Click for ${THEME_LABEL[nextTheme]}.`}
          icon={THEME_ICON[theme]}
          onClick={() => void api.system.setTheme(nextTheme)}
        />
      </div>
      {bare ? null : updates.sheet}
    </header>
  )
}

/** "1 needs you", on every screen but Today, which draws the waiting session itself. */
function NeedsYou(): JSX.Element | null {
  const { screen, navigate } = useNav()
  const first = useApi(() => api.sessions.get(), [])
  const [now, setNow] = useState<SessionsState>()
  useEvent('sessions:changed', setNow)
  const waiting = (now ?? first.data)?.waiting ?? 0
  if (screen === 'today' || waiting === 0) return null
  return (
    <button type="button" className="needs-you" onClick={() => navigate('today')}>
      {waiting} {waiting === 1 ? 'needs' : 'need'} you
    </button>
  )
}
