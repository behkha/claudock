# Claudock

See inside your `~/.claude`. Claudock is a free desktop app that lists every skill, hook, MCP server and session, and charts six months of your Claude Code use. Every edit starts with a snapshot.

**Beta, actively maintained** · macOS, Windows, Linux · [MIT license](LICENSE.md) · Unofficial, not affiliated with Anthropic

`npx claudock` · [Download](https://github.com/behkha/claudock/releases/latest) · [Website](https://behkha.github.io/claudock/)

![Claudock on the bundled test config: the first-run reveal, the limit in the menu bar with an alert when a session waits, and settings.json restored from a snapshot](docs/demo.gif)

![A Share stats card from the bundled test config: messages, sessions, longest session, peak hour, top model and 26 weeks of activity](docs/share-card.png)

## What it does

Claudock opens the Claude Code config folder (`~/.claude`, or wherever `CLAUDE_CONFIG_DIR` points) and the MCP servers in `~/.claude.json`, with one screen for each part:

- **Today:** what each running Claude Code session is doing, which one waits for you and how much context each one carries (in tokens, as Claude Code recorded them), your limits as Claude Code reports them (5-hour and weekly today, and any window it adds), today's sessions and this week's tokens, and **Share**: your messages, sessions, longest session, peak hour, top model and 26 weeks of activity from Claude Code's own `stats-cache.json`, as a card to copy, save or post on X. The card never shows project names or prompts.
- **Optimize:** what your last 14 days of sessions spent tokens on that you can change (long sessions, returning to cold ones, sub-agents on the dearest models, command output, CLAUDE.md and rules, unused skills), one session drawn to scale, and a prompt to paste into Claude Code, which asks before each change. Claudock writes the prompt itself from counts and names, with no API call, and shows what each change did, three days and ten sessions later
- **Configure:** `settings.json` and `settings.local.json` as a form or raw JSON with history, `CLAUDE.md` and `rules/`, hooks, permissions, **Shortcuts** (every Claude Code keyboard shortcut on a drawn keyboard, one place at a time: press keys to change one, with clashes, chords and the keys Claude Code fixes shown; written to `keybindings.json`, which Claude Code in a terminal reads; on a Mac a switch shows the Claude desktop app's own keys too, Quick Entry and Voice included, written when that Claude is closed), and under **Permissions › Projects** every rule Claude Code saved in your projects when you answered "don't ask again": the ones that hold a password or token are flagged, shown with the secret covered, and can be removed there
- **Extend:** skills (turn on or off, edit, duplicate), agents, commands, plugins, mods (what each one draws, hooks and reaches; keep the ones Claude drafts), MCP servers, and **Team**: tick the skills, agents, commands, hooks and MCP servers your team should have and Claudock writes them as a Claude Code plugin and marketplace into a git repo you choose, after checking that no token, home-folder path or script only you have goes with them. You commit and push; teammates install it with one `claude plugin` command (or get it in a project you connect) and Claude Code keeps it up to date. Their Claudock shows what each update changed.
- **Your data:** every session, kept after Claude Code's 30-day cleanup deletes it, with full-text search, resume from any folder and Markdown export; projects, memory, plans, prompt history
- **Maintain:** disk use per folder with cleanup suggestions, plus snapshots and `.bak` files you can diff and restore

**Storage** shows what Claude Code's folder and Claudock really take on disk (Finder counts the session archive's links twice), moves sessions untouched for an age you pick to the Trash, and can do that by itself once a day.

**Menu bar** (the tray on Windows and Linux): the highest of your limits (5-hour, weekly, or whichever window Claude Code reports), and a clay mark while a Claude Code session waits for you. Click it for the running sessions with their context size, every limit, today's tokens and the alert settings. Alerts are off until you turn them on: a session that waits, a limit at a percentage you pick, a session whose context reaches a size you pick (once you pick one, each row shows a bar toward it), and a saved rule that holds a secret. On macOS, closing the window keeps Claudock running there; quit from its menu. On Windows the tray icon is off until you turn it on in View › Show in Tray.

⌘K (Ctrl+K on Windows and Linux) searches skills, agents, rules, hooks, sessions, memory and settings keys.

## Why not just edit the files

Claude Code keeps its config in dozens of JSON, JSONL and Markdown files, and rewrites `~/.claude.json` while it runs. Claudock edits them safely:

- Before every change it saves a snapshot of the file outside `~/.claude`. It then writes to a temp file and renames it over the original, so a crash can't leave a half-written file. JSON is validated before it is written.
- For `~/.claude.json` it re-reads the file right before writing and changes only the key you edited, so it doesn't overwrite what Claude Code wrote in the meantime.
- Deletes go to the OS Trash.
- It never reads `.credentials.json` or `sessions/*.key`. They show up as locked rows.
- A secret in a saved rule is covered before it reaches the window, never copied and never sent anywhere. Removing a rule from a project's `.claude/settings.json` or `settings.local.json` takes out that one rule and leaves every other byte. The snapshot it keeps first holds the file with every secret covered, so the secret is not copied into Claudock's data either. To say whether git tracks or ignores that file, Claudock runs two read-only git commands (`git ls-files --error-unmatch` and `git check-ignore`) and no other.
- Team mode writes only into the git repo you picked and, when you connect a project, two keys of its `.claude/settings.json`. It changes or removes only files it wrote there itself (removals go to the Trash), never writes a token, and never runs git or Claude Code.

What it doesn't do: it doesn't run, update or sign in to Claude Code, and it doesn't sync settings between machines. It works on the config folder and `~/.claude.json`; the only files it writes elsewhere are Team mode's, in the places you pick, a project's rule file when you remove a rule from it, and the Claude desktop app's `claude_desktop_config.json` when you change its shortcuts, and a login entry when you turn on Open at login. If you only change a setting now and then, Claude Code's own `/config` and `/permissions` commands are enough.

At launch Claudock downloads Anthropic's public settings docs (code.claude.com) and the Claude Code JSON schema to power the JSON editor's suggestions. It asks json.schemastore.org and the schema's GitHub mirror (raw.githubusercontent.com) at the same time and uses whichever answers first. It downloads Anthropic's public pricing page (platform.claude.com) and Claude Code's model configuration page for the model list in Settings and the prices on the share card. It also asks api.github.com for the latest Claudock release, to tell you when there's a newer one and what's in it, and reads that release's update file on github.com for the download's size; the download itself only starts when you click Update. It sends nothing about your config. `CLAUDOCK_OFFLINE=1` turns all of this off.

## Try it without touching your config

Requires Node.js 22.12 or later (Electron 45 and Vite 8 need it) and git.

```sh
git clone https://github.com/behkha/claudock.git
cd claudock
npm install
npm run dev
```

`npm run dev` opens the app on a synthetic config folder that it generates in `./.fixture/claude`. To look at your real `~/.claude` with every write turned off, run `npm run dev:real` instead.

## Install

With Node.js 22.12 or later (you likely have it for Claude Code):

```sh
npx claudock
```

The first time, npm downloads Claudock and Electron (about 125 MB, under 2 minutes on a 10 Mbit/s connection), then opens the app. Nothing is code-signed, but files npm downloads aren't flagged by macOS Gatekeeper or Windows SmartScreen, so there's no warning to click through. When a newer release is out, the header says so: Update installs it in the background and Restart starts it (or run `npx claudock@latest` yourself). On macOS, npx keeps a `Claudock.app` made from that Electron in Claudock's app data folder, so alerts, the Dock and the menu say Claudock and Open at login works.

Or install the app with one line, also with no warning. On macOS and Linux:

```sh
curl -fsSL https://behkha.github.io/claudock/install.sh | sh
```

In PowerShell on Windows:

```powershell
irm https://behkha.github.io/claudock/install.ps1 | iex
```

On macOS the app goes into Applications, on Linux the AppImage goes into `~/.local/bin/claudock`, and on Windows the installer runs. The scripts are [`site/install.sh`](site/install.sh) and [`site/install.ps1`](site/install.ps1), so you can read them first.

Or download an installer from the [latest release](https://github.com/behkha/claudock/releases/latest):

| Platform | File |
|---|---|
| macOS, Apple silicon | `Claudock-<version>-arm64.dmg` |
| macOS, Intel | `Claudock-<version>-x64.dmg` |
| Windows | `Claudock-Setup-<version>.exe` |
| Linux | `.AppImage` (`x86_64`, `arm64`) or `.deb` (`amd64`, `arm64`) |

The installers are not notarized or code-signed, so the first launch needs one extra step:

- **macOS:** open the app once, click Done when macOS says it can't verify it, then click **Open Anyway** in System Settings › Privacy & Security. If macOS says the app is damaged, run `xattr -dr com.apple.quarantine /Applications/Claudock.app`.
- **Windows:** if SmartScreen shows "Windows protected your PC", click **More info**, then **Run anyway**.

To build an installer yourself from the clone above, run `npm run dist:mac` (or `dist:win`, `dist:linux`). The output goes to `./dist`. Pushing a `v*` tag that matches `package.json`'s version builds all three platforms in GitHub Actions, attaches them to a draft release and publishes the npm package (`.github/workflows/release.yml`).

Either way the app reads and writes `~/.claude`, or the folder in `CLAUDE_CONFIG_DIR` if you set it.

### Troubleshooting

- **`claudock: could not find Electron`:** npm's `legacy-peer-deps` setting is on, so npm skipped Electron. Run `npx --legacy-peer-deps=false claudock@latest`.
- **`npm warn EBADENGINE` on Node 20:** harmless. Claudock runs on Electron's own Node; Node 22.12 or later removes the warning.
- **Linux, "this system blocks Chromium's sandbox":** Ubuntu 24.04 blocks Chromium's sandbox for apps outside a package, so `npx claudock` and the AppImage start without it. The `.deb` keeps the sandbox.
- **Linux, the AppImage doesn't start:** install FUSE with `sudo apt install fuse3` (for v0.1.x, `libfuse2t64`).
- **Ubuntu, `curl: command not found`:** run `sudo apt install curl`, then the install line again.

## Status

Beta (v0.4.0), actively maintained. Bug reports are welcome in [Issues](https://github.com/behkha/claudock/issues).

## License

Claudock is open source under the [MIT License](LICENSE.md).

Claudock is unofficial and is not affiliated with or endorsed by Anthropic. It uses Anthropic's clay but not the Claude or Anthropic logos.

## Development

The fixture rule, scripts, code layout and how to add an IPC method are in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md). The build spec is [docs/SPEC.md](docs/SPEC.md).
