#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startClipboardWatcher, syncClipboardOnce } from "../src/clipboard.js";
import { CONFIG_PATH, discoverSshHosts, loadConfig, recordRecentDir, saveConfig } from "../src/config.js";
import { buildDefaultSessionName, sanitizeSessionName } from "../src/format.js";
import { attachSession, killSession, probeHost } from "../src/ssh.js";
import { c, printHeader, promptText, select } from "../src/ui.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "package.json"), "utf8"));

function printHelp() {
  console.log(`
${c.bold}${c.cyan}mm${c.reset} v${pkg.version} — Low-bandwidth SSH + tmux launcher for remote AI coding agents

${c.bold}USAGE${c.reset}
  mm                         Interactive guided menu (resume or create session)
  mm <tool> [dir]            Quick-launch a tool (agy | omp | codex | claude | shell)
  mm ls                      List running tmux sessions on remote host
  mm clip                    Push current local clipboard image to remote host
  mm kill [session]          Kill a remote tmux session
  mm host [ssh-host]         Switch or set default SSH host
  mm config                  Show config file path and current settings

${c.bold}OPTIONS${c.reset}
  -H, --host <host>          Override SSH host for this run
  -s, --session <name>       Custom tmux session name
  -d, --dir <path>           Remote working directory (e.g. ~/Projects/app)
  --no-clip                  Disable automatic clipboard image sync
  -h, --help                 Show this help
  -v, --version              Show version

${c.bold}EXAMPLES${c.reset}
  mm                         Guided dropdown menu
  mm agy                     Start/resume 'agy' session on default host
  mm omp ~/Projects/api      Start/resume 'omp' in ~/Projects/api
  mm codex -s fix-auth       Start/resume named 'fix-auth' codex session
  mm clip                    Push current macOS clipboard image now
`);
}

function parseArgs(argv) {
  const opts = {
    host: "",
    session: "",
    dir: "",
    noClip: false,
    help: false,
    version: false,
    positional: []
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "-v" || a === "--version") opts.version = true;
    else if (a === "--no-clip") opts.noClip = true;
    else if (a === "-H" || a === "--host") opts.host = argv[++i] || "";
    else if (a === "-s" || a === "--session") opts.session = argv[++i] || "";
    else if (a === "-d" || a === "--dir") opts.dir = argv[++i] || "";
    else opts.positional.push(a);
  }
  return opts;
}

async function chooseHost(config) {
  const discovered = discoverSshHosts();
  const items = [];
  const seen = new Set();

  if (config.defaultHost) {
    seen.add(config.defaultHost);
    items.push({
      label: config.defaultHost,
      value: config.defaultHost,
      badge: `${c.green}default${c.reset}`
    });
  }
  for (const h of discovered) {
    if (!seen.has(h)) {
      seen.add(h);
      items.push({ label: h, value: h, desc: "from ~/.ssh/config" });
    }
  }
  items.push({ label: "+ Enter SSH host manually", value: "__CUSTOM__", desc: "user@host or alias" });

  const picked = await select({ title: "Select remote SSH host", items });
  if (picked === "__CUSTOM__") {
    const manual = await promptText({ title: "SSH host (alias or user@ip)", defaultValue: config.defaultHost });
    if (!manual) throw new Error("No SSH host provided.");
    return manual;
  }
  return picked;
}

async function resolveHost(config, explicitHost) {
  if (explicitHost) return explicitHost;
  if (config.defaultHost) return config.defaultHost;
  const picked = await chooseHost(config);
  config.defaultHost = picked;
  saveConfig(config);
  return picked;
}

async function chooseDirectory(config, host, remoteDirs) {
  const recent = Array.isArray(config.recentDirs[host]) ? config.recentDirs[host] : [];
  const localBase = path.basename(process.cwd());
  const items = [];
  const seen = new Set();

  // Prioritize remote dir matching current local folder name
  const matching = remoteDirs.find((d) => path.posix.basename(d) === localBase);
  if (matching) {
    seen.add(matching);
    items.push({
      label: matching,
      value: matching,
      badge: `${c.magenta}matches local${c.reset}`
    });
  }

  for (const d of recent) {
    if (!seen.has(d)) {
      seen.add(d);
      items.push({ label: d, value: d, badge: `${c.dim}recent${c.reset}` });
    }
  }

  for (const d of remoteDirs) {
    if (!seen.has(d)) {
      seen.add(d);
      items.push({ label: d, value: d });
    }
  }

  if (!seen.has("~")) {
    items.push({ label: "~", value: "~", desc: "Remote home directory" });
  }
  items.push({ label: "+ Enter custom path", value: "__CUSTOM__", desc: "Type any remote path" });

  const picked = await select({ title: "Select working directory on remote", items });
  if (picked === "__CUSTOM__") {
    const manual = await promptText({ title: "Remote directory path", defaultValue: "~" });
    return manual || "~";
  }
  return picked;
}

