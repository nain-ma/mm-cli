import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { formatBytes, shQuote } from "./format.js";
import { baseSshArgs } from "./ssh.js";

const execFileAsync = promisify(execFile);

/**
 * Read current macOS NSPasteboard changeCount asynchronously via JXA (non-blocking).
 */
async function getMacClipboardChangeCountAsync() {
  try {
    const { stdout } = await execFileAsync(
      "osascript",
      ["-l", "JavaScript", "-e", 'ObjC.import("AppKit"); $.NSPasteboard.generalPasteboard.changeCount;'],
      { encoding: "utf8", timeout: 2500 }
    );
    const n = Number((stdout || "").trim());
    return Number.isFinite(n) ? n : null;
  } catch {
    return null;
  }
}

/**
 * Export macOS clipboard image asynchronously (PNG or TIFF -> PNG) to `outPath`.
 */
async function exportMacClipboardImageAsync(outPath) {
  const jxa = `
ObjC.import("AppKit");
const pb = $.NSPasteboard.generalPasteboard;
let data = pb.dataForType("public.png");
if (!data || data.isNil()) {
  const tiff = pb.dataForType("public.tiff");
  if (tiff && !tiff.isNil()) {
    const rep = $.NSBitmapImageRep.imageRepWithData(tiff);
    if (rep && !rep.isNil()) {
      data = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $());
    }
  }
}
if (!data || data.isNil()) {
  "NONE";
} else {
  data.writeToFileAtomically(${JSON.stringify(outPath)}, true);
  "OK";
}
`;
  try {
    const { stdout } = await execFileAsync("osascript", ["-l", "JavaScript", "-e", jxa], {
      encoding: "utf8",
      timeout: 4000
    });
    return (stdout || "").trim() === "OK" && fs.existsSync(outPath);
  } catch {
    return false;
  }
}

/**
 * Downscale oversized Retina screenshots asynchronously using macOS built-in `sips`.
 */
async function compressIfNeededAsync(pngPath, maxWidth) {
  if (!maxWidth || maxWidth <= 0) return;
  try {
    const { stdout } = await execFileAsync("sips", ["-g", "pixelWidth", pngPath], {
      encoding: "utf8",
      timeout: 3000
    });
    const m = (stdout || "").match(/pixelWidth:\s*(\d+)/);
    const width = m ? Number(m[1]) : 0;
    if (width > maxWidth) {
      await execFileAsync("sips", ["-Z", String(maxWidth), pngPath], { timeout: 5000 });
    }
  } catch {
    // Non-fatal; upload original PNG.
  }
}

/**
 * Push a local PNG file to remote host over a dedicated SSH connection
 * (so image upload never head-of-line blocks interactive TUI keystrokes).
 */
export function pushImageToRemote({ host, localPngPath, remoteDir = "/tmp/mm-clip", session = "", remoteOs = "Darwin", sshCfg = {} }) {
  const buf = fs.readFileSync(localPngPath);
  const hash = crypto.createHash("sha256").update(buf).digest("hex").slice(0, 12);
  const remoteFile = `${remoteDir}/${hash}.png`;
  const remoteLatest = `${remoteDir}/latest.png`;
  const sizeLabel = formatBytes(buf.length);

  const setClipCmd =
    remoteOs === "Darwin"
      ? `osascript -e 'set the clipboard to (read (POSIX file ${shQuote(remoteFile)}) as «class PNGf»)' >/dev/null 2>&1 || true`
      : `(command -v wl-copy >/dev/null 2>&1 && wl-copy < ${shQuote(remoteFile)}) || (command -v xclip >/dev/null 2>&1 && xclip -selection clipboard -t image/png -i ${shQuote(remoteFile)}) || true`;

  const toastCmd = session
    ? `tmux display-message -t ${shQuote(session)} -d 3000 ${shQuote(`📋 Image synced (${sizeLabel}) -> Cmd/Ctrl+V or @${remoteLatest}`)} 2>/dev/null || true`
    : "";

  const remoteCmd = `mkdir -p ${shQuote(remoteDir)} && cat > ${shQuote(remoteFile)} && ln -sf ${shQuote(remoteFile)} ${shQuote(remoteLatest)} && ${setClipCmd}; ${toastCmd}`;

  return new Promise((resolve, reject) => {
    const args = [...baseSshArgs(host, sshCfg, { dedicated: true }), "-o", "BatchMode=yes", host, remoteCmd];
    const child = spawn("ssh", args, { stdio: ["pipe", "ignore", "pipe"] });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (code === 0) {
        resolve({ hash, remoteFile, remoteLatest, bytes: buf.length, sizeLabel });
      } else {
        reject(new Error(stderr.trim() || `Clipboard push failed (exit ${code})`));
      }
    });
    child.stdin.end(buf);
  });
}

