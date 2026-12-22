import { useMemo, useState } from 'react'
import { Bot, Plus } from 'lucide-react'
import { RESERVED_NAME_ERROR, isReservedName } from '@shared/names'
import { AGENT_COLORS, AGENT_MODELS, AGENT_NAME_RE, type AgentFields, type AgentInfo } from '@shared/api/agents'
import { formatBytes } from '@shared/format'
import {
  Button,
  Chip,
  ConfirmDialog,
  DetailPane,
  EmptyState,
  ListDetailLayout,
  ListGroup,
  ListPane,
  ListRow,
  MarkdownView,
  Select,
  Spinner,
  TextField
} from '@/components'
import { api, useApi } from '@/lib/api'
import { useSelectId } from '@/lib/hooks'
import type { ScreenProps } from '@/lib/nav'
import { DocEditor } from '../_ext/DocEditor'
import { ChipList, ChipsInput, PromptDialog, useDirtyGuard, useNotify } from '../_ext/ui'
import { TeamBadge, useTeamMembers } from '../Team/members'

type Filter = 'all' | 'user' | 'plugin'

const TOOL_SUGGESTIONS = ['Read', 'Write', 'Edit', 'MultiEdit', 'Grep', 'Glob', 'Bash', 'WebFetch', 'WebSearch', 'Task', 'TodoWrite', 'NotebookEdit']

function findAgent(list: AgentInfo[], sel: string): AgentInfo | undefined {
  return list.find((a) => a.id === sel) ?? list.find((a) => a.name === sel)
}

