Claudock is an unofficial desktop app for your Claude Code setup: settings, hooks, skills, MCP servers, memory and sessions in one window, without hand-editing the files in `~/.claude`.

## What's new in 0.10.0

- **A new look, with your running sessions first.** Today draws each running session as a stack of containers, one for every 25k tokens in its context, and lights the session that waits for you. Limits, today's sessions and the last seven days sit beside it, in light and dark.
- **Five places instead of the sidebar.** Home, Configure, Extend, Your data and Maintain are at the top, and the open place's screens are the words below them. Every screen keeps its name, and ⌘K or Ctrl+K still finds them all. The folder menu at the top left holds your profiles, the version and What's new.
- **Lists in three parts.** Skills, agents, plugins, MCP servers, projects, backups and the other lists show the list, the item you picked and its facts side by side.
- **The menu bar popover, the share images and the first run match.** The same limits and sessions, drawn the new way.
- **Newer models and keys.** Settings offers Opus 5.6 and Sonnet 5.6 and the share card knows their prices, offline too, and Shortcuts knows the keys Claude Code added this month.

Coming from 0.5 or earlier? Since 0.6 a new version downloads, installs and restarts from inside Claudock, and this list shows what changed.

## Download

| Your computer | File |
|---|---|
| Mac with Apple silicon (M1 or later) | `Claudock-…-arm64.dmg` |
| Mac with Intel | `Claudock-…-x64.dmg` |
| Windows | `Claudock-Setup-….exe` |
| Linux | `.AppImage` (any distribution) or `.deb` (Debian, Ubuntu), `x86_64`/`amd64` or `arm64` |

The `.zip` and `latest*.yml` files are what Update in Claudock downloads; you don't need them.

### First launch

`npx claudock` and the install scripts skip these steps.

**macOS.** The app is not notarized by Apple yet, so macOS stops the first launch. Open the `.dmg`, drag Claudock to Applications and open it once. When macOS says it can't verify the app, click Done, then open **System Settings › Privacy & Security**, scroll down, click **Open Anyway** next to Claudock and confirm. You only do this once. If macOS says the app is damaged instead, run this in Terminal and open it again:

```
xattr -dr com.apple.quarantine /Applications/Claudock.app
```

**Windows.** The installer is not code-signed yet. If SmartScreen shows "Windows protected your PC", click **More info**, then **Run anyway**.

**Linux.** For the AppImage: `chmod +x Claudock-*.AppImage`, then run it. For the `.deb`: `sudo apt install ./Claudock-*.deb`.

Claudock reads and writes `~/.claude` (or `CLAUDE_CONFIG_DIR`). It saves a snapshot of every file before changing it, and you can restore it from **Backups**. Team also writes into the team folder you pick and two keys in a connected project's `.claude/settings.json`, and Permissions › Projects takes a rule out of a project's `.claude/settings.json` or `settings.local.json` when you remove it there. Shortcuts › Desktop app writes the shortcut entries of a Claude data folder's `claude_desktop_config.json`. Nowhere else.
