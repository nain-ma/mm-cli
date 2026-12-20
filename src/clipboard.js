import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { formatBytes, shQuote } from "./format.js";
import { baseSshArgs } from "./ssh.js";

/**
 * Read current macOS NSPasteboard changeCount via JXA (fast, zero-dep).
 */
function getMacClipboardChangeCount() {
  const res = spawnSync(
    "osascript",
    ["-l", "JavaScript", "-e", 'ObjC.import("AppKit"); $.NSPasteboard.generalPasteboard.changeCount;'],
    { encoding: "utf8", timeout: 2500 }
  );
  if (res.status !== 0) return null;
  const n = Number((res.stdout || "").trim());
  return Number.isFinite(n) ? n : null;
}

/**
 * If macOS clipboard currently holds an image (PNG or TIFF), write it as PNG to `outPath`.
 * Returns true if an image was exported, false otherwise.
 */
export function exportMacClipboardImage(outPath) {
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
  const res = spawnSync("osascript", ["-l", "JavaScript", "-e", jxa], {
    encoding: "utf8",
    timeout: 4000
  });
  return res.status === 0 && (res.stdout || "").trim() === "OK" && fs.existsSync(outPath);
}

/**
 * Downscale oversized Retina screenshots in-place using macOS built-in `sips`
 * to save mobile hotspot bandwidth.
 */
function compressIfNeeded(pngPath, maxWidth) {
  if (!maxWidth || maxWidth <= 0) return;
  const info = spawnSync("sips", ["-g", "pixelWidth", pngPath], { encoding: "utf8", timeout: 3000 });
  if (info.status !== 0) return;
  const m = (info.stdout || "").match(/pixelWidth:\s*(\d+)/);
  const width = m ? Number(m[1]) : 0;
  if (width > maxWidth) {
    spawnSync("sips", ["-Z", String(maxWidth), pngPath], { stdio: "ignore", timeout: 5000 });
  }
}

/**
 * Push a local PNG file to remote host over the multiplexed SSH ControlMaster,
 * set the remote OS clipboard (macOS osascript / Linux wl-copy or xclip),
 * and optionally flash a non-intrusive toast in the active tmux session.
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
    const args = [...baseSshArgs(host, sshCfg), "-o", "BatchMode=yes", host, remoteCmd];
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
    const ok = exportMacClipboardImage(tmpFile);
    if (!ok) {
      return null;
    }
    compressIfNeeded(tmpFile, clipCfg.maxWidth ?? 1920);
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
 * Start a lightweight background clipboard image watcher while attached to SSH.
 * Returns a stop() function that cleanly cancels polling and removes temp files.
 */
export function startClipboardWatcher({ host, session, remoteOs = "Darwin", clipCfg = {}, sshCfg = {} }) {
  if (process.platform !== "darwin" || clipCfg.enabled === false) {
    return () => {};
  }

  let stopped = false;
  let busy = false;
  let lastChangeCount = getMacClipboardChangeCount();
  let lastHash = "";
  const tmpFile = path.join(os.tmpdir(), `mm-clip-watch-${process.pid}.png`);
  const pollMs = Math.max(400, Number(clipCfg.pollMs) || 800);

  const timer = setInterval(async () => {
    if (stopped || busy) return;
    const count = getMacClipboardChangeCount();
    if (count === null || count === lastChangeCount) return;
    lastChangeCount = count;

    busy = true;
    try {
      const hasImg = exportMacClipboardImage(tmpFile);
      if (!hasImg) return;

      compressIfNeeded(tmpFile, clipCfg.maxWidth ?? 1920);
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