async function runWithClipboard({ host, session, dir, toolCmd, remoteOs, config, noClip }) {
  const clipEnabled = !noClip && config.clipboard.enabled !== false && process.platform === "darwin";
  const stopWatcher = clipEnabled
    ? startClipboardWatcher({
        host,
        session,
        remoteOs,
        clipCfg: config.clipboard,
        sshCfg: config.ssh
      })
    : () => {};

  const clipNote = clipEnabled
    ? `${c.green}clipboard image sync ON${c.reset} ${c.dim}(copy image locally → auto push to remote clipboard & ${config.clipboard.remoteDir}/latest.png)${c.reset}`
    : `${c.dim}clipboard sync OFF${c.reset}`;

  console.log(`${c.dim}→ Connecting to${c.reset} ${c.cyan}${host}${c.reset} ${c.dim}session${c.reset} ${c.bold}${session}${c.reset} ${c.dim}(${dir || "~"})${c.reset}`);
  console.log(`${c.dim}→${c.reset} ${clipNote}`);
  console.log(`${c.dim}→ Detach anytime with Ctrl+B then D (task keeps running on ${host})${c.reset}\n`);

  try {
    const code = await attachSession({
      host,
      session,
      dir,
      toolCmd,
      sshCfg: config.ssh
    });
    if (code !== 0) {
      process.exitCode = code;
    }
  } finally {
    stopWatcher();
  }
}

