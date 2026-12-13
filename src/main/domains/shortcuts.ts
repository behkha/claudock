import type { IpcMain } from 'electron'
import crypto from 'node:crypto'
import fsp from 'node:fs/promises'
import {
  KEYBINDINGS_FILE,
  editDoc,
  kbModel,
  keyProblem,
  normalizeKey,
  overridesOf,
  reservedIn,
  shapeError,
  type KbCatalogue,
  type ShortcutsApi,
  type ShortcutsEdit,
  type ShortcutsState
} from '@shared/api/keybindings'
import { readText, stat } from '../fsx'
import { defineDomain } from '../ipcx'
import { assertWritable, resolveInside } from '../paths'
import { restoreSnapshot, safeWriteJson, trash, withFileLock } from '../safeWrite'
import bundledJson from '../keybindings.bundled.json'

/**
 * Shortcuts: Claude Code's keyboard shortcuts and the user's changes in `<config dir>/keybindings.json`, which only
 * Claude Code in a terminal reads (it reloads the file live). The catalogue of contexts, actions and default keys is
 * bundled (`npm run keybindings` rebuilds it from the docs); it is never fetched at launch.
 * Every change re-reads the file inside the lock, applies one edit to it (only the entries it changes; anything unknown
 * stays), and writes it through safeWrite, so a snapshot of the file before it lands in Backups. A file that does not
 * parse, or has the wrong shape, is shown as broken and never written.
 */

const catalogue = bundledJson as KbCatalogue
const model = kbModel(catalogue)

type Read = { kind: 'absent' } | { kind: 'broken'; error: string } | { kind: 'ok'; doc: Record<string, unknown> }

async function readFile(): Promise<Read> {
  const abs = resolveInside(KEYBINDINGS_FILE)
  const st = await stat(abs)
  if (!st) return { kind: 'absent' }
  if (!st.isFile) return { kind: 'broken', error: `${KEYBINDINGS_FILE} is not a regular file.` }
  const text = (await readText(abs)).replace(/^\uFEFF/, '')
  if (text.trim() === '') return { kind: 'ok', doc: {} }
  let doc: unknown
  try {
    doc = JSON.parse(text)
  } catch (e) {
    return { kind: 'broken', error: `Not valid JSON: ${(e as Error).message}` }
  }
  const problem = shapeError(doc)
  if (problem) return { kind: 'broken', error: problem }
  return { kind: 'ok', doc: doc as Record<string, unknown> }
}

function stateOf(r: Read): ShortcutsState {
  const path = resolveInside(KEYBINDINGS_FILE)
  if (r.kind === 'broken') return { kind: 'broken', path, error: r.error }
  return { kind: 'ok', exists: r.kind === 'ok', path, catalogue, overrides: r.kind === 'ok' ? overridesOf(r.doc) : {} }
}

/** Hash of the file's bytes as they are on disk ('' when there is none). */
async function fileHash(): Promise<string> {
  const data = await fsp.readFile(resolveInside(KEYBINDINGS_FILE)).catch(() => null)
  return data ? crypto.createHash('sha256').update(data).digest('hex') : ''
}

const REASONS: Record<ShortcutsEdit['op'], string> = {
  assign: 'Change a shortcut',
  remove: 'Turn a shortcut off',
  reset: 'Put a shortcut back to default',
  resetAll: 'Put all shortcuts back to default'
}

function checkEdit(e: unknown): ShortcutsEdit {
  const x = e as Partial<Record<string, unknown>> | null
  const str = (v: unknown): v is string => typeof v === 'string' && v.trim() !== '' && v.length < 200
  if (!x || typeof x !== 'object') throw new Error('Unknown change')
  if (x.op === 'resetAll') return { op: 'resetAll' }
  if (!str(x.context)) throw new Error('Unknown change')
  if (x.op === 'assign' && str(x.action) && str(x.key) && (x.replace == null || str(x.replace)))
    return { op: 'assign', context: x.context, action: x.action, key: x.key, replace: (x.replace as string | null | undefined) ?? null }
  if (x.op === 'remove' && str(x.key)) return { op: 'remove', context: x.context, key: x.key }
  if (x.op === 'reset' && str(x.action)) return { op: 'reset', context: x.context, action: x.action }
  throw new Error('Unknown change')
}

const impl: ShortcutsApi = {
  async load() {
    return stateOf(await readFile())
  },

  async edit(input) {
    const e = checkEdit(input)
    const fixed = e.op === 'assign' ? reservedIn(model, normalizeKey(e.key)) : null
    if (fixed) throw new Error(`${fixed}. Claude Code does not let this key change.`)
    const slip = e.op === 'assign' ? keyProblem(normalizeKey(e.key)) : null
    if (slip) throw new Error(slip)
    assertWritable()
    return withFileLock(KEYBINDINGS_FILE, async () => {
      // re-read inside the lock: Claude Code or the user may have changed the file since the screen read it
      const r = await readFile()
      if (r.kind === 'broken') throw new Error(`${KEYBINDINGS_FILE} could not be read, nothing was written. ${r.error}`)
      const doc = r.kind === 'ok' ? r.doc : {}
      // no file until the first change
      if (!editDoc(model, doc, e)) return { state: stateOf(r), undo: null }
      const w = await safeWriteJson(KEYBINDINGS_FILE, doc, REASONS[e.op])
      return { state: stateOf({ kind: 'ok', doc }), undo: { snapshotId: w.snapshotId, written: await fileHash() } }
    })
  },

  async undo(u) {
    assertWritable()
    const x = u && typeof u === 'object' ? (u as { snapshotId?: unknown; written?: unknown }) : {}
    const id = x.snapshotId
    if ((id !== null && typeof id !== 'string') || typeof x.written !== 'string' || !x.written) throw new Error('Nothing to undo')
    return withFileLock(KEYBINDINGS_FILE, async () => {
      // only the change this Undo belongs to is taken back: after a later change the file is left alone
      if ((await fileHash()) !== x.written) throw new Error(`${KEYBINDINGS_FILE} changed after that, so nothing was undone. The earlier file is in Backups.`)
      // the snapshot holds the file as it was, byte for byte; with none there was no file before the change
      if (id) await restoreSnapshot(id, KEYBINDINGS_FILE, 'Undo a shortcut change')
      else if (await stat(resolveInside(KEYBINDINGS_FILE))) await trash(KEYBINDINGS_FILE)
      return stateOf(await readFile())
    })
  }
}

export function register(ipcMain: IpcMain): void {
  defineDomain(ipcMain, 'shortcuts', impl)
}
