import { useEffect, useMemo, useState } from 'react'
import { FileText, Plus } from 'lucide-react'
import { formatBytes } from '@shared/format'
import { Button, EmptyState, ListDetailLayout, ListGroup, ListPane, ListRow, useToast } from '@/components'
import { api, useApi } from '@/lib/api'
import { useSelectId } from '@/lib/hooks'
import type { ScreenProps } from '@/lib/nav'
import { PromptDialog } from './PromptDialog'
import { RuleDetail } from './RuleDetail'
import { hasDraft } from './store'
import './rules.css'

export default function RulesScreen({ selectId }: ScreenProps): JSX.Element {
  const toast = useToast()
  const [sel, setSel] = useSelectId(selectId?.replace(/\\/g, '/'))
  const { data, error, loading, reload } = useApi(() => api.rules.list(), [])
  const [query, setQuery] = useState('')
  const [creating, setCreating] = useState(false)
  const [focusTick, setFocusTick] = useState(0)
  const [, setDraftTick] = useState(0)

  useEffect(() => {
    const onFocus = (): void => {
      reload()
      setFocusTick((t) => t + 1)
    }
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [reload])

  const items = useMemo(() => data ?? [], [data])
  const q = query.trim().toLowerCase()
  const visible = useMemo(
    () => (q ? items.filter((i) => i.name.toLowerCase().includes(q) || (i.title ?? '').toLowerCase().includes(q)) : items),
    [items, q]
  )
  const claude = visible.find((i) => i.kind === 'claude')
  const rules = visible.filter((i) => i.kind === 'rule')
  const selected = items.find((i) => i.id === sel) ?? items[0]
  const ruleCount = items.filter((i) => i.kind === 'rule').length

  function changed(next?: string): void {
    reload()
    if (next) setSel(next)
  }

  const row = (i: (typeof items)[number]): JSX.Element => (
    <ListRow
      key={i.id}
      selected={selected?.id === i.id}
      title={
        <>
          {i.name}
          {hasDraft(i.id) ? <span className="rl-dot" role="img" aria-label="unsaved changes" /> : null}
        </>
      }
      subtitle={i.title ?? undefined}
      meta={i.missing ? 'Not created' : i.size === 0 ? 'Empty' : formatBytes(i.size)}
      onSelect={() => setSel(i.id)}
    />
  )

  return (
    <>
      <ListDetailLayout
        list={
          <ListPane
            title="CLAUDE.md & rules"
            count={items.length ? ruleCount + (claude ? 1 : 0) : undefined}
            actions={<Button icon={<Plus aria-hidden />} onClick={() => setCreating(true)}>New rule</Button>}
            search={{ value: query, onChange: setQuery, placeholder: 'Filter rules' }}
            loading={loading && !data}
            error={error}
            isEmpty={!!data && visible.length === 0}
            empty={<EmptyState title="Nothing matches" />}
          >
            {claude ? row(claude) : null}
            {claude || rules.length ? <ListGroup>Rules</ListGroup> : null}
            {rules.map(row)}
            {!q && data && rules.length === 0 ? (
              <li className="rl-none" role="presentation">
                No rules yet
              </li>
            ) : null}
          </ListPane>
        }
        detail={
          selected ? (
            <RuleDetail key={selected.id} item={selected} onChanged={changed} focusTick={focusTick} onDraft={() => setDraftTick((t) => t + 1)} />
          ) : (
            <EmptyState icon={<FileText />} title="CLAUDE.md & rules" description={loading ? 'Loading…' : (error ?? undefined)} />
          )
        }
      />
      <PromptDialog
        open={creating}
        title="New rule"
        label="Name"
        confirmLabel="Create"
        onCancel={() => setCreating(false)}
        onSubmit={async (name) => {
          const made = await api.rules.create(name)
          setCreating(false)
          toast(`Created ${made.fileName}.`, { kind: 'success' })
          changed(made.id)
        }}
      />
    </>
  )
}
