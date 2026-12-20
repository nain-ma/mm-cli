import path from "node:path";

/**
 * Safely quote a string for POSIX sh / zsh single-quoted argument.
 */
export function shQuote(str) {
  return "'" + String(str).replace(/'/g, "'\\''") + "'";
}

/**
 * Sanitize a string into a safe tmux session name (alphanumeric, -, _).
 */
export function sanitizeSessionName(name) {
  const cleaned = String(name || "")
    .trim()
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40);
  return cleaned || "work";
}

/**
 * Build a readable default tmux session name from tool + remote working dir.
 */
export function buildDefaultSessionName(tool, dir) {
  const cleanTool = sanitizeSessionName(tool || "shell");
  if (!dir || dir === "~" || dir === "$HOME") {
    return cleanTool;
  }
  const base = path.posix.basename(dir.replace(/\/+$/, ""));
  if (!base || base === "~") return cleanTool;
  return sanitizeSessionName(`${cleanTool}-${base}`);
}

/**
 * Format byte size for human-readable status messages.
 */
export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "0B";
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)}MB`;
}

/**
 * Expand leading ~ to $HOME expression safe for remote shell execution.
 */
export function remoteCdExpr(dir) {
  if (!dir || dir === "~") return 'cd "$HOME"';
  if (dir.startsWith("~/")) {
    return `cd "$HOME/"${shQuote(dir.slice(2))}`;
  }
  return `cd ${shQuote(dir)}`;
}
