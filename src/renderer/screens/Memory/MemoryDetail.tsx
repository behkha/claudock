import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { MemoryFileContent, MemoryFileInfo } from '@shared/api/memory'
import { formatBytes, formatDateTime, tildify } from '@shared/format'
import {
  Button,
  ChangedOnDisk,
  CodeEditor,
  ConfirmDialog,
  DetailPane,
  DetailTools,
  MarkdownView,
  SaveDock,
  Segmented,
  Select,
  Spinner,
  TextField,
  useToast
} from '@/components'
import { api, useApi } from '@/lib/api'
import { shortWhen } from '@/lib/dates'
import { useNavGuard } from '@/lib/nav'

const TYPES = ['user', 'feedback', 'project', 'reference']

interface Props {
  info: MemoryFileInfo
  projectName: string
  onDirtyChange: (dirty: boolean) => void
  onSaved: () => void
  onTrashed: () => void
}

export function MemoryDetail({ info, projectName, onDirtyChange, onSaved, onTrashed }: Props): JSX.Element {
  const toast = useToast()
  const [file, setFile] = useState<MemoryFileContent | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [type, setType] = useState('')
  const [body, setBody] = useState('')
  const [mode, setMode] = useState<'edit' | 'read'>('read')
  const [saving, setSaving] = useState(false)
  const [confirm, setConfirm] = useState(false)
  const [dropLine, setDropLine] = useState(true)
  const [busy, setBusy] = useState(false)
  // mtime of the content the editor started from (sent with Save), and the newest read of the file on disk
  const [baseMtime, setBaseMtime] = useState(0)
  const [disk, setDisk] = useState<MemoryFileContent | null>(null)
  const cfg = useApi(() => api.system.configInfo(), [])
  const absPath = cfg.data ? tildify(`${cfg.data.configDir}${cfg.data.sep}${info.rel}`, cfg.data.home) : info.rel

  const load = useCallback(() => {
    setError(null)
    return api.memory.read(info.rel).then(
      (f) => {
        setFile(f)
        setBaseMtime(f.mtimeMs)
        setDisk(null)
        setName(f.name)
        setDescription(f.description)
        setType(f.type)
        setBody(f.body)
      },
      (e: Error) => setError(e.message)
    )
  }, [info.rel])

  useEffect(() => {
    setFile(null)
    setMode('read')
    void load()
  }, [load])

  const dirty = !!file && (name !== file.name || description !== file.description || type !== file.type || body !== file.body)
  useNavGuard(dirty)
  useEffect(() => {
    onDirtyChange(dirty)
  }, [dirty, onDirtyChange])
  useEffect(() => () => onDirtyChange(false), [onDirtyChange])

  // Claude Code writes memory files too: when the window regains focus, check whether this one changed on disk
  useEffect(() => {
    const check = (): void => {
      api.memory.read(info.rel).then(
        (d) => setDisk(d),
        () => undefined
      )
    }
    window.addEventListener('focus', check)
    return () => window.removeEventListener('focus', check)
  }, [info.rel])
  const stale = !!file && !!disk && disk.mtimeMs !== baseMtime
  // nothing to lose: show the new content straight away
  useEffect(() => {
    if (stale && !dirty) void load()
  }, [stale, dirty, load])

  const save = useCallback(async () => {
    if (!file || !dirty || stale) return
    setSaving(true)
    try {
      await api.memory.save(info.rel, { name, description, type }, body, baseMtime)
      toast('Saved. Snapshot kept in Backups.', { kind: 'success' })
      await load()
      onSaved()
    } catch (e) {
      const m = (e as Error).message
      if (m.startsWith('CHANGED_ON_DISK')) {
        setDisk(await api.memory.read(info.rel).catch(() => null))
        toast(`${info.file} changed on disk. Nothing was written.`, { kind: 'error' })
      } else toast(m, { kind: 'error' })
    } finally {
      setSaving(false)
    }
  }, [file, dirty, stale, info.rel, info.file, name, description, type, body, baseMtime, toast, load, onSaved])
  const saveRef = useRef(save)
  saveRef.current = save
  const onEditorSave = useCallback(() => void saveRef.current(), [])

  // Cmd+S / Ctrl+S works wherever the focus is, not only inside the editor
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.defaultPrevented || e.key.toLowerCase() !== 's' || e.altKey || e.shiftKey) return
      if (!(window.claudock.platform === 'darwin' ? e.metaKey : e.ctrlKey)) return
      e.preventDefault()
      void saveRef.current()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])

  async function reloadFromDisk(): Promise<void> {
    await load()
    onSaved()
  }
  function keepMine(): void {
    if (disk) setBaseMtime(disk.mtimeMs)
    setDisk(null)
  }

  const typeOptions = useMemo(() => {
    const opts = TYPES.map((t) => ({ value: t, label: t }))
    if (type && !TYPES.includes(type)) opts.push({ value: type, label: type })
    return [{ value: '', label: 'Not set' }, ...opts]
  }, [type])

  async function trash(): Promise<void> {
    setBusy(true)
    try {
      await api.memory.trash(info.rel, !!file?.indexed && dropLine)
      toast(file?.indexed && dropLine ? 'Moved to Trash. Line removed from MEMORY.md.' : 'Moved to Trash.', { kind: 'success' })
      onDirtyChange(false)
      onTrashed()
    } catch (e) {
      toast((e as Error).message, { kind: 'error' })
    } finally {
      setBusy(false)
      setConfirm(false)
    }
  }

  if (error) {
    return (
      <DetailPane title={info.title} path={absPath} reveal={info.rel}>
        <p role="alert" style={{ color: 'var(--danger)' }}>
          {error}
        </p>
      </DetailPane>
    )
  }
  if (!file) {
    return (
      <DetailPane title={info.title} path={absPath} reveal={info.rel}>
        <Spinner />
      </DetailPane>
    )
  }

  return (
    <>
      <DetailPane
        title={info.isIndex ? 'MEMORY.md' : file.name || info.title}
        path={absPath}
        reveal={info.rel}
        facts={[
          ['Project', projectName],
          !info.isIndex && !!file.type && ['Type', file.type],
          ['Changed', <span title={formatDateTime(file.mtimeMs)}>{shortWhen(file.mtimeMs)}</span>],
          ['Size', formatBytes(info.bytes)]
        ]}
        actions={
          <Button variant="danger" onClick={() => setConfirm(true)}>
            Move to Trash
          </Button>
        }
      >
        <DetailTools>
          <Segmented
            aria-label="Show"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'read', label: 'Read' },
              { value: 'edit', label: 'Edit' }
            ]}
          />
        </DetailTools>
        {dirty ? <SaveDock saving={saving} disabled={stale} onSave={() => void save()} onDiscard={() => void load()} /> : null}
        {stale ? <ChangedOnDisk file={info.file} dirty onReload={() => void reloadFromDisk()} onKeep={keepMine} /> : null}
        {mode === 'edit' ? (
          <div className="mem-form">
            {info.isIndex ? null : (
              <>
                <TextField label="Name" value={name} onChange={(e) => setName(e.target.value)} />
                <Select label="Type" value={type} onChange={setType} options={typeOptions} />
                <TextField className="mem-form__wide" label="Description" multiline rows={2} value={description} onChange={(e) => setDescription(e.target.value)} />
              </>
            )}
            <div className="mem-form__wide">
              <CodeEditor aria-label="Memory body" language="markdown" value={body} onChange={setBody} minHeight={260} onSave={onEditorSave} />
            </div>
          </div>
        ) : (
          <>
            {!info.isIndex && description ? <p className="mem-desc">{description}</p> : null}
            {body.trim() ? <MarkdownView source={body} stripFrontmatter={false} /> : <p className="mem-none">Empty</p>}
          </>
        )}
      </DetailPane>
      <ConfirmDialog
        open={confirm}
        tone="danger"
        busy={busy}
        title="Move this memory to Trash?"
        description={
          <>
            <p>
              <code>{info.file}</code> goes to the Trash. Claude will stop using it in this project.
            </p>
            {file.indexed ? (
              <label className="mem-check">
                <input type="checkbox" checked={dropLine} onChange={(e) => setDropLine(e.target.checked)} />
                <span>Also remove its line from MEMORY.md</span>
              </label>
            ) : null}
          </>
        }
        confirmLabel="Move to Trash"
        onCancel={() => setConfirm(false)}
        onConfirm={() => void trash()}
      />
    </>
  )
}
