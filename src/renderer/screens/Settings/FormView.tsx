import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, Eye, EyeOff, X } from 'lucide-react'
import type { ScreenId } from '@shared/nav'
import type { SettingsModels, SettingsSummary } from '@shared/api/settings'
import { modelChoices } from '@shared/modelCatalog'
import { Button, IconButton, Segmented, Select, TextField, Toggle, type SelectOption } from '@/components'
import { api, useEvent } from '@/lib/api'
import { useDebounced } from '@/lib/hooks'
import type { JsonObject } from './json'

/* ------------------------------------------------------------------ small pieces */

/** One setting: its name on the left, its value on the right. */
function Row({ k, name, edited, note, children }: { k?: string; name: ReactNode; edited?: boolean; note?: ReactNode; children: ReactNode }): JSX.Element {
  return (
    <div className="st-row" data-st-key={k}>
      <div className="st-row__name">
        {name}
        {edited ? <span className="st-row__edited">Edited</span> : null}
        {note ? <p className="st-row__note">{note}</p> : null}
      </div>
      <div className="st-row__value">{children}</div>
    </div>
  )
}

const SECTIONS = ['General', 'Status line', 'Environment', 'Other keys'] as const
type SectionName = (typeof SECTIONS)[number]
const sectionId = (name: SectionName): string => `st-${name.replace(' ', '-').toLowerCase()}`

function Section({ name, actions, children }: { name: SectionName; actions?: ReactNode; children?: ReactNode }): JSX.Element {
  return (
    <section id={sectionId(name)} className="st-section" aria-label={name}>
      <header className="st-section__head">
        <h2>{name}</h2>
        {actions}
      </header>
      {children ? <div className="st-block">{children}</div> : null}
    </section>
  )
}

/** The sections beside the form: the one being read is marked, a click scrolls to one. */
function SectionNav({ names }: { names: readonly SectionName[] }): JSX.Element {
  const ref = useRef<HTMLElement>(null)
  const [current, setCurrent] = useState<SectionName>(names[0])
  /** A clicked section stays marked until the user scrolls: a short last one never reaches the top. */
  const picked = useRef<SectionName | null>(null)
  useEffect(() => {
    const page = ref.current?.closest('.page')
    if (!page) return
    const read = (): void => {
      if (picked.current) return
      const top = page.getBoundingClientRect().top + 80
      const passed = names.filter((n) => (document.getElementById(sectionId(n))?.getBoundingClientRect().top ?? Infinity) <= top)
      setCurrent(passed[passed.length - 1] ?? names[0])
    }
    const release = (): void => {
      picked.current = null
    }
    page.addEventListener('scroll', read, { passive: true })
    page.addEventListener('wheel', release, { passive: true })
    page.addEventListener('keydown', release)
    return () => {
      page.removeEventListener('scroll', read)
      page.removeEventListener('wheel', release)
      page.removeEventListener('keydown', release)
    }
  }, [names])
  return (
    <nav ref={ref} className="st-nav" aria-label="Sections">
      {names.map((n) => (
        <button
          key={n}
          type="button"
          aria-current={n === current ? 'true' : undefined}
          onClick={() => {
            picked.current = n
            setCurrent(n)
            const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
            document.getElementById(sectionId(n))?.scrollIntoView({ block: 'start', behavior: still ? 'auto' : 'smooth' })
          }}
        >
          {n}
        </button>
      ))}
    </nav>
  )
}

const OTHER = '__other__'

/** A select of presets plus "Other…", which reveals a free text box (for full model ids, custom themes, …). */
function Choice({ label, value, presets, otherLabel, onChange }: { label: string; value: string; presets: SelectOption[]; otherLabel: string; onChange: (v: string) => void }): JSX.Element {
  const known = presets.some((p) => p.value === value)
  const [other, setOther] = useState(!known && value !== '')
  useEffect(() => {
    if (!known && value !== '') setOther(true)
  }, [known, value])
  return (
    <>
      {other ? <TextField aria-label={otherLabel} placeholder={otherLabel} mono value={value} onChange={(e) => onChange(e.target.value)} /> : null}
      <Select
        aria-label={label}
        value={other ? OTHER : value}
        options={[{ value: '', label: 'Default' }, ...presets, { value: OTHER, label: 'Other…' }]}
        onChange={(v) => {
          if (v === OTHER) setOther(true)
          else {
            setOther(false)
            onChange(v)
          }
        }}
      />
    </>
  )
}

