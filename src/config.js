import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const CONFIG_DIR = path.join(os.homedir(), ".config", "mm");
export const CONFIG_PATH = path.join(CONFIG_DIR, "config.json");

export const DEFAULT_TOOLS = [
  { id: "agy", label: "agy", command: "agy", desc: "Google Antigravity CLI" },
  { id: "omp", label: "omp", command: "omp", desc: "Oh My Pi coding agent" },
  { id: "codex", label: "codex", command: "codex", desc: "OpenAI Codex CLI" },
  { id: "claude", label: "claude", command: "claude", desc: "Claude Code CLI" },
  { id: "shell", label: "shell", command: "", desc: "Plain login shell (zsh/bash)" }
];

export const DEFAULT_CONFIG = {
  defaultHost: "",
  recentDirs: {},
  tools: DEFAULT_TOOLS,
  clipboard: {
    enabled: false,
    pollMs: 1500,
    maxWidth: 1920,
    remoteDir: "/tmp/mm-clip"
  },
  ssh: {
    compress: false,
    serverAliveInterval: 15,
    serverAliveCountMax: 3
  }
};

export function loadConfig() {
  try {
    if (!fs.existsSync(CONFIG_PATH)) {
      return structuredClone(DEFAULT_CONFIG);
    }
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    return {
      ...structuredClone(DEFAULT_CONFIG),
      ...raw,
      clipboard: { ...DEFAULT_CONFIG.clipboard, ...(raw.clipboard || {}) },
      ssh: { ...DEFAULT_CONFIG.ssh, ...(raw.ssh || {}) },
      tools: Array.isArray(raw.tools) && raw.tools.length > 0 ? raw.tools : structuredClone(DEFAULT_TOOLS),
      recentDirs: raw.recentDirs && typeof raw.recentDirs === "object" ? raw.recentDirs : {}
    };
  } catch {
    return structuredClone(DEFAULT_CONFIG);
  }
}

export function saveConfig(config) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2) + "\n", "utf8");
}

export function recordRecentDir(config, host, dir) {
  if (!host || !dir) return;
  const list = Array.isArray(config.recentDirs[host]) ? config.recentDirs[host] : [];
  const next = [dir, ...list.filter((d) => d !== dir)].slice(0, 10);
  config.recentDirs[host] = next;
  config.defaultHost = host;
  saveConfig(config);
}

/**
 * Discover non-wildcard Host aliases from ~/.ssh/config.
 */
export function discoverSshHosts() {
  const sshConfig = path.join(os.homedir(), ".ssh", "config");
  if (!fs.existsSync(sshConfig)) return [];
  try {
    const content = fs.readFileSync(sshConfig, "utf8");
    const hosts = new Set();
    for (const line of content.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const match = trimmed.match(/^Host\s+(.+)$/i);
      if (!match) continue;
      for (const token of match[1].split(/\s+/)) {
        if (!token || token.includes("*") || token.includes("?") || token.startsWith("!")) {
          continue;
        }
        hosts.add(token);
      }
    }
    return [...hosts];
  } catch {
    return [];
  }
}
