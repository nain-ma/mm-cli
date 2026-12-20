import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { remoteCdExpr, shQuote } from "./format.js";

const SOCKET_DIR = path.join(os.tmpdir(), "mm-ssh");

export function controlPathFor(host) {
  fs.mkdirSync(SOCKET_DIR, { recursive: true, mode: 0o700 });
  const hash = crypto.createHash("sha256").update(host).digest("hex").slice(0, 12);
  return path.join(SOCKET_DIR, `ctrl-${hash}`);
}

export function baseSshArgs(host, sshCfg = {}, { dedicated = false } = {}) {
  const args = [
    "-o", "IPQoS=none",
    "-o", `ServerAliveInterval=${sshCfg.serverAliveInterval ?? 15}`,
    "-o", `ServerAliveCountMax=${sshCfg.serverAliveCountMax ?? 3}`,
    "-o", "ConnectTimeout=10"
  ];
  if (dedicated) {
    args.push("-o", "ControlMaster=no", "-o", "ControlPath=none");
  } else {
    args.push(
      "-o", "ControlMaster=auto",
      "-o", `ControlPath=${controlPathFor(host)}`,
      "-o", "ControlPersist=10m"
    );
  }
  if (sshCfg.compress === true) {
    args.unshift("-C");
  }
  return args;
}

/**
 * Run a non-interactive command on remote host and return stdout.
 */
export function sshExec(host, remoteCmd, sshCfg = {}, timeoutMs = 15000) {
  const args = [...baseSshArgs(host, sshCfg), "-o", "BatchMode=yes", host, remoteCmd];
  const res = spawnSync("ssh", args, {
    encoding: "utf8",
    timeout: timeoutMs
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    const msg = (res.stderr || res.stdout || "").trim() || `SSH exited with ${res.status}`;
    throw new Error(msg);
  }
  return res.stdout || "";
}

/**
 * Probe remote host in a single SSH round-trip:
 * - remote OS
 * - active tmux sessions
 * - installed CLI tools
 * - candidate workspace directories
 */
export function probeHost(host, tools, sshCfg = {}) {
  const toolCmds = tools
    .map((t) => t.command.split(/\s+/)[0])
    .filter(Boolean);

  const script = `
zsh -lc '
echo "===OS==="
uname -s
echo "===HOME==="
printf "%s\\n" "$HOME"
echo "===TMUX_BIN==="
command -v tmux || echo MISSING
echo "===SESSIONS==="
tmux list-sessions -F "#{session_name}|#{session_windows}|#{session_attached}|#{pane_current_path}" 2>/dev/null || true
echo "===TOOLS==="
for t in ${toolCmds.map(shQuote).join(" ")}; do
  if command -v "$t" >/dev/null 2>&1; then
    echo "$t=1"
  else
    echo "$t=0"
  fi
done
echo "===DIRS==="
for base in "$HOME/Projects" "$HOME/projects" "$HOME/repos" "$HOME/code" "$HOME/work" "$HOME/workspace"; do
  if [ -d "$base" ]; then
    echo "$base"
    find "$base" -maxdepth 4 -name ".git" -type d 2>/dev/null | sed "s|/\\.git\$||" | sort | head -n 60
    find "$base" -mindepth 1 -maxdepth 1 -type d -not -name ".*" 2>/dev/null | sort | head -n 40
  fi
done
'
`;

  const out = sshExec(host, script, sshCfg, 15000);
  const sections = {};
  let current = "";
  for (const line of out.split(/\r?\n/)) {
    const m = line.match(/^===([A-Z_]+)===$/);
    if (m) {
      current = m[1];
      sections[current] = [];
      continue;
    }
    if (current && line.trim() !== "") {
      sections[current].push(line);
    }
  }

  const remoteHome = (sections.HOME && sections.HOME[0]) || "";
  const toTilde = (p) => (remoteHome && p.startsWith(remoteHome) ? "~" + p.slice(remoteHome.length) : p);

  const sessions = (sections.SESSIONS || []).map((line) => {
    const [name, windows, attached, panePath] = line.split("|");
    return {
      name,
      windows: Number(windows || 1),
      attached: attached === "1",
      path: toTilde(panePath || "~")
    };
  });

  const installedTools = {};
  for (const line of sections.TOOLS || []) {
    const [k, v] = line.split("=");
    if (k) installedTools[k] = v === "1";
  }

  const dirs = [];
  const seen = new Set();
  for (const d of sections.DIRS || []) {
    const td = toTilde(d);
    if (!seen.has(td)) {
      seen.add(td);
      dirs.push(td);
    }
  }

  return {
    os: (sections.OS && sections.OS[0]) || "Darwin",
    remoteHome,
    hasTmux: (sections.TMUX_BIN && sections.TMUX_BIN[0]) !== "MISSING",
    sessions,
    installedTools,
    dirs
  };
}

/**
 * Build the remote `zsh -lc ...` command string for attaching or creating a tmux session.
 */
export function buildAttachCommand({ session, dir, toolCmd }) {
  const s = shQuote(session);
  const startDir =
    !dir || dir === "~"
      ? '"$HOME"'
      : dir.startsWith("~/")
        ? `"$HOME/"${shQuote(dir.slice(2))}`
        : shQuote(dir);

  const cmdArg = toolCmd
    ? ` ${shQuote(`zsh -lc ${shQuote(`${toolCmd}; exec zsh -l`)}`)}`
    : "";

  const outerScript = [
    `tmux has-session -t ${s} 2>/dev/null || tmux new-session -d -s ${s} -c ${startDir}${cmdArg}`,
    `exec tmux attach -t ${s}`
  ].join("; ");

  return `zsh -lc ${shQuote(outerScript)}`;
}

/**
 * Attach to an existing tmux session or create a new one running `toolCmd` in `dir`.
 * Returns a Promise that resolves with the SSH exit code.
 */
export function attachSession({ host, session, dir, toolCmd, sshCfg = {} }) {
  const innerCmd = buildAttachCommand({ session, dir, toolCmd });
  const args = [...baseSshArgs(host, sshCfg), "-t", host, innerCmd];
  return new Promise((resolve, reject) => {
    const child = spawn("ssh", args, { stdio: "inherit" });
    child.on("error", reject);
    child.on("exit", (code) => resolve(code ?? 0));
  });
}

export function killSession(host, session, sshCfg = {}) {
  return sshExec(host, `zsh -lc 'tmux kill-session -t ${shQuote(session)}'`, sshCfg);
}