/* ------------------------------------------------------------------ known keys */

/** The last answer of `api.settings.models()`, kept across visits so the Model field opens filled. */
let latestModels: SettingsModels | undefined

/**
 * The Model field's choices, from the model catalogue (Anthropic's pages, read by the main process) and the ids in
 * this profile's own transcripts: no list of models in this file. Until the first answer, the value that is set is the
 * only choice, so the field never flashes "Other…". Anything else goes through "Other…".
 */
function useModelChoices(current: string): SelectOption[] {
  const [models, setModels] = useState(latestModels)
  useEffect(() => {
    let on = true
    api.settings.models().then(
      (m) => {
        latestModels = m
        if (on) setModels(m)
      },
      () => undefined
    )
    return () => {
      on = false
    }
  }, [])
  useEvent('settings:models', (catalog) => {
    latestModels = { catalog, used: latestModels?.used ?? [] }
    setModels(latestModels)
  })
  return useMemo(() => (models ? modelChoices(models.catalog, models.used) : current ? [{ value: current, label: current }] : []), [models, current])
}

/** effortLevel takes low to xhigh. max is kept only in CLAUDE_CODE_EFFORT_LEVEL, so the form saves it there. */
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
const EFFORT_ENV = 'CLAUDE_CODE_EFFORT_LEVEL'
const envEffortOf = (o: JsonObject): string => {
  const v = o.env !== null && typeof o.env === 'object' && !Array.isArray(o.env) ? (o.env as JsonObject)[EFFORT_ENV] : ''
  return typeof v === 'string' ? v : ''
}

function effortNote(effort: string, misplacedMax: boolean): string | undefined {
  if (misplacedMax) return 'Claude Code ignores max in effortLevel. Click max to save it where it works.'
  if (effort && !EFFORTS.includes(effort)) return `Claude Code does not accept "${effort}".`
  return undefined
}
const THEMES = ['auto', 'dark', 'light', 'dark-daltonized', 'light-daltonized', 'dark-ansi', 'light-ansi'].map((v) => ({ value: v, label: v }))

interface ScalarDef {
  key: string
  label: string
  kind: 'boolean' | 'number' | 'text'
  initial: boolean | number | string
  /** What it costs or what replaces it: never what it is. */
  note?: string
  /** Kept editable when the file has it, but not offered under "Add a setting…". */
  deprecated?: boolean
}

const SCALARS: ScalarDef[] = [
  { key: 'outputStyle', label: 'Output style', kind: 'text', initial: 'default' },
  { key: 'language', label: 'Answer language', kind: 'text', initial: 'english' },
  { key: 'cleanupPeriodDays', label: 'Keep transcripts', note: 'Older sessions are deleted when Claude Code starts.', kind: 'number', initial: 30 },
  { key: 'includeCoAuthoredBy', label: 'Co-authored-by line in commits', note: 'Deprecated: attribution replaces it.', kind: 'boolean', initial: true, deprecated: true },
  { key: 'alwaysThinkingEnabled', label: 'Extended thinking', kind: 'boolean', initial: false },
  { key: 'verbose', label: 'Verbose output', kind: 'boolean', initial: true },
  { key: 'preferredNotifChannel', label: 'Notification channel', kind: 'text', initial: 'auto' },
  { key: 'voiceEnabled', label: 'Voice input', note: 'Deprecated: voice.enabled replaces it and wins when both are set.', kind: 'boolean', initial: true, deprecated: true },
  { key: 'agentPushNotifEnabled', label: 'Push notifications to your phone', kind: 'boolean', initial: true },
  { key: 'idleCompaction', label: 'Compact when idle', kind: 'boolean', initial: false },
  { key: 'skipWorkflowUsageWarning', label: 'Skip workflow usage warning', note: 'Hides the cost warning before workflows run.', kind: 'boolean', initial: true },
  { key: 'disableAllHooks', label: 'Turn off all hooks', note: 'Also stops a custom status line and @ file suggestions.', kind: 'boolean', initial: true },
  { key: 'apiKeyHelper', label: 'API key helper', kind: 'text', initial: '' }
]

