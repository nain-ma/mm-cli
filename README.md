# mm-cli

[简体中文](./README.zh-CN.md)

**Low-bandwidth interactive SSH + `tmux` launcher for remote AI coding agents (`agy`, `omp`, `codex`, `claude`) with automatic macOS clipboard image sync.**

Built for developers working on a laptop over a **mobile hotspot / metered network** while keeping heavy AI agent workloads on a home Mac mini or remote server connected to broadband.

## Why `mm`?

- **Near-zero hotspot data usage**: All LLM API calls, web fetches, `git clone`, `npm`/`brew` installs, and builds run on the remote host's broadband. Your laptop only sends compressed terminal text (`ssh -C`, typically `< 1–2 MB/hour`).
- **Guided interactive dropdown menu**: Run `mm` to pick an existing live `tmux` session or launch a new one by choosing **Host → Agent (`agy` / `omp` / `codex` / `claude` / `shell`) → Remote Working Directory**.
- **Survives disconnects & lid close**: Every session lives inside `tmux` on the remote host. Detach (`Ctrl+B` then `D`) or lose signal — your agent keeps working.
- **Automatic local → remote clipboard image sync**: Copy a screenshot on your Mac (`Cmd+Ctrl+Shift+4` or `Cmd+C`) while attached, and `mm` automatically downscales Retina PNGs (saving hotspot data), streams them over the multiplexed SSH connection, sets the **remote clipboard**, writes `/tmp/mm-clip/latest.png`, and flashes a subtle `tmux` status toast so you can immediately paste (`Cmd/Ctrl+V` or `@/tmp/mm-clip/latest.png`).
- **Zero runtime dependencies**: Pure Node.js ESM (`>= 18`), no `node_modules` required.

## Requirements

- **Local machine**: macOS (for automatic clipboard image sync; Linux/WSL also works for SSH + tmux), Node.js `>= 18`, OpenSSH (`~/.ssh/config` host configured with key auth).
- **Remote host**: macOS or Linux with `tmux` installed (`brew install tmux` or `apt install tmux`) and your preferred CLI agents (`agy`, `omp`, `codex`, `claude`).

## Installation

### Option 1: Install from GitHub (recommended)

```bash
git clone https://github.com/nain-ma/mm-cli.git
cd mm-cli
npm link
```

Or link directly to `~/.local/bin/mm`:

```bash
chmod +x ./bin/mm.js
ln -sf "$(pwd)/bin/mm.js" ~/.local/bin/mm
```

### Option 2: Run directly with Node

```bash
node ./bin/mm.js
```

## Quick Start

1. **Set your default remote SSH host** (auto-discovered from `~/.ssh/config`):
   ```bash
   mm host macmini2
   ```
2. **Launch the guided interactive menu**:
   ```bash
   mm
   ```
   - Resume any running `tmux` session with one keypress, or choose **`+ New session`** to pick your agent (`agy` / `omp` / `codex` / `claude` / `shell`) and remote project directory.
   - Type any characters inside any dropdown to fuzzy-filter on the fly.

3. **Fast-path commands**:
   ```bash
   mm agy                      # Launch/resume agy in your last used remote directory
   mm omp ~/Projects/my-app    # Launch/resume omp in ~/Projects/my-app
   mm codex -s fix-auth        # Launch/resume a named codex session
   mm ls                       # List all live tmux sessions on remote host
   mm clip                     # One-shot push current local clipboard image to remote
   mm kill                     # Interactively kill a remote tmux session
   mm config                   # Inspect ~/.config/mm/config.json
   ```

## How Clipboard Image Sync Works

While you are attached to a remote session via `mm`:

1. A lightweight local watcher polls macOS `NSPasteboard.changeCount` (zero network traffic while idle).
2. When you copy an image or take a screenshot, `mm` exports it as PNG, hashes it to avoid duplicates, and downscales oversized Retina images (`maxWidth: 1920` via macOS built-in `sips`) to save hotspot data.
3. It streams the image over your existing **SSH ControlMaster** connection (instant, no extra handshake) to `/tmp/mm-clip/<hash>.png` and symlinks `/tmp/mm-clip/latest.png`.
4. On remote macOS, it updates the remote system clipboard via `osascript` (and `wl-copy`/`xclip` on Linux) and shows a `tmux` status-bar toast:
   ```text
   📋 Image synced (142.3KB) -> Cmd/Ctrl+V or @/tmp/mm-clip/latest.png
   ```
5. When you detach or exit, the watcher stops cleanly. Pass `--no-clip` to disable sync for a single session.

## Configuration

Config is stored at `~/.config/mm/config.json` (auto-created on first use):

```json
{
  "defaultHost": "macmini2",
  "recentDirs": {
    "macmini2": ["~/Projects/my-app", "~"]
  },
  "tools": [
    { "id": "agy", "label": "agy", "command": "agy", "desc": "Google Antigravity CLI" },
    { "id": "omp", "label": "omp", "command": "omp", "desc": "Oh My Pi coding agent" },
    { "id": "codex", "label": "codex", "command": "codex", "desc": "OpenAI Codex CLI" },
    { "id": "claude", "label": "claude", "command": "claude", "desc": "Claude Code CLI" },
    { "id": "shell", "label": "shell", "command": "", "desc": "Plain login shell (zsh/bash)" }
  ],
  "clipboard": {
    "enabled": true,
    "pollMs": 800,
    "maxWidth": 1920,
    "remoteDir": "/tmp/mm-clip"
  },
  "ssh": {
    "compress": true,
    "serverAliveInterval": 15,
    "serverAliveCountMax": 3
  }
}
```

You can add any custom CLI agent or command to the `tools` array.

## License

MIT
