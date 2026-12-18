// PTY and cell-grid capture retained from the round-1 FTUX harness.
// xterm answers DA/CPR; OSC colour queries use the selected terminal palette.
// The interactive proof renders the captured HTML grids with Playwright.
import { signalProcessGroup } from "../../../tooling/proof-runner/process-group.mjs";
import { Terminal as Emulator } from "@xterm/headless";
import { spawn, sleep, Terminal } from "bun";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import console from "node:console";

const THEMES = {
  dark: { bg: [0x16, 0x16, 0x1e], fg: [0xdc, 0xdc, 0xdc], name: "dark" },
  light: { bg: [0xfa, 0xfa, 0xf7], fg: [0x22, 0x22, 0x22], name: "light" },
};
const ANSI16 = {
  dark: [
    "#1d1f21",
    "#cc6666",
    "#b5bd68",
    "#f0c674",
    "#81a2be",
    "#b294bb",
    "#8abeb7",
    "#c5c8c6",
    "#666666",
    "#d54e53",
    "#b9ca4a",
    "#e7c547",
    "#7aa6da",
    "#c397d8",
    "#70c0b1",
    "#eaeaea",
  ],
  light: [
    "#000000",
    "#c91b00",
    "#00a600",
    "#a68b00",
    "#0225c7",
    "#c930c7",
    "#00a6b2",
    "#bfbfbf",
    "#686868",
    "#ff6e67",
    "#5ffa68",
    "#d8c000",
    "#6871ff",
    "#ff77ff",
    "#60fdff",
    "#ffffff",
  ],
};
const hex2 = (n) => n.toString(16).padStart(2, "0");
const rgb = ([r, g, b]) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;
function palette256(i, theme) {
  if (i < 16) return ANSI16[theme][i];
  if (i < 232) {
    const n = i - 16,
      s = [0, 95, 135, 175, 215, 255];
    return rgb([s[Math.floor(n / 36)], s[Math.floor(n / 6) % 6], s[n % 6]]);
  }
  const v = 8 + (i - 232) * 10;
  return rgb([v, v, v]);
}
const esc = (s) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export const keys = {
  leader: "\x0b",
  enter: "\r",
  escape: "\x1b",
  tab: "\t",
  backspace: "\x7f",
  up: "\x1b[A",
  down: "\x1b[B",
  right: "\x1b[C",
  left: "\x1b[D",
  ctrlc: "\x03",
  ctrld: "\x04",
};

export function session({
  command,
  cwd,
  env,
  cols = 120,
  rows = 40,
  theme = "dark",
  outDir,
}) {
  mkdirSync(outDir, { recursive: true });
  const T = THEMES[theme];
  const emu = new Emulator({
    cols,
    rows,
    scrollback: 2000,
    allowProposedApi: true,
  });
  const respond = (data) => term.write(data);
  const oscColour = (code, c) => (data) => {
    if (data !== "?") return false;
    const h = (n) => hex2(n) + hex2(n);
    respond(`\x1b]${code};rgb:${h(c[0])}/${h(c[1])}/${h(c[2])}\x1b\\`);
    return true;
  };
  emu.parser.registerOscHandler(10, oscColour(10, T.fg));
  emu.parser.registerOscHandler(11, oscColour(11, T.bg));
  emu.parser.registerOscHandler(4, (data) => {
    const m = /^(\d+);\?$/.exec(data);
    if (!m) return false;
    const c = palette256(Number(m[1]), theme).slice(1);
    respond(
      `\x1b]4;${m[1]};rgb:${c.slice(0, 2)}${c.slice(0, 2)}/${c.slice(2, 4)}${c.slice(2, 4)}/${c.slice(4)}${c.slice(4)}\x1b\\`,
    );
    return true;
  });
  const term = new Terminal({
    cols,
    rows,
    data: (_t, bytes) => {
      emu.write(bytes);
    },
  });
  emu.onData((d) => term.write(d));
  const child = spawn(command, { cwd, env, terminal: term });
  const t0 = Date.now();
  const note = (m) => {
    const line = `[${new Date().toISOString().slice(11, 23)} +${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`;
    console.log(line);
  };
  const lines = () => {
    const b = emu.buffer.active;
    return Array.from(
      { length: emu.rows },
      (_, r) => b.getLine(b.viewportY + r)?.translateToString(true) ?? "",
    );
  };
  const text = () => lines().join("\n");
  const flush = () => new Promise((done) => emu.write("", done));
  const exited = () => child.exitCode !== null || child.signalCode != null;
  const s = {
    emu,
    term,
    child,
    lines,
    text,
    flush,
    exited,
    groupAlive: () => {
      try {
        process.kill(-child.pid, 0);
        return true;
      } catch (cause) {
        if (cause.code === "ESRCH") return false;
        throw cause;
      }
    },
    async type(input, wait = 150) {
      // Real terminals send SS3 arrows while the app has DECCKM (application cursor keys) set.
      if (
        emu.modes.applicationCursorKeysMode &&
        [keys.up, keys.down, keys.left, keys.right].includes(input)
      )
        input = "\x1bO" + input[2];
      term.write(input);
      await sleep(input === keys.escape ? 400 : wait);
    },
    async typeText(str, wait = 150) {
      for (const ch of str) {
        term.write(ch);
        await sleep(15);
      }
      await sleep(wait);
    },
    async waitFor(predicate, timeout = 15000) {
      const d = Date.now() + timeout;
      while (Date.now() < d) {
        const t = text();
        if (predicate(t, lines())) return true;
        if (exited()) break;
        await sleep(100);
      }
      await flush();
      const t = text();
      return predicate(t, lines());
    },
    async resize(c, r) {
      term.resize(c, r);
      emu.resize(c, r);
      await sleep(700);
    },
    async shot(name) {
      await flush();
      const file = join(outDir, `${name}.html`);
      writeFileSync(file, toHTML(emu, theme, name));
      writeFileSync(join(outDir, `${name}.txt`), text() + "\n");
      note(`shot ${name} (${emu.cols}x${emu.rows})`);
      return name;
    },
    /** Reap only the process group created for this PTY. */
    async kill() {
      if (!term.closed) term.close();
      await Promise.race([child.exited, sleep(1500)]);
      if (!exited()) signalGroup(child.pid, "SIGTERM");
      await Promise.race([child.exited, sleep(1500)]);
      signalGroup(child.pid, "SIGKILL");
      await child.exited;
      emu.dispose();
    },
  };
  return s;
}

