import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { X } from 'lucide-react'
import type { PermissionsData, RuleList } from '@shared/api/permissions'
import { SETTINGS_FILES, type SettingsFileName } from '@shared/api/settings'
import { Button, Card, ConfirmDialog, EmptyState, IconButton, PageLayout, Segmented, SearchField, Select, Spinner, TextField, useToast } from '@/components'
import { api } from '@/lib/api'
import { useNav, type ScreenProps } from '@/lib/nav'
import { ProjectsView } from './Projects'
import './permissions.css'

const MODES = ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions']
/** What a mode lets happen without a question. */
const RISK: Record<string, string> = {
  acceptEdits: 'Edits files without asking.',
  auto: 'Runs what a safety check lets through without asking.',
  bypassPermissions: 'Nothing asks before it runs. Use it only in a sandbox or a container.'
}

const LISTS: Array<{ key: Exclude<RuleList, 'additionalDirectories'>; title: string; placeholder: string }> = [
  { key: 'allow', title: 'Allow', placeholder: 'Bash(npm run test:*)' },
  { key: 'ask', title: 'Ask', placeholder: 'Bash(git push:*)' },
  { key: 'deny', title: 'Deny', placeholder: 'Read(./.env)' }
]

const LIST_NAME: Record<RuleList, string> = { allow: 'Allow', ask: 'Ask', deny: 'Deny', additionalDirectories: 'Directories' }

/* ------------------------------------------------------------------ one list card */

