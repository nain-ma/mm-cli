import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { buildDefaultSessionName, formatBytes, remoteCdExpr, sanitizeSessionName, shQuote } from "../src/format.js";
import { buildAttachCommand } from "../src/ssh.js";

test("shQuote escapes single quotes safely", () => {
  assert.equal(shQuote("hello"), "'hello'");
  assert.equal(shQuote("a'b"), "'a'\\''b'");
});

test("sanitizeSessionName normalizes unsafe characters", () => {
  assert.equal(sanitizeSessionName("agy / my app!"), "agy-my-app");
  assert.equal(sanitizeSessionName("   "), "work");
});

test("buildDefaultSessionName combines tool and folder basename", () => {
  assert.equal(buildDefaultSessionName("agy", "~"), "agy");
  assert.equal(buildDefaultSessionName("omp", "~/Projects/my-app/"), "omp-my-app");
  assert.equal(buildDefaultSessionName("codex", "/Users/mac/repos/api"), "codex-api");
});

test("remoteCdExpr handles home and tilde paths safely", () => {
  assert.equal(remoteCdExpr("~"), 'cd "$HOME"');
  assert.equal(remoteCdExpr("~/Projects/my app"), 'cd "$HOME/"\'Projects/my app\'');
  assert.equal(remoteCdExpr("/tmp/work"), "cd '/tmp/work'");
});

test("formatBytes formats B, KB, MB cleanly", () => {
  assert.equal(formatBytes(512), "512B");
  assert.equal(formatBytes(2048), "2.0KB");
  assert.equal(formatBytes(2 * 1024 * 1024), "2.00MB");
});

test("buildAttachCommand produces valid zsh syntax without unmatched quotes", () => {
  for (const dir of ["~", "~/Projects/roibest-app-install", "~/Projects/my app", "/tmp/work"]) {
    for (const toolCmd of ["", "omp", "agy", "codex"]) {
      const cmd = buildAttachCommand({ session: "omp-roibest-app-install", dir, toolCmd });
      const check = spawnSync("zsh", ["-n", "-c", cmd], { encoding: "utf8" });
      assert.equal(check.status, 0, `zsh syntax failed for dir=${dir} tool=${toolCmd}: ${check.stderr}`);
    }
  }
});