function cellColour(cell, kind, theme) {
  const isFg = kind === "fg";
  if (isFg ? cell.isFgRGB() : cell.isBgRGB()) {
    const v = isFg ? cell.getFgColor() : cell.getBgColor();
    return rgb([(v >> 16) & 255, (v >> 8) & 255, v & 255]);
  }
  if (isFg ? cell.isFgPalette() : cell.isBgPalette())
    return palette256(isFg ? cell.getFgColor() : cell.getBgColor(), theme);
  return null;
}

function toHTML(emu, theme, title) {
  const T = THEMES[theme];
  const b = emu.buffer.active;
  const rowsOut = [];
  for (let r = 0; r < emu.rows; r++) {
    const line = b.getLine(b.viewportY + r);
    let html = "";
    for (let c = 0; c < emu.cols; c++) {
      const cell = line?.getCell(c);
      if (!cell) {
        html += " ";
        continue;
      }
      if (cell.getWidth() === 0) continue;
      let ch = cell.getChars() || " ";
      let fg = cellColour(cell, "fg", theme) ?? rgb(T.fg);
      let bg = cellColour(cell, "bg", theme);
      if (cell.isInverse()) {
        const f = fg;
        fg = bg ?? rgb(T.bg);
        bg = f;
      }
      const st = [`color:${fg}`];
      if (bg) st.push(`background:${bg}`);
      if (cell.isBold()) st.push("font-weight:bold");
      if (cell.isItalic()) st.push("font-style:italic");
      if (cell.isDim()) st.push("opacity:.6");
      if (cell.isUnderline()) st.push("text-decoration:underline");
      if (cell.isStrikethrough()) st.push("text-decoration:line-through");
      const w = cell.getWidth() === 2 ? " class=w" : "";
      html += `<span${w} style="${st.join(";")}">${esc(ch)}</span>`;
    }
    rowsOut.push(`<div class=r>${html}</div>`);
  }
  return `<!doctype html><meta charset=utf-8><title>${esc(title)}</title><style>
body{margin:0;background:${rgb(T.bg)}}
.t{display:inline-block;padding:10px;font:15px/19px "DejaVu Sans Mono","Noto Sans Mono",monospace;color:${rgb(T.fg)};background:${rgb(T.bg)}}
.r{height:19px;white-space:pre}
.r span{display:inline-block;width:9.03px;height:19px;overflow:visible}
.r span.w{width:18.06px}
</style><div class=t style="width:${(emu.cols * 9.03).toFixed(0)}px">${rowsOut.join("")}</div>`;
}

export function signalGroup(pid, signal) {
  try {
    signalProcessGroup(pid, signal);
  } catch (cause) {
    if (cause.code !== "ESRCH") throw cause;
  }
}
