import readline from "node:readline";

export const c = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  cyan: "\x1b[36m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  red: "\x1b[31m",
  magenta: "\x1b[35m",
  gray: "\x1b[90m"
};

export function printHeader(subtitle = "") {
  const line = `${c.bold}${c.cyan}mm${c.reset} ${c.dim}— remote AI agent multiplexer${c.reset}`;
  console.log(`\n${line}${subtitle ? `  ${c.gray}${subtitle}${c.reset}` : ""}`);
}

/**
 * Zero-dependency interactive dropdown selector with arrow keys + live filter.
 * items: Array<{ label: string, value: any, desc?: string, badge?: string }>
 */
export function select({ title, hint = "↑↓ move · type to filter · Enter select · Esc cancel", items, initialIndex = 0 }) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("Interactive menu requires a TTY terminal.");
  }
  if (!items || items.length === 0) {
    throw new Error(`No selectable items for "${title}".`);
  }

  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const stdout = process.stdout;

    let filter = "";
    let cursor = Math.min(Math.max(initialIndex, 0), items.length - 1);
    let renderedLines = 0;

    const getFiltered = () => {
      if (!filter) return items;
      const q = filter.toLowerCase();
      return items.filter(
        (it) =>
          it.label.toLowerCase().includes(q) ||
          (it.desc && it.desc.toLowerCase().includes(q)) ||
          (typeof it.value === "string" && it.value.toLowerCase().includes(q))
      );
    };

    const clearRendered = () => {
      if (renderedLines > 0) {
        stdout.write(`\x1b[${renderedLines}A\x1b[0J`);
        renderedLines = 0;
      }
    };

    const render = () => {
      clearRendered();
      const filtered = getFiltered();
      if (cursor >= filtered.length) cursor = Math.max(0, filtered.length - 1);

      const lines = [];
      const filterDisplay = filter ? ` ${c.yellow}[/${filter}]${c.reset}` : "";
      lines.push(`${c.bold}${c.cyan}?${c.reset} ${c.bold}${title}${c.reset}${filterDisplay}`);
      lines.push(`  ${c.dim}${hint}${c.reset}`);

      const maxVisible = 12;
      const start = Math.max(0, Math.min(cursor - Math.floor(maxVisible / 2), Math.max(0, filtered.length - maxVisible)));
      const slice = filtered.slice(start, start + maxVisible);

      if (slice.length === 0) {
        lines.push(`  ${c.dim}(no matching items)${c.reset}`);
      } else {
        for (let i = 0; i < slice.length; i++) {
          const idx = start + i;
          const it = slice[i];
          const active = idx === cursor;
          const pointer = active ? `${c.cyan}❯${c.reset}` : " ";
          const label = active ? `${c.bold}${c.cyan}${it.label}${c.reset}` : it.label;
          const badge = it.badge ? ` ${it.badge}` : "";
          const desc = it.desc ? `  ${c.dim}${it.desc}${c.reset}` : "";
          lines.push(`  ${pointer} ${label}${badge}${desc}`);
        }
        if (filtered.length > maxVisible) {
          lines.push(`  ${c.dim}… ${cursor + 1}/${filtered.length}${c.reset}`);
        }
      }

      stdout.write(lines.join("\n") + "\n");
      renderedLines = lines.length;
    };

    const cleanup = () => {
      stdin.removeListener("keypress", onKeypress);
      if (stdin.isTTY) stdin.setRawMode(false);
      stdin.pause();
    };

    const onKeypress = (str, key = {}) => {
      if (key.ctrl && key.name === "c") {
        clearRendered();
        cleanup();
        reject(new Error("CANCELLED"));
        return;
      }
      if (key.name === "escape") {
        if (filter) {
          filter = "";
          cursor = 0;
          render();
          return;
        }
        clearRendered();
        cleanup();
        reject(new Error("CANCELLED"));
        return;
      }

      const filtered = getFiltered();

      if (key.name === "up" || (key.ctrl && key.name === "p")) {
        if (filtered.length > 0) cursor = (cursor - 1 + filtered.length) % filtered.length;
        render();
        return;
      }
      if (key.name === "down" || (key.ctrl && key.name === "n")) {
        if (filtered.length > 0) cursor = (cursor + 1) % filtered.length;
        render();
        return;
      }
      if (key.name === "return") {
        if (filtered.length === 0) return;
        const picked = filtered[cursor];
        clearRendered();
        stdout.write(`${c.green}✔${c.reset} ${c.bold}${title}${c.reset} ${c.cyan}${picked.label}${c.reset}\n`);
        cleanup();
        resolve(picked.value);
        return;
      }
      if (key.name === "backspace") {
        if (filter.length > 0) {
          filter = filter.slice(0, -1);
          cursor = 0;
          render();
        }
        return;
      }
      if (str && !key.ctrl && !key.meta && str.length === 1 && str >= " " && str <= "~") {
        filter += str;
        cursor = 0;
        render();
      }
    };

    readline.emitKeypressEvents(stdin);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("keypress", onKeypress);
    render();
  });
}

/**
 * Simple text input with default value.
 */
export function promptText({ title, defaultValue = "" }) {
  return new Promise((resolve, reject) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const suffix = defaultValue ? ` ${c.dim}(${defaultValue})${c.reset}` : "";
    rl.on("SIGINT", () => {
      rl.close();
      reject(new Error("CANCELLED"));
    });
    rl.question(`${c.bold}${c.cyan}?${c.reset} ${c.bold}${title}${c.reset}${suffix}: `, (answer) => {
      rl.close();
      const value = answer.trim() || defaultValue;
      resolve(value);
    });
  });
}