export default function AgentsScreen({ selectId }: ScreenProps): JSX.Element {
  const team = useTeamMembers('agents')
  const { data, error, loading, reload } = useApi(() => api.agents.list(), [])
  const [selected, setSelected] = useSelectId(selectId)
  const [filter, setFilter] = useState<Filter>('all')
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)
  const [busy, setBusy] = useState(false)
  const notify = useNotify()
  const guard = useDirtyGuard(setSelected)

  const agents = useMemo(() => data?.agents ?? [], [data])
  const q = query.trim().toLowerCase()
  const view = useMemo(
    () =>
      agents.filter((a) => {
        if (filter !== 'all' && a.source !== filter) return false
        return !q || `${a.name} ${a.description} ${a.label}`.toLowerCase().includes(q)
      }),
    [agents, filter, q]
  )
  const current = useMemo(() => (selected === undefined ? view[0] : findAgent(agents, selected)), [selected, view, agents])
  const nUser = agents.filter((a) => a.source === 'user').length
  const nPlugin = agents.length - nUser

  async function create(name: string): Promise<void> {
    setBusy(true)
    try {
      const r = await api.agents.create(name)
      notify.saved(null, `Created ${r.id}. Describe when Claude should use it.`)
      setCreating(false)
      setFilter('all')
      setQuery('')
      guard.request(r.id)
      reload()
    } catch (e) {
      notify.failed(e)
    } finally {
      setBusy(false)
    }
  }

  const groups = [
    { key: 'user', title: 'Your agents', items: view.filter((a) => a.source === 'user') },
    { key: 'plugin', title: 'Plugin agents', items: view.filter((a) => a.source === 'plugin') }
  ].filter((g) => g.items.length > 0)

  const list = (
    <ListPane
      title="Agents"
      count={data ? agents.length : undefined}
      actions={<Button icon={<Plus aria-hidden />} onClick={() => setCreating(true)}>New agent</Button>}
      search={{ value: query, onChange: setQuery, placeholder: 'Filter agents' }}
      filters={
        <>
          <Chip selected={filter === 'all'} onClick={() => setFilter('all')} count={agents.length}>
            All
          </Chip>
          <Chip selected={filter === 'user'} onClick={() => setFilter('user')} count={nUser}>
            Yours
          </Chip>
          <Chip selected={filter === 'plugin'} onClick={() => setFilter('plugin')} count={nPlugin}>
            Plugin
          </Chip>
        </>
      }
      loading={loading}
      error={data ? error : null}
      isEmpty={!!data && view.length === 0}
      empty={
        agents.length === 0 ? (
          <EmptyState
            icon={<Bot />}
            title="No agents yet"
            action={
              <Button variant="primary" icon={<Plus size={14} />} onClick={() => setCreating(true)}>
                New agent
              </Button>
            }
          />
        ) : (
          <EmptyState title="No agents match" />
        )
      }
    >
      {data
        ? groups.flatMap((g) => [
            groups.length > 1 ? <ListGroup key={`g:${g.key}`}>{g.title}</ListGroup> : null,
            ...g.items.map((a) => (
              <ListRow
                key={a.id}
                title={a.name}
                subtitle={a.description || 'No description'}
                meta={team.has(a.id) ? <><TeamBadge />{a.model ? ` ${a.model}` : null}</> : a.model || undefined}
                selected={current?.id === a.id}
                onSelect={() => guard.request(a.id)}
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
        title="Could not load agents"
        description={error ?? 'Something went wrong.'}
        action={
          <Button variant="primary" onClick={reload}>
            Try again
          </Button>
        }
      />
    )
  } else if (!current) {
    detail = <EmptyState icon={<Bot />} title="Select an agent" />
  } else {
    detail = (
      <AgentDetail
        key={current.id}
        agent={current}
        setDirty={guard.setDirty}
        onChanged={reload}
        onGone={() => {
          reload()
          setSelected(undefined)
        }}
        onOpen={(id) => {
          reload()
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
        title="New agent"
        label="Agent name"
        placeholder="code-reviewer"
        mono
        confirmLabel="Create agent"
        busy={busy}
        validate={(v) => (!v ? 'Enter a name.' : !AGENT_NAME_RE.test(v) ? 'Use lowercase letters, numbers and hyphens (up to 64).' : isReservedName(v) ? RESERVED_NAME_ERROR : agents.some((a) => a.id === `agents/${v}.md`) ? 'An agent with this name already exists.' : null)}
        onSubmit={(v) => void create(v)}
        onCancel={() => setCreating(false)}
      />
    </>
  )
}

function AgentDetail({
  agent,
  setDirty,
  onChanged,
  onGone,
  onOpen
}: {
  agent: AgentInfo
  setDirty: (d: boolean) => void
  onChanged: () => void
  onGone: () => void
  onOpen: (id: string) => void
}): JSX.Element {
  const notify = useNotify()
  const { data: doc, error, reload } = useApi(() => api.agents.read(agent.id), [agent.id])
  const [confirmTrash, setConfirmTrash] = useState(false)
  const [busy, setBusy] = useState(false)

  async function duplicate(): Promise<void> {
    setBusy(true)
    try {
      const r = await api.agents.duplicate(agent.id)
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
      await api.agents.trash(agent.id)
      notify.saved(null, `Moved ${agent.name} to the Trash.`)
      setConfirmTrash(false)
      onGone()
    } catch (e) {
      notify.failed(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <DetailPane
      title={agent.name}
      path={agent.path}
      reveal={agent.id}
      facts={[
        agent.readOnly && ['From', `Plugin ${agent.plugin}`],
        agent.readOnly && ['Model', doc?.fields.model || 'Not set'],
        agent.readOnly && !!doc?.fields.color && ['Color', doc.fields.color],
        !!doc && ['Size', formatBytes(doc.size)]
      ]}
      actions={
        <>
          <Button variant="primary" onClick={() => void api.system.openInEditor(agent.id).catch(notify.failed)}>
            Open in editor
          </Button>
          <Button variant="secondary" disabled={busy} onClick={() => void duplicate()}>
            {agent.readOnly ? 'Copy to my agents' : 'Duplicate'}
          </Button>
          {agent.readOnly ? null : (
            <Button variant="danger" disabled={busy} onClick={() => setConfirmTrash(true)}>
              Move to Trash
            </Button>
          )}
        </>
      }
    >
      <div className="ext-body">
        {error && !doc ? (
          <p className="ext-error" role="alert">
            {error}
          </p>
        ) : !doc ? (
          <Spinner />
        ) : agent.readOnly ? (
          <>
            <p className="ext-desc">{doc.fields.description}</p>
            <div className="ext-field">
              <span className="ext-label">Tools</span>
              <ChipList items={doc.fields.tools} empty="All tools" />
            </div>
            <MarkdownView source={doc.text} />
          </>
        ) : (
          <DocEditor<AgentFields>
            doc={doc}
            bodyLabel="Instructions"
            fileLabel="Agent file"
            validate={(f) => (!f.name.trim() ? 'Enter a name.' : null)}
            renderForm={(f, patch, disabled) => <AgentForm fields={f} patch={patch} disabled={disabled} original={doc.fields.name} />}
            saveForm={(fields, body, base) => api.agents.save(agent.id, { fields, body, baseMtimeMs: base })}
            saveRaw={(text, base) => api.agents.saveRaw(agent.id, text, base)}
            onSaved={() => {
              reload()
              onChanged()
            }}
            onDirty={setDirty}
          />
        )}
      </div>
      <ConfirmDialog
        open={confirmTrash}
        title={`Move ${agent.name} to Trash?`}
        description="The agent file goes to the Trash. You can put it back from there."
        confirmLabel="Move to Trash"
        tone="danger"
        busy={busy}
        onConfirm={() => void trash()}
        onCancel={() => setConfirmTrash(false)}
      />
    </DetailPane>
  )
}

function AgentForm({ fields, patch, disabled, original }: { fields: AgentFields; patch: (p: Partial<AgentFields>) => void; disabled: boolean; original: string }): JSX.Element {
  const nameChanged = fields.name.trim() !== original
  const nameError = !fields.name.trim() ? 'Enter a name.' : nameChanged && !AGENT_NAME_RE.test(fields.name.trim()) ? 'Use lowercase letters, numbers and hyphens (up to 64).' : nameChanged && isReservedName(fields.name) ? RESERVED_NAME_ERROR : undefined
  const models = AGENT_MODELS.includes(fields.model) || fields.model === '' ? AGENT_MODELS : [...AGENT_MODELS, fields.model]
  const colors = AGENT_COLORS.includes(fields.color) || fields.color === '' ? AGENT_COLORS : [...AGENT_COLORS, fields.color]
  return (
    <div className="ext-form">
      <TextField label="Name" mono value={fields.name} error={nameError} disabled={disabled} spellCheck={false} onChange={(e) => patch({ name: e.target.value })} />
      <TextField
        label="Description"
        multiline
        rows={3}
        value={fields.description}
        disabled={disabled}
        onChange={(e) => patch({ description: e.target.value })}
      />
      <div className="ext-form__row">
        <Select
          label="Model"
          value={fields.model}
          disabled={disabled}
          onChange={(v) => patch({ model: v })}
          options={[{ value: '', label: 'Not set' }, ...models.map((m) => ({ value: m, label: m === 'inherit' ? 'inherit (use the session model)' : m }))]}
        />
        <Select label="Color" value={fields.color} disabled={disabled} onChange={(v) => patch({ color: v })} options={[{ value: '', label: 'None' }, ...colors.map((c) => ({ value: c, label: c }))]} />
      </div>
      <div className="ext-field">
        <span className="ext-label">Tools</span>
        <ChipsInput aria-label="Tools" value={fields.tools} onChange={(tools) => patch({ tools })} suggestions={TOOL_SUGGESTIONS} placeholder="All tools" disabled={disabled} />
      </div>
    </div>
  )
}
