import fs from 'node:fs'
import path from 'node:path'

/** The invented token in the work folder's MCP server: it must never reach a snapshot in full, a page or a log. */
export const DESKTOP_FAKE_SECRET = 'ghp_FAKEfake0000DoNotUse0000desk0000'

/**
 * Builds a SYNTHETIC Claude desktop data root in `dir` (what `~/Library/Application Support/Claude` holds), for
 * Shortcuts › Desktop app: nothing is copied from a real Claude folder. Every folder carries `.claudock-fixture`, so a
 * development build may write it, and its "Claude" runs while `.claudock-running` is there (no process is touched).
 *   work/      2-space indent, an MCP server with an invented token, Side chat off, a key from a newer Claude
 *              (`future_action`), Quick Entry on double-tap opt; its Claude runs
 *   personal/  tab indent, no shortcut settings at all; its Claude is closed
 *   (top)      Default: custom keys off (`customShortcutsLatched: false`); closed
 * Plain Node only, like the other fixtures. `dir` must be missing or empty.
 */
export function buildDesktopFixture(dir: string): void {
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Error(`desktop fixture: ${dir} is not empty`)
  const w = (rel: string, content: string): void => {
    const p = path.join(dir, rel)
    fs.mkdirSync(path.dirname(p), { recursive: true })
    fs.writeFileSync(p, content, { mode: 0o600 })
  }
  for (const f of ['', 'work', 'personal']) w(path.join(f, '.claudock-fixture'), '')
  w('work/.claudock-running', '')

  w(
    'work/claude_desktop_config.json',
    JSON.stringify(
      {
        mcpServers: {
          github: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'], env: { GITHUB_PERSONAL_ACCESS_TOKEN: DESKTOP_FAKE_SECRET } }
        },
        preferences: {
          menuBarEnabled: true,
          quickEntryShortcut: 'double-tap-option',
          customShortcutsLatched: true,
          epitaxyPrefs: { customShortcuts: { toggle_side_chat: null, future_action: 'ctrl+cmd+u' }, lostShortcuts: [] }
        }
      },
      null,
      2
    ) + '\n'
  )
  w('personal/claude_desktop_config.json', JSON.stringify({ preferences: { menuBarEnabled: false, customShortcutsLatched: true } }, null, '\t'))
  w('claude_desktop_config.json', JSON.stringify({ preferences: { customShortcutsLatched: false } }, null, 2) + '\n')
}
