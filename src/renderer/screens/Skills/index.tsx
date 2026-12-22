import { useEffect, useMemo, useState } from 'react'
import { Plus, Sparkles } from 'lucide-react'
import { formatEstimate, type ContextItem } from '@shared/api/context'
import { RESERVED_NAME_ERROR, isReservedName } from '@shared/names'
import { SKILL_NAME_RE, type SkillInfo } from '@shared/api/skills'
import { formatBytes, formatCount } from '@shared/format'
import { parseFrontmatter } from '@shared/frontmatter'
import {
  Button,
  Chip,
  CodeEditor,
  ConfirmDialog,
  DetailPane,
  DetailTools,
  EmptyState,
  ListDetailLayout,
  ListGroup,
  ListPane,
  ListRow,
  MarkdownView,
  SaveDock,
  Segmented,
  Spinner,
  Toggle
} from '@/components'
import { api, useApi } from '@/lib/api'
import { useSelectId } from '@/lib/hooks'
import { useNav, type ScreenProps, useNavGuard } from '@/lib/nav'
import { FrontmatterFacts, PromptDialog, useDirtyGuard, useNotify, useSaveShortcut } from '../_ext/ui'
import { FileTree } from './FileTree'
import { TeamBadge, useTeamMembers } from '../Team/members'

type Filter = 'all' | 'on' | 'off' | 'synced' | 'plugin'

const BIG_COPY_BYTES = 200 * 1024 * 1024

function findSkill(skills: SkillInfo[], sel: string): SkillInfo | undefined {
  return (
    skills.find((s) => s.id === sel) ??
    skills.find((s) => s.skillFile === sel) ??
    skills.find((s) => s.key === sel) ??
    skills.find((s) => s.name === sel) ??
    skills.find((s) => s.id !== '' && sel.startsWith(s.id + '/'))
  )
}

/** At the right of a row: that it is off or half off, else what it adds to every session. */
function stateText(s: SkillInfo, item: ContextItem | undefined): string | undefined {
  if (!s.enabled) return 'Off'
  // the two values between on and off: Claude sees only the name, or nothing while /name still runs it (Context's switch)
  if (s.override === 'name-only') return 'Name only'
  if (s.override === 'user-invocable-only') return `/${s.key} only`
  return item?.tokens ? formatEstimate(item.tokens) : undefined
}