/**
 * One-shot sync of current local clipboard image to remote host.
 */
export async function syncClipboardOnce({ host, clipCfg = {}, remoteOs = "Darwin", session = "", sshCfg = {} }) {
  if (process.platform !== "darwin") {
    throw new Error("Local clipboard image sync currently supports macOS clients.");
  }
  const tmpFile = path.join(os.tmpdir(), `mm-clip-once-${process.pid}.png`);
  try {
    const ok = await exportMacClipboardImageAsync(tmpFile);
    if (!ok) {
      return null;
    }
    await compressIfNeededAsync(tmpFile, clipCfg.maxWidth ?? 1920);
    return await pushImageToRemote({
      host,
      localPngPath: tmpFile,
      remoteDir: clipCfg.remoteDir || "/tmp/mm-clip",
      remoteOs,
      session,
      sshCfg
    });
  } finally {
    try {
      fs.unlinkSync(tmpFile);
    } catch {}
  }
}

/**
 * Start a lightweight, fully async background clipboard image watcher while attached to SSH.
 * Returns a stop() function that cleanly cancels polling and removes temp files.
 */
export function startClipboardWatcher({ host, session, remoteOs = "Darwin", clipCfg = {}, sshCfg = {} }) {
  if (process.platform !== "darwin" || clipCfg.enabled === false) {
    return () => {};
  }

  let stopped = false;
  let busy = false;
  let lastChangeCount = null;
  let lastHash = "";
  const tmpFile = path.join(os.tmpdir(), `mm-clip-watch-${process.pid}.png`);
  const pollMs = Math.max(800, Number(clipCfg.pollMs) || 1500);

  // Capture initial changeCount asynchronously so we don't upload stale clipboard images on attach.
  getMacClipboardChangeCountAsync().then((c) => {
    lastChangeCount = c;
  });

  const timer = setInterval(async () => {
    if (stopped || busy) return;
    busy = true;
    try {
      const count = await getMacClipboardChangeCountAsync();
      if (count === null || lastChangeCount === null || count === lastChangeCount) {
        if (lastChangeCount === null && count !== null) lastChangeCount = count;
        return;
      }
      lastChangeCount = count;

      const hasImg = await exportMacClipboardImageAsync(tmpFile);
      if (!hasImg) return;

      await compressIfNeededAsync(tmpFile, clipCfg.maxWidth ?? 1920);
      const hash = crypto.createHash("sha256").update(fs.readFileSync(tmpFile)).digest("hex").slice(0, 12);
      if (hash === lastHash) return;
      lastHash = hash;

      await pushImageToRemote({
        host,
        localPngPath: tmpFile,
        remoteDir: clipCfg.remoteDir || "/tmp/mm-clip",
        remoteOs,
        session,
        sshCfg
      });
    } catch {
      // Never disturb the active TUI session on transient clipboard errors.
    } finally {
      busy = false;
      try {
        fs.unlinkSync(tmpFile);
      } catch {}
    }
  }, pollMs);

  timer.unref?.();

  return () => {
    stopped = true;
    clearInterval(timer);
    try {
      fs.unlinkSync(tmpFile);
    } catch {}
  };
}