/** Keys the form edits itself or hands to another screen. Everything else is listed under "Other keys". */
const HANDLED = new Set(['model', 'effortLevel', 'ultracode', 'theme', 'statusLine', 'env', 'hooks', 'permissions', 'skillOverrides', 'enabledPlugins', ...SCALARS.map((s) => s.key)])

const isScalar = (v: unknown): v is string | number | boolean => ['string', 'number', 'boolean'].includes(typeof v)

function preview(v: unknown): string {
  let s: string
  try {
    s = JSON.stringify(v) ?? String(v)
  } catch {
    s = String(v)
  }
  return s.length > 90 ? s.slice(0, 90) + '…' : s
}

function kindOf(v: unknown): string {
  if (Array.isArray(v)) return `list · ${v.length}`
  if (v !== null && typeof v === 'object') return `object · ${Object.keys(v).length} keys`
  return typeof v
}

/* ------------------------------------------------------------------ env table */

function EnvRow({
  name,
  value,
  taken,
  onRename,
  onValue,
  onRemove
}: {
  name: string
  value: unknown
  taken: (k: string) => boolean
  onRename: (to: string) => void
  onValue: (v: string) => void
  onRemove: () => void
}): JSX.Element {
  const [key, setKey] = useState(name)
  const [show, setShow] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  useEffect(() => setKey(name), [name])
  function commit(): void {
    const k = key.trim()
    if (k === name) return setErr(null)
    if (!k) {
      setErr('Name is empty')
      return
    }
    if (taken(k)) {
      setErr('Already defined')
      return
    }
    setErr(null)
    onRename(k)
  }
  return (
    <div className="st-env">
      <TextField
        aria-label={`Variable name ${name}`}
        mono
        value={key}
        error={err}
        onChange={(e) => setKey(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === 'Enter' && commit()}
        spellCheck={false}
      />
      <TextField
        aria-label={`Value of ${name}`}
        mono
        type={show ? 'text' : 'password'}
        autoComplete="off"
        spellCheck={false}
        value={typeof value === 'string' ? value : String(value ?? '')}
        onChange={(e) => onValue(e.target.value)}
      />
      <IconButton
        aria-label={show ? `Hide value of ${name}` : `Show value of ${name}`}
        aria-pressed={show}
        icon={show ? <EyeOff /> : <Eye />}
        onClick={() => setShow((s) => !s)}
      />
      <IconButton aria-label={`Remove ${name}`} icon={<X />} onClick={onRemove} />
    </div>
  )
}

/* ------------------------------------------------------------------ the form */

export interface FormViewProps {
  obj: JsonObject
  /** The saved file, to mark what was edited; null when it is not readable as settings. */
  base: JsonObject | null
  onChange: (next: JsonObject) => void
  summary: SettingsSummary | undefined
  onOpen: (screen: ScreenId) => void
  onEditJson: () => void
  /** Scrolls to and briefly highlights the field for this top-level key whenever `nonce` changes. */
  focusKey?: { key: string; nonce: number } | null
}

/** True when the form shows the top-level key `key` (every key present in the object is shown somewhere in the form). */
export function formShowsKey(obj: JsonObject, key: string): boolean {
  return key in obj
}

export function FormView({ obj, base, onChange, summary, onOpen, onEditJson, focusKey }: FormViewProps): JSX.Element {
  const root = useRef<HTMLDivElement>(null)
  const nonce = focusKey?.nonce
  const wanted = focusKey?.key
  useEffect(() => {
    if (!wanted) return
    const el = Array.from(root.current?.querySelectorAll<HTMLElement>('[data-st-key]') ?? []).find((e) => e.dataset.stKey === wanted)
    if (!el) return
    el.scrollIntoView({ block: 'center', behavior: 'smooth' })
    el.classList.remove('st-flash')
    void el.offsetWidth // restart the animation when the same key is picked twice
    el.classList.add('st-flash')
    const t = setTimeout(() => el.classList.remove('st-flash'), 2000)
    return () => clearTimeout(t)
  }, [wanted, nonce])

  const edited = (...keys: string[]): boolean => !!base && keys.some((k) => JSON.stringify(base[k]) !== JSON.stringify(obj[k]))

  const set = (key: string, value: unknown): void => {
    const next: JsonObject = { ...obj }
    if (value === undefined) delete next[key]
    else next[key] = value
    onChange(next)
  }

  const model = typeof obj.model === 'string' ? obj.model : ''
  const modelPresets = useModelChoices(model)
  const theme = typeof obj.theme === 'string' ? obj.theme : ''

  /* effort: CLAUDE_CODE_EFFORT_LEVEL wins over effortLevel, and is the only place max is kept */
  const envObj = obj.env !== null && typeof obj.env === 'object' && !Array.isArray(obj.env) ? (obj.env as JsonObject) : {}
  const envEffort = envEffortOf(obj)
  const levelEffort = typeof obj.effortLevel === 'string' ? obj.effortLevel : ''
  const effort = envEffort || levelEffort
  const misplacedMax = !envEffort && levelEffort === 'max'
  const effortOptions = [{ value: '', label: 'Default' }, ...EFFORTS.map((v) => ({ value: v, label: v }))]
  if (effort && !EFFORTS.includes(effort)) effortOptions.push({ value: effort, label: effort })
  const setEffort = (v: string): void => {
    const next: JsonObject = { ...obj }
    const nextEnv: JsonObject = { ...envObj }
    delete nextEnv[EFFORT_ENV]
    delete next.effortLevel
    if (v === 'max') nextEnv[EFFORT_ENV] = 'max'
    else if (v) next.effortLevel = v
    if (Object.keys(nextEnv).length) next.env = nextEnv
    else delete next.env
    onChange(next)
  }

  /* scalars present / addable */
  const presentScalars = SCALARS.filter((s) => s.key in obj && isScalar(obj[s.key]))
  const addable = SCALARS.filter((s) => !(s.key in obj) && !s.deprecated)

  /* status line */
  const sl = obj.statusLine !== null && typeof obj.statusLine === 'object' && !Array.isArray(obj.statusLine) ? (obj.statusLine as JsonObject) : null
  const slCommand = sl && typeof sl.command === 'string' ? sl.command : ''
  const slType = sl && typeof sl.type === 'string' ? sl.type : 'command'
  const slProbe = useDebounced(slCommand, 300)
  const [scripts, setScripts] = useState<string[]>([])
  useEffect(() => {
    let live = true
    if (!slProbe) {
      setScripts([])
      return
    }
    api.settings.scripts(slProbe).then(
      (r) => live && setScripts(r),
      () => live && setScripts([])
    )
    return () => {
      live = false
    }
  }, [slProbe])

  /* env */
  const env = obj.env !== null && typeof obj.env === 'object' && !Array.isArray(obj.env) ? (obj.env as JsonObject) : {}
  const envEntries = Object.entries(env)
  const [adding, setAdding] = useState<{ key: string; value: string } | null>(null)
  const addErr = adding && adding.key.trim() && adding.key.trim() in env ? 'Already defined' : null
  const setEnv = (next: JsonObject): void => set('env', Object.keys(next).length ? next : undefined)

  /* other keys */
  const others = useMemo(() => Object.keys(obj).filter((k) => !HANDLED.has(k)), [obj])
  // scalar keys with a value that is not a scalar (e.g. outputStyle: {…}) are not editable here either
  const oddScalars = SCALARS.filter((s) => s.key in obj && !isScalar(obj[s.key])).map((s) => s.key)
  const otherKeys = [...others, ...oddScalars]

  const permLine = summary
    ? `${summary.defaultMode ? `Mode ${summary.defaultMode} · ` : ''}${summary.allow} allow, ${summary.ask} ask, ${summary.deny} deny`
    : '…'

  return (
    <div className="st" ref={root}>
      <SectionNav names={SECTIONS} />
      <div className="st-form">
        <Section
          name="General"
          actions={
            addable.length > 0 ? (
              <Select
                className="st-add"
                aria-label="Add a setting"
                value=""
                options={[{ value: '', label: 'Add a setting' }, ...addable.map((s) => ({ value: s.key, label: s.label }))]}
                onChange={(k) => {
                  const def = addable.find((s) => s.key === k)
                  if (def) set(def.key, def.initial)
                }}
              />
            ) : undefined
          }
        >
          <Row k="model" name="Model" edited={edited('model')}>
            <Choice label="Model" value={model} presets={modelPresets} otherLabel="Full model id" onChange={(v) => set('model', v === '' ? undefined : v)} />
          </Row>
          <Row k="effortLevel" name="Effort" edited={edited('effortLevel') || (!!base && envEffortOf(base) !== envEffort)} note={effortNote(effort, misplacedMax)}>
            <Segmented aria-label="Effort" options={effortOptions} value={effort} onChange={setEffort} />
          </Row>
          <Row k="ultracode" name="Ultracode" edited={edited('ultracode')}>
            <Toggle aria-label="Ultracode" checked={obj.ultracode === true} onChange={(c) => set('ultracode', c ? true : undefined)} />
          </Row>
          <Row k="theme" name="Terminal theme" edited={edited('theme')}>
            <Choice label="Terminal theme" value={theme} presets={THEMES} otherLabel="Theme name" onChange={(v) => set('theme', v === '' ? undefined : v)} />
          </Row>
          {presentScalars.map((s) => {
            const v = obj[s.key]
            return (
              <Row key={s.key} k={s.key} name={s.label} edited={edited(s.key)} note={s.note}>
                {s.kind === 'boolean' && typeof v === 'boolean' ? (
                  <Toggle aria-label={s.label} checked={v} onChange={(c) => set(s.key, c)} />
                ) : s.kind === 'number' && typeof v === 'number' ? (
                  <TextField
                    className="st-days"
                    aria-label={`${s.label}, days`}
                    type="number"
                    min={1}
                    suffix="days"
                    value={String(v)}
                    onChange={(e) => set(s.key, e.target.value === '' ? undefined : Number(e.target.value))}
                  />
                ) : (
                  <TextField aria-label={s.label} mono={s.key === 'apiKeyHelper'} value={String(v)} onChange={(e) => set(s.key, e.target.value)} />
                )}
                <IconButton aria-label={`Remove ${s.label}`} icon={<X />} onClick={() => set(s.key, undefined)} />
              </Row>
            )
          })}
        </Section>

        <Section
          name="Status line"
          actions={
            sl ? (
              <div className="st-section__acts">
                {scripts.map((s) => (
                  <Button key={s} variant="ghost" size="sm" onClick={() => api.system.reveal(s).catch(() => undefined)}>
                    Reveal {s.split(/[\\/]/).pop()}
                  </Button>
                ))}
                <Button variant="ghost" size="sm" onClick={() => set('statusLine', undefined)}>
                  Remove
                </Button>
              </div>
            ) : (
              <Button variant="ghost" size="sm" onClick={() => set('statusLine', { type: 'command', command: '' })}>
                Add status line
              </Button>
            )
          }
        >
          {sl ? (
            <>
              {slType === 'command' ? null : (
                <Row name="Type">
                  <Select
                    aria-label="Type"
                    value={slType}
                    options={[
                      { value: 'command', label: 'command' },
                      { value: slType, label: slType }
                    ]}
                    onChange={(v) => set('statusLine', { ...sl, type: v })}
                  />
                </Row>
              )}
              <Row k="statusLine" name="Command" edited={edited('statusLine')}>
                <TextField
                  className="st-long"
                  aria-label="Command"
                  mono
                  multiline
                  rows={1}
                  spellCheck={false}
                  value={slCommand}
                  onChange={(e) => set('statusLine', { ...sl, command: e.target.value })}
                />
              </Row>
            </>
          ) : null}
        </Section>

        <Section
          name="Environment"
          actions={
            <Button variant="ghost" size="sm" onClick={() => setAdding({ key: '', value: '' })} disabled={adding !== null}>
              Add variable
            </Button>
          }
        >
          {envEntries.length > 0 || adding ? (
            <div data-st-key="env">
              {envEntries.map(([k, v]) => (
                <EnvRow
                  key={k}
                  name={k}
                  value={v}
                  taken={(n) => n in env}
                  onRename={(to) => setEnv(Object.fromEntries(envEntries.map(([ek, ev]) => [ek === k ? to : ek, ev])))}
                  onValue={(val) => setEnv({ ...env, [k]: val })}
                  onRemove={() => {
                    const next = { ...env }
                    delete next[k]
                    setEnv(next)
                  }}
                />
              ))}
              {adding ? (
                <div className="st-env">
                  <TextField
                    aria-label="New variable name"
                    mono
                    autoFocus
                    placeholder="NAME"
                    value={adding.key}
                    error={addErr}
                    onChange={(e) => setAdding({ ...adding, key: e.target.value })}
                    spellCheck={false}
                  />
                  <TextField
                    aria-label="New variable value"
                    mono
                    type="password"
                    autoComplete="off"
                    placeholder="value"
                    value={adding.value}
                    onChange={(e) => setAdding({ ...adding, value: e.target.value })}
                    spellCheck={false}
                  />
                  <Button
                    size="sm"
                    disabled={!adding.key.trim() || !!addErr}
                    onClick={() => {
                      setEnv({ ...env, [adding.key.trim()]: adding.value })
                      setAdding(null)
                    }}
                  >
                    Add
                  </Button>
                  <IconButton aria-label="Cancel new variable" icon={<X />} onClick={() => setAdding(null)} />
                </div>
              ) : null}
            </div>
          ) : null}
        </Section>

        <Section
          name="Other keys"
          actions={
            <Button variant="ghost" size="sm" onClick={onEditJson}>
              Edit in JSON
            </Button>
          }
        >
          <LinkRow k="hooks" title="Hooks" detail={summary ? (summary.hookCommands ? `${summary.hookCommands} on ${summary.hookEvents} event${summary.hookEvents === 1 ? '' : 's'}` : 'None') : '…'} onOpen={() => onOpen('hooks')} />
          <LinkRow k="permissions" title="Permissions" detail={permLine} onOpen={() => onOpen('permissions')} />
          <LinkRow
            k="skillOverrides"
            title="Skills"
            detail={summary ? `${summary.skillOverridesTotal} override${summary.skillOverridesTotal === 1 ? '' : 's'}, ${summary.skillOverridesOff} off` : '…'}
            onOpen={() => onOpen('skills')}
          />
          <LinkRow k="enabledPlugins" title="Plugins" detail={summary ? `${summary.pluginsEnabled} of ${summary.pluginsTotal} on` : '…'} onOpen={() => onOpen('plugins')} />
          {otherKeys.map((k) => (
            <Row key={k} k={k} name={<code>{k}</code>} edited={edited(k)}>
              <code className="st-raw" title={kindOf(obj[k])}>
                {preview(obj[k])}
              </code>
            </Row>
          ))}
        </Section>
      </div>
    </div>
  )
}

function LinkRow({ k, title, detail, onOpen }: { k: string; title: string; detail: string; onOpen: () => void }): JSX.Element {
  return (
    <button type="button" className="st-row st-row--link" data-st-key={k} onClick={onOpen}>
      <span className="st-row__name">{title}</span>
      <span className="st-row__value">
        {detail}
        <ChevronRight size={16} strokeWidth={1.8} aria-hidden />
      </span>
    </button>
  )
}