export default function SkillsScreen({ selectId }: ScreenProps): JSX.Element {
  const team = useTeamMembers('skills')
  const { data, error, loading, reload } = useApi(() => api.skills.list(), [])
  const [selected, setSelected] = useSelectId(selectId)
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)
  const [createBusy, setCreateBusy] = useState(false)
  const [bulk, setBulk] = useState<{ enabled: boolean; keys: string[] } | null>(null)
  const [bulkBusy, setBulkBusy] = useState(false)
  const notify = useNotify()
  const guard = useDirtyGuard(setSelected)

  const skills = useMemo(() => data?.skills ?? [], [data])

  /* what each skill adds to a session, from the Context screen's own count */
  const context = useApi(() => api.context.list(), [])
  const load = useMemo(() => new Map((context.data?.items ?? []).filter((i) => i.kind === 'skill').map((i) => [i.id, i])), [context.data])

  /* ---------------------------------------------------------------- filtering */
  const q = query.trim().toLowerCase()
  const counts = useMemo(
    () => ({
      all: skills.length,
      on: skills.filter((s) => s.enabled).length,
      off: skills.filter((s) => !s.enabled).length,
      synced: skills.filter((s) => s.source === 'synced').length,
      plugin: skills.filter((s) => s.source === 'plugin').length
    }),
    [skills]
  )
  const view = useMemo(
    () =>
      skills.filter((s) => {
        if (filter === 'on' && !s.enabled) return false
        if (filter === 'off' && s.enabled) return false
        if (filter === 'synced' && s.source !== 'synced') return false
        if (filter === 'plugin' && s.source !== 'plugin') return false
        if (q && !`${s.name} ${s.label} ${s.description}`.toLowerCase().includes(q)) return false
        return true
      }),
    [skills, filter, q]
  )
  const current = useMemo(() => (selected === undefined ? view[0] : findSkill(skills, selected)), [selected, view, skills])

  const toOn = view.filter((s) => s.override === 'off')
  const toOff = view.filter((s) => s.source !== 'override' && s.override !== 'off' && s.pluginEnabled !== false)

  async function applyBulk(): Promise<void> {
    if (!bulk) return
    setBulkBusy(true)
    try {
      const r = await api.skills.setEnabled(bulk.keys, bulk.enabled)
      notify.saved(r.snapshotId, 'Saved.', { changed: r.changed > 0, message: 'Nothing needed to change.' }, 'settings.json')
      setBulk(null)
      reload()
    } catch (e) {
      notify.failed(e)
    } finally {
      setBulkBusy(false)
    }
  }

  async function create(name: string): Promise<void> {
    setCreateBusy(true)
    try {
      const r = await api.skills.create(name)
      notify.saved(null, `Created skills/${name}/SKILL.md. Edit it to describe the skill.`)
      setCreating(false)
      setFilter('all')
      setQuery('')
      guard.request(r.id)
      reload()
    } catch (e) {
      notify.failed(e)
    } finally {
      setCreateBusy(false)
    }
  }

  const plugins = [...new Set(view.filter((s) => s.source === 'plugin').map((s) => s.plugin ?? ''))]
  const groups: Array<{ key: string; title: string | null; items: SkillInfo[] }> = [
    { key: 'user', title: null, items: view.filter((s) => s.source === 'user') },
    { key: 'synced', title: 'Synced', items: view.filter((s) => s.source === 'synced') },
    ...plugins.map((p) => ({ key: `plugin:${p}`, title: p, items: view.filter((s) => s.source === 'plugin' && (s.plugin ?? '') === p) })),
    { key: 'override', title: 'Override without a skill', items: view.filter((s) => s.source === 'override') }
  ]

  const list = (
    <ListPane
      title="Skills"
      count={data ? view.length : undefined}
      actions={<Button icon={<Plus aria-hidden />} onClick={() => setCreating(true)}>New skill</Button>}
      search={{ value: query, onChange: setQuery, placeholder: 'Filter skills' }}
      filters={
        <>
          <Chip selected={filter === 'all'} onClick={() => setFilter('all')} count={counts.all}>
            All
          </Chip>
          <Chip selected={filter === 'on'} onClick={() => setFilter('on')} count={counts.on}>
            On
          </Chip>
          <Chip selected={filter === 'off'} onClick={() => setFilter('off')} count={counts.off}>
            Off
          </Chip>
          {counts.synced > 0 ? (
            <Chip selected={filter === 'synced'} onClick={() => setFilter('synced')} count={counts.synced}>
              Synced
            </Chip>
          ) : null}
          <Chip selected={filter === 'plugin'} onClick={() => setFilter('plugin')} count={counts.plugin}>
            Plugin
          </Chip>
        </>
      }
      loading={loading}
      error={data?.settingsError ?? (data ? error : null)}
      isEmpty={!!data && view.length === 0}
      empty={
        skills.length === 0 ? (
          <EmptyState
            icon={<Sparkles />}
            title="No skills yet"
            action={
              <Button variant="primary" icon={<Plus size={14} />} onClick={() => setCreating(true)}>
                New skill
              </Button>
            }
          />
        ) : (
          <EmptyState title="No skills match" />
        )
      }
      footer={
        data && view.length > 0 ? (
          <div className="ext-bulk">
            <Button variant="ghost" size="sm" disabled={toOff.length === 0} onClick={() => setBulk({ enabled: false, keys: toOff.map((s) => s.key) })}>
              Turn off {toOff.length}
            </Button>
            <Button variant="ghost" size="sm" disabled={toOn.length === 0} onClick={() => setBulk({ enabled: true, keys: toOn.map((s) => s.key) })}>
              Turn on {toOn.length}
            </Button>
          </div>
        ) : undefined
      }
    >
      {data
        ? groups
            .filter((g) => g.items.length > 0)
            .flatMap((g) => [
              g.title ? <ListGroup key={`g:${g.key}`}>{g.title}</ListGroup> : null,
              ...g.items.map((s) => (
                <ListRow
                  key={s.id}
                  title={s.name}
                  meta={
                    <>
                      {team.has(s.id) ? <TeamBadge /> : null} {stateText(s, load.get(`skill:${s.key}`))}
                    </>
                  }
                  dimmed={!s.enabled}
                  selected={current?.id === s.id}
                  onSelect={() => guard.request(s.id)}
                />
              ))
            ])
        : undefined}
    </ListPane>
  )

  let detail: JSX.Element
  if (!data && loading) {
    detail = (
      <div className="empty">
        <Spinner />
      </div>
    )
  } else if (!data) {
    detail = (
      <EmptyState
        title="Could not load skills"
        description={error ?? 'Something went wrong.'}
        action={
          <Button variant="primary" onClick={reload}>
            Try again
          </Button>
        }
      />
    )
  } else if (!current) {
    detail = <EmptyState icon={<Sparkles />} title="Select a skill" />
  } else if (current.source === 'override') {
    detail = (
      <OverrideDetail
        key={current.id}
        skill={current}
        onDone={() => {
          reload()
          setSelected(undefined)
        }}
      />
    )
  } else {
    detail = (
      <SkillDetail
        key={current.id}
        skill={current}
        load={load.get(`skill:${current.key}`)}
        setDirty={guard.setDirty}
        onChanged={reload}
        onGone={() => {
          reload()
          setSelected(undefined)
        }}
        onOpen={(id) => {
          reload()
          setFilter('all')
          setQuery('')
          setSelected(id)
        }}
      />
    )
  }

  return (
    <>
      <ListDetailLayout list={list} detail={detail} />
      {guard.dialog}
      <PromptDialog
        open={creating}
        title="New skill"
        label="Skill name"
        hint="Lowercase letters, numbers and hyphens. This becomes the folder name."
        placeholder="my-skill"
        mono
        confirmLabel="Create skill"
        busy={createBusy}
        validate={(v) => (!v ? 'Enter a name.' : !SKILL_NAME_RE.test(v) ? 'Use lowercase letters, numbers and hyphens (up to 64).' : isReservedName(v) ? RESERVED_NAME_ERROR : skills.some((s) => s.source === 'user' && s.rel === `skills/${v}`) ? 'A skill with this name already exists.' : null)}
        onSubmit={(v) => void create(v)}
        onCancel={() => setCreating(false)}
      />
      <ConfirmDialog
        open={bulk !== null}
        title={bulk ? `Turn ${bulk.enabled ? 'on' : 'off'} ${bulk.keys.length} skill${bulk.keys.length === 1 ? '' : 's'}?` : ''}
        description={
          bulk
            ? `This changes skillOverrides in settings.json for every skill in the current view (filter and search applied). A snapshot is kept in Backups, so you can undo it.`
            : undefined
        }
        confirmLabel={bulk ? `Turn ${bulk.enabled ? 'on' : 'off'} ${bulk.keys.length}` : 'Confirm'}
        busy={bulkBusy}
        onConfirm={() => void applyBulk()}
        onCancel={() => setBulk(null)}
      />
    </>
  )
}