function RuleCard({
  title,
  placeholder,
  rules,
  filter,
  moveTargets,
  conflictIn,
  onAdd,
  onRemove,
  onMove
}: {
  title: string
  placeholder: string
  rules: string[]
  filter: string
  moveTargets: RuleList[]
  /** Other lists that already hold a rule with this text. */
  conflictIn: (rule: string) => RuleList[]
  onAdd: (rule: string) => Promise<string | void>
  onRemove: (rule: string) => void
  onMove: (rule: string, to: RuleList) => void
}): JSX.Element {
  const [value, setValue] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const shown = filter ? rules.filter((r) => r.toLowerCase().includes(filter)) : rules
  const also = value.trim() ? conflictIn(value.trim()) : []

  async function add(): Promise<void> {
    const r = value.trim()
    if (!r || busy) return
    setBusy(true)
    setError(null)
    try {
      const msg = await onAdd(r)
      if (msg) setError(msg)
      else setValue('')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card
      title={
        <>
          {title} <span className="pm-count">{rules.length}</span>
        </>
      }
    >
      <form
        className="pm-add"
        onSubmit={(e) => {
          e.preventDefault()
          void add()
        }}
      >
        <TextField
          aria-label={`Add a rule to ${title}`}
          mono
          placeholder={placeholder}
          spellCheck={false}
          value={value}
          error={error}
          hint={also.length ? `Also in ${also.map((l) => LIST_NAME[l]).join(' and ')}${title === 'Deny' ? '. Deny wins.' : also.includes('deny') ? ', which wins.' : ''}` : undefined}
          onChange={(e) => {
            setValue(e.target.value)
            setError(null)
          }}
        />
        <Button type="submit" variant="secondary" disabled={!value.trim()} loading={busy}>
          Add
        </Button>
      </form>
      {rules.length === 0 ? null : shown.length === 0 ? (
        <p className="pm-empty">No match</p>
      ) : (
        <ul role="list" className="pm-rules">
          {shown.map((r) => (
            <li key={r} className="pm-rule">
              <code className="pm-rule__text selectable">{r}</code>
              {moveTargets.length > 0 ? (
                <select
                  className="pm-move"
                  aria-label={`Move ${r} to another list`}
                  value=""
                  onChange={(e) => e.target.value && onMove(r, e.target.value as RuleList)}
                >
                  <option value="">Move</option>
                  {moveTargets.map((t) => (
                    <option key={t} value={t}>
                      {LIST_NAME[t]}
                    </option>
                  ))}
                </select>
              ) : null}
              <IconButton aria-label={`Remove ${r}`} icon={<X />} onClick={() => onRemove(r)} />
            </li>
          ))}
        </ul>
      )}
    </Card>
  )
}

/* ------------------------------------------------------------------ screen */

type Scope = 'profile' | 'projects'
const SCOPES: { value: Scope; label: string }[] = [
  { value: 'profile', label: 'This profile' },
  { value: 'projects', label: 'Projects' }
]

/**
 * Permissions: "This profile" (the open profile's own rules, in its settings.json or settings.local.json) and
 * "Projects" (every rule saved in the projects Claude Code knows; ./Projects.tsx). `selectId`: a settings file name
 * opens This profile on it; `projects` opens Projects, `projects:to-check` on its flagged rules (Today's chip, the alert).
 */
export default function PermissionsScreen({ selectId }: ScreenProps): JSX.Element {
  const { seq } = useNav()
  const wantsProjects = selectId === 'projects' || selectId?.startsWith('projects:') === true
  const [scope, setScope] = useState<Scope>(wantsProjects ? 'projects' : 'profile')
  // arriving again while the screen is open (the chip on Today, then back, then the alert)
  useEffect(() => {
    if (wantsProjects) setScope('projects')
  }, [wantsProjects, seq])
  const switcher = <Segmented<Scope> aria-label="Rules of" value={scope} onChange={setScope} options={SCOPES} />
  return scope === 'projects' ? <ProjectsView scope={switcher} start={selectId === 'projects:to-check' ? 'check' : undefined} /> : <ProfileView selectId={selectId} scope={switcher} />
}

function ProfileView({ selectId, scope }: ScreenProps & { scope: ReactNode }): JSX.Element {
  const toast = useToast()
  const { navigate } = useNav()
  const [file, setFile] = useState<SettingsFileName>(SETTINGS_FILES.find((f) => selectId === f || selectId?.startsWith(`${f}:`)) ?? 'settings.json')
  const [raw, setData] = useState<PermissionsData | undefined>()
  const [loadError, setLoadError] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const [confirmBypass, setConfirmBypass] = useState(false)

  const data = raw && raw.file === file ? raw : undefined
  // responses for a file the user has already switched away from are dropped
  const fileRef = useRef(file)
  fileRef.current = file

  const load = useCallback(async (f: SettingsFileName) => {
    try {
      const d = await api.permissions.get(f)
      if (d.file !== fileRef.current) return
      setData(d)
      setLoadError(null)
    } catch (e) {
      if (f === fileRef.current) setLoadError((e as Error).message)
    }
  }, [])

  useEffect(() => {
    setData(undefined)
    void load(file)
  }, [file, load])
  useEffect(() => {
    const onFocus = (): void => void load(file)
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [file, load])

  /** Run a write; show the new state and a toast. Returns an error message instead of throwing (for inline display). */
  async function run(op: () => Promise<PermissionsData>, done: string): Promise<string | void> {
    try {
      const d = await op()
      if (d.file === fileRef.current) setData(d)
      toast(`${done} Snapshot kept in Backups.`, { kind: 'success' })
    } catch (e) {
      const msg = (e as Error).message
      void load(file)
      return msg
    }
  }
  const runToast = async (op: () => Promise<PermissionsData>, done: string): Promise<void> => {
    const msg = await run(op, done)
    if (msg) toast(msg, { kind: 'error' })
  }

  const mode = data?.defaultMode ?? ''
  const modeOptions = [{ value: '', label: 'Not set' }, ...(mode && !MODES.includes(mode) ? [...MODES, mode] : MODES).map((m) => ({ value: m, label: m }))]

  function changeMode(v: string): void {
    if (v === 'bypassPermissions') return setConfirmBypass(true)
    void runToast(() => api.permissions.setDefaultMode(file, v === '' ? null : v), 'Default mode saved.')
  }

  const fileOptions = SETTINGS_FILES.map((f) => ({ value: f, label: f }))
  const q = filter.trim().toLowerCase()

  if (loadError && !data) {
    return <EmptyState title="Could not read the permissions" description={loadError} action={<Button onClick={() => void load(file)}>Try again</Button>} />
  }

  const total = data ? data.allow.length + data.ask.length + data.deny.length : 0

  return (
    <PageLayout
      title="Permissions"
      actions={
        <>
          {scope}
          <Segmented<SettingsFileName> aria-label="Settings file" value={file} onChange={setFile} options={fileOptions} />
        </>
      }
      toolbar={data && total > 8 ? <SearchField value={filter} onChange={setFilter} placeholder="Filter rules" /> : undefined}
    >
      {!data ? (
        <div className="pm-center">
          <Spinner />
        </div>
      ) : data.problem ? (
        <EmptyState
          title={`${file} cannot be read`}
          description={data.problem}
          action={
            <Button variant="primary" onClick={() => navigate('settings', file)}>
              Open Settings
            </Button>
          }
        />
      ) : (
        <>
          {!data.exists ? <p className="pm-note">{file} is created with the first rule or mode.</p> : null}

          <section className="card pm-mode" aria-label="Default mode">
            <h2>Default mode</h2>
            {RISK[mode] ? <p className={mode === 'bypassPermissions' ? 'pm-caution' : 'pm-risk'}>{RISK[mode]}</p> : mode && !MODES.includes(mode) ? <p className="pm-risk">Claudock does not know this mode and leaves it as it is.</p> : null}
            <Select aria-label="Default mode" value={mode} options={modeOptions} onChange={changeMode} />
          </section>

          <div className="pm-lists">
            {LISTS.map((l) => (
              <RuleCard
                key={l.key}
                title={l.title}
                placeholder={l.placeholder}
                rules={data[l.key]}
                filter={q}
                moveTargets={LISTS.filter((x) => x.key !== l.key).map((x) => x.key)}
                conflictIn={(r) => LISTS.filter((x) => x.key !== l.key && data[x.key].includes(r)).map((x) => x.key)}
                onAdd={(r) => run(() => api.permissions.addRule(file, l.key, r), `Added to ${l.title}.`)}
                onRemove={(r) => void runToast(() => api.permissions.removeRule(file, l.key, r), 'Rule removed.')}
                onMove={(r, to) => void runToast(() => api.permissions.moveRule(file, l.key, to, r), `Moved to ${LIST_NAME[to]}.`)}
              />
            ))}
          </div>

          <RuleCard
            title="Additional directories"
            placeholder="~/Documents/notes"
            rules={data.additionalDirectories}
            filter={q}
            moveTargets={[]}
            conflictIn={() => []}
            onAdd={(r) => run(() => api.permissions.addRule(file, 'additionalDirectories', r), 'Directory added.')}
            onRemove={(r) => void runToast(() => api.permissions.removeRule(file, 'additionalDirectories', r), 'Directory removed.')}
            onMove={() => undefined}
          />

          {data.otherKeys.length > 0 ? (
            <p className="pm-note">Only in Settings › JSON: {data.otherKeys.join(', ')}</p>
          ) : null}
        </>
      )}

      <ConfirmDialog
        open={confirmBypass}
        tone="danger"
        title="Turn off all permission prompts?"
        description={
          <p>
            bypassPermissions lets Claude run any command and change any file without asking. It applies to {file === 'settings.json' ? 'every project' : 'this machine'}.
          </p>
        }
        confirmLabel="Use bypassPermissions"
        cancelLabel="Keep current mode"
        onCancel={() => setConfirmBypass(false)}
        onConfirm={() => {
          setConfirmBypass(false)
          void runToast(() => api.permissions.setDefaultMode(file, 'bypassPermissions'), 'Default mode saved.')
        }}
      />
    </PageLayout>
  )
}