async function runInteractive(config, opts) {
  printHeader();
  let host = await resolveHost(config, opts.host);

  while (true) {
    process.stdout.write(`${c.dim}Probing ${host}...${c.reset}\r`);
    const info = probeHost(host, config.tools, config.ssh);
    process.stdout.write("\x1b[2K");

    if (!info.hasTmux) {
      console.error(`${c.red}Error:${c.reset} tmux is not installed on ${host}. Install it first (e.g. brew install tmux).`);
      process.exit(1);
    }

    const menuItems = [];
    for (const s of info.sessions) {
      menuItems.push({
        label: `● ${s.name}`,
        value: { type: "attach", session: s },
        badge: s.attached ? `${c.green}attached${c.reset}` : `${c.yellow}detached${c.reset}`,
        desc: `${s.windows} win · ${s.path}`
      });
    }

    menuItems.push({
      label: "+ New session",
      value: { type: "new" },
      desc: "Pick agent (agy / omp / codex / claude / shell) & directory"
    });
    menuItems.push({
      label: "📋 Push clipboard image now",
      value: { type: "clip" },
      desc: `Send current local clipboard image to ${host}`
    });
    if (info.sessions.length > 0) {
      menuItems.push({
        label: "✕ Kill a session",
        value: { type: "kill" },
        desc: "Terminate a background tmux session"
      });
    }
    menuItems.push({
      label: `⇄ Switch host`,
      value: { type: "host" },
      desc: `current: ${host} (${info.os})`
    });

    const action = await select({
      title: `Host: ${host} — choose session or action`,
      items: menuItems
    });

    if (action.type === "host") {
      host = await chooseHost(config);
      config.defaultHost = host;
      saveConfig(config);
      continue;
    }

    if (action.type === "clip") {
      const pushed = await syncClipboardOnce({
        host,
        clipCfg: config.clipboard,
        remoteOs: info.os,
        sshCfg: config.ssh
      });
      if (!pushed) {
        console.log(`${c.yellow}!${c.reset} No image found in local clipboard.\n`);
      } else {
        console.log(`${c.green}✔${c.reset} Synced ${pushed.sizeLabel} → ${host}:${pushed.remoteLatest} (clipboard updated)\n`);
      }
      continue;
    }

    if (action.type === "kill") {
      const target = await select({
        title: "Select session to kill",
        items: info.sessions.map((s) => ({
          label: s.name,
          value: s.name,
          desc: `${s.windows} win · ${s.path}`
        }))
      });
      killSession(host, target, config.ssh);
      console.log(`${c.green}✔${c.reset} Killed session ${target}\n`);
      continue;
    }

    if (action.type === "attach") {
      await runWithClipboard({
        host,
        session: action.session.name,
        dir: action.session.path,
        toolCmd: "",
        remoteOs: info.os,
        config,
        noClip: opts.noClip
      });
      return;
    }

    if (action.type === "new") {
      const toolItems = config.tools.map((t) => {
        const bin = t.command.split(/\s+/)[0];
        const ok = !bin || info.installedTools[bin] !== false;
        return {
          label: t.label,
          value: t,
          badge: ok ? `${c.green}ready${c.reset}` : `${c.red}not found${c.reset}`,
          desc: t.desc || t.command
        };
      });

      const tool = await select({ title: "Select AI agent / tool", items: toolItems });
      const dir = opts.dir || (await chooseDirectory(config, host, info.dirs));
      const defaultName = opts.session || buildDefaultSessionName(tool.id, dir);
      const rawSession = await promptText({ title: "Session name", defaultValue: defaultName });
      const session = sanitizeSessionName(rawSession);

      recordRecentDir(config, host, dir);
      await runWithClipboard({
        host,
        session,
        dir,
        toolCmd: tool.command,
        remoteOs: info.os,
        config,
        noClip: opts.noClip
      });
      return;
    }
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  if (opts.version) {
    console.log(pkg.version);
    return;
  }

  const config = loadConfig();
  const cmd = opts.positional[0];

  if (!cmd) {
    await runInteractive(config, opts);
    return;
  }

  if (cmd === "config") {
    console.log(`Config path: ${CONFIG_PATH}\n`);
    console.log(JSON.stringify(config, null, 2));
    return;
  }

  if (cmd === "host") {
    const nextHost = opts.positional[1] || (await chooseHost(config));
    config.defaultHost = nextHost;
    saveConfig(config);
    console.log(`${c.green}✔${c.reset} Default host set to ${c.cyan}${nextHost}${c.reset}`);
    return;
  }

  const host = await resolveHost(config, opts.host);

  if (cmd === "ls" || cmd === "list") {
    const info = probeHost(host, config.tools, config.ssh);
    if (info.sessions.length === 0) {
      console.log(`No active tmux sessions on ${host}.`);
      return;
    }
    console.log(`${c.bold}Active tmux sessions on ${c.cyan}${host}${c.reset}:`);
    for (const s of info.sessions) {
      const state = s.attached ? `${c.green}attached${c.reset}` : `${c.yellow}detached${c.reset}`;
      console.log(`  ● ${c.bold}${s.name}${c.reset}  [${state}]  ${s.windows} win  ${c.dim}${s.path}${c.reset}`);
    }
    return;
  }

  if (cmd === "clip") {
    const info = probeHost(host, config.tools, config.ssh);
    const pushed = await syncClipboardOnce({
      host,
      clipCfg: config.clipboard,
      remoteOs: info.os,
      session: opts.session,
      sshCfg: config.ssh
    });
    if (!pushed) {
      console.log(`${c.yellow}!${c.reset} No image in local clipboard.`);
      process.exitCode = 1;
      return;
    }
    console.log(`${c.green}✔${c.reset} Synced ${pushed.sizeLabel} → ${host}:${pushed.remoteLatest} (remote clipboard updated)`);
    return;
  }

  if (cmd === "kill") {
    const info = probeHost(host, config.tools, config.ssh);
    let target = opts.positional[1];
    if (!target) {
      if (info.sessions.length === 0) {
        console.log(`No active tmux sessions on ${host}.`);
        return;
      }
      target = await select({
        title: `Select session to kill on ${host}`,
        items: info.sessions.map((s) => ({
          label: s.name,
          value: s.name,
          desc: `${s.windows} win · ${s.path}`
        }))
      });
    }
    killSession(host, target, config.ssh);
    console.log(`${c.green}✔${c.reset} Killed session ${target} on ${host}`);
    return;
  }

  // Quick-launch a configured tool: `mm agy [dir]` / `mm omp [dir]` / `mm codex [dir]`
  const matchedTool = config.tools.find((t) => t.id === cmd || t.label === cmd);
  if (matchedTool) {
    const info = probeHost(host, config.tools, config.ssh);
    const dir = opts.dir || opts.positional[1] || (config.recentDirs[host] && config.recentDirs[host][0]) || "~";
    const session = sanitizeSessionName(opts.session || buildDefaultSessionName(matchedTool.id, dir));
    recordRecentDir(config, host, dir);
    await runWithClipboard({
      host,
      session,
      dir,
      toolCmd: matchedTool.command,
      remoteOs: info.os,
      config,
      noClip: opts.noClip
    });
    return;
  }

  // Fallback: treat positional arg as existing tmux session name to attach directly
  const info = probeHost(host, config.tools, config.ssh);
  await runWithClipboard({
    host,
    session: sanitizeSessionName(cmd),
    dir: opts.dir || "~",
    toolCmd: "",
    remoteOs: info.os,
    config,
    noClip: opts.noClip
  });
}

main().catch((err) => {
  if (err && err.message === "CANCELLED") {
    process.exit(0);
  }
  console.error(`${c.red}Error:${c.reset} ${err?.message || err}`);
  process.exit(1);
});