/* ------------------------------------------------------------------ override-only */

function OverrideDetail({ skill, onDone }: { skill: SkillInfo; onDone: () => void }): JSX.Element {
  const notify = useNotify()
  const [busy, setBusy] = useState(false)
  async function clear(): Promise<void> {
    setBusy(true)
    try {
      const r = await api.skills.setEnabled([skill.key], true)
      notify.saved(r.snapshotId, 'Override cleared.', { changed: r.changed > 0, message: 'Override already cleared.' }, 'settings.json')
      onDone()
    } catch (e) {
      notify.failed(e)
    } finally {
      setBusy(false)
    }
  }
  return (
    <DetailPane
      title={skill.name}
            actions={
        <Button variant="primary" loading={busy} onClick={() => void clear()}>
          Clear override
        </Button>
      }
    >
      <div className="ext-body">
        <p className="ext-desc">
          settings.json has an override for <span className="ext-mono">{skill.key}</span> ({skill.override}), but no skill with that name is installed. It has no effect.
        </p>
      </div>
    </DetailPane>
  )
}

/* ------------------------------------------------------------------ skill detail */

function from(s: SkillInfo): string | null {
  if (s.source === 'plugin') return `Plugin ${s.plugin}`
  if (s.source === 'user') return s.symlink ? 'Symlink' : null
  return ['Synced', s.syncSource, s.copies && s.copies > 1 ? `newest of ${s.copies}` : null].filter(Boolean).join(' · ')
}

function SkillDetail({
  skill,
  load,
  setDirty,
  onChanged,
  onGone,
  onOpen
}: {
  skill: SkillInfo
  load: ContextItem | undefined
  setDirty: (d: boolean) => void
  onChanged: () => void
  onGone: () => void
  onOpen: (id: string) => void
}): JSX.Element {
  const notify = useNotify()
  const { navigate } = useNav()
  const [view, setView] = useState<'read' | 'edit' | 'files'>('read')
  // a skill can be over a gigabyte, so its size comes after the rest
  const { data: size, error: sizeError } = useApi(() => api.skills.size(skill.id), [skill.id])
  const [busy, setBusy] = useState(false)
  const [confirmTrash, setConfirmTrash] = useState(false)
  const [confirmCopy, setConfirmCopy] = useState(false)
  const pluginOff = skill.source === 'plugin' && skill.pluginEnabled === false

  async function toggle(next: boolean): Promise<void> {
    setBusy(true)
    try {
      const r = await api.skills.setEnabled([skill.key], next)
      notify.saved(r.snapshotId, 'Saved.', { changed: r.changed > 0, message: 'Nothing needed to change.' }, 'settings.json')
      onChanged()
    } catch (e) {
      notify.failed(e)
    } finally {
      setBusy(false)
    }
  }

  async function duplicate(): Promise<void> {
    setConfirmCopy(false)
    setBusy(true)
    try {
      const r = await api.skills.duplicate(skill.id)
      notify.saved(null, `Copied to ${r.id}.`)
      onOpen(r.id)
    } catch (e) {
      notify.failed(e)
    } finally {
      setBusy(false)
    }
  }

  async function trash(): Promise<void> {
    setBusy(true)
    try {
      await api.skills.trash(skill.id)
      notify.saved(null, `Moved ${skill.name} to the Trash.`)
      setConfirmTrash(false)
      onGone()
    } catch (e) {
      notify.failed(e)
    } finally {
      setBusy(false)
    }
  }

  const user = !skill.readOnly

  return (
    <DetailPane
      title={skill.name}
      path={skill.dir}
      pathName="Folder"
      reveal={skill.rel}
      facts={[
        [
          'On',
          pluginOff ? (
            <button type="button" className="ext-link" onClick={() => navigate('plugins', `${skill.plugin}`)}>
              Plugin off
            </button>
          ) : (
            <Toggle checked={skill.enabled} disabled={busy} onChange={(v) => void toggle(v)} aria-label={skill.name} />
          )
        ],
        !!skill.override && skill.override !== 'off' && ['Override', skill.override],
        load?.uses !== undefined && ['Used', load.uses === 0 ? 'Never' : load.uses === 1 ? 'Once' : `${formatCount(load.uses)} times`],
        !!load?.tokens && ['Context', `${formatEstimate(load.tokens)} tokens`],
        ['Files', size ? `${formatCount(size.files)} · ${formatBytes(size.bytes)}` : sizeError ? '–' : <Spinner size={14} />],
        !!from(skill) && ['From', from(skill)]
      ]}
      actions={
        <>
          <Button variant="primary" onClick={() => void api.system.openInEditor(skill.skillFile).catch(notify.failed)}>
            Open in editor
          </Button>
          <Button disabled={busy} onClick={() => (size && size.bytes > BIG_COPY_BYTES ? setConfirmCopy(true) : void duplicate())}>
            {user ? 'Duplicate' : 'Copy to my skills'}
          </Button>
          {user ? (
            <Button variant="danger" disabled={busy} onClick={() => setConfirmTrash(true)}>
              Move to Trash
            </Button>
          ) : null}
        </>
      }
    >
      <div className="ext-body">
        <p className={skill.description ? 'ext-desc' : 'ext-desc ext-desc--muted'}>{skill.description || 'No description in its frontmatter, so Claude has little to go on.'}</p>
        <DetailTools>
          <Segmented
            aria-label="Show"
            value={view}
            onChange={setView}
            options={[{ value: 'read', label: 'Read' }, ...(user ? [{ value: 'edit' as const, label: 'Edit' }] : []), { value: 'files', label: 'Files' }]}
          />
        </DetailTools>
        {/* stays mounted behind Files, so an unsaved edit does too */}
        <div hidden={view === 'files'}>
          <SkillFile skill={skill} editing={view === 'edit'} setDirty={setDirty} onSaved={onChanged} />
        </div>
        {view === 'files' ? <FileTree skillId={skill.id} skillRel={skill.rel} /> : null}
      </div>

      <ConfirmDialog
        open={confirmTrash}
        title={`Move ${skill.name} to Trash?`}
        description={`The skill folder${size ? ` (${formatBytes(size.bytes)}, ${formatCount(size.files)} files)` : ''} goes to the Trash. You can put it back from there. Any override for it stays in settings.json.`}
        confirmLabel="Move to Trash"
        tone="danger"
        busy={busy}
        onConfirm={() => void trash()}
        onCancel={() => setConfirmTrash(false)}
      />
      <ConfirmDialog
        open={confirmCopy}
        title="Copy a large skill?"
        description={`This skill is ${size ? formatBytes(size.bytes) : 'large'}. Copying duplicates every file and can take a while.`}
        confirmLabel="Copy it"
        onConfirm={() => void duplicate()}
        onCancel={() => setConfirmCopy(false)}
      />
    </DetailPane>
  )
}

/* ------------------------------------------------------------------ SKILL.md */

function SkillFile({ skill, editing, setDirty, onSaved }: { skill: SkillInfo; editing: boolean; setDirty: (d: boolean) => void; onSaved: () => void }): JSX.Element {
  const notify = useNotify()
  const { data: doc, error, reload } = useApi(() => api.skills.read(skill.id), [skill.id])
  const [draft, setDraft] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => setDraft(null), [doc])
  const dirty = draft !== null && doc !== undefined && draft !== doc.text
  useNavGuard(dirty)
  useEffect(() => {
    setDirty(dirty)
    return () => setDirty(false)
  }, [dirty, setDirty])

  const fm = useMemo(() => parseFrontmatter(doc?.text ?? ''), [doc])
  useSaveShortcut(dirty, () => void save())

  async function save(): Promise<void> {
    if (!doc || draft === null || draft === doc.text || saving) return
    setSaving(true)
    try {
      const r = await api.skills.save(skill.id, draft, doc.mtimeMs)
      notify.saved(r.snapshotId)
      reload()
      onSaved()
    } catch (e) {
      notify.failed(e)
    } finally {
      setSaving(false)
    }
  }

  if (error && !doc) {
    return (
      <p className="ext-error" role="alert">
        {error}
      </p>
    )
  }
  if (!doc) return <Spinner />
  return (
    <div className="ext-form">
      {doc.truncated ? <p className="ext-error">{formatBytes(doc.size)}: only the first 1.5 MB is shown, and it cannot be edited here.</p> : null}
      <FrontmatterFacts data={fm.data} skip={['name', 'description']} />
      {editing && !doc.truncated ? (
        <CodeEditor aria-label="SKILL.md" language="markdown" value={draft ?? doc.text} onChange={setDraft} onSave={() => void save()} minHeight={320} />
      ) : (
        <MarkdownView source={draft ?? doc.text} />
      )}
      {dirty ? <SaveDock saving={saving} onSave={() => void save()} onDiscard={() => setDraft(null)} /> : null}
    </div>
  )
}
