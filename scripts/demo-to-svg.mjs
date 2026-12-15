// Run the demo and render its real output as an animated terminal SVG for the
// README: `npm run build && node scripts/demo-to-svg.mjs`. Writes docs/demo.svg.
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";

const output = execFileSync(process.execPath, [path.resolve("scripts/demo.mjs")], { encoding: "utf8" });
const width = 96;
const lines = output
  .replace(/repository \S+/, "repository <temporary git repo>")
  .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, (id) => id.slice(0, 8) + "…")
  .split("\n")
  .map((line) => (line.length > width ? line.slice(0, width - 1) + "…" : line));
while (lines.at(-1) === "") lines.pop();

const escape = (text) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const classOf = (line) =>
  line.startsWith("▶") ? "step" :
  line.includes("agent →") ? "call" :
  line.includes("✔") ? "ok" :
  line.includes("✖") ? "no" :
  line.startsWith("Codebase") || line.startsWith("Done") ? "title" : "plain";

const lineHeight = 18;
const top = 44;
const height = top + lines.length * lineHeight + 16;
const step = 0.45;
const total = lines.length * step + 6;
const rows = lines.map((line, i) => {
  const start = ((i * step) / total) * 100;
  const shown = Math.min(start + 0.01, 100);
  return `<text class="${classOf(line)}" x="16" y="${top + i * lineHeight}" style="animation-name:l${i}">${escape(line) || " "}</text>
<style>@keyframes l${i}{0%,${start.toFixed(2)}%{opacity:0}${shown.toFixed(2)}%,100%{opacity:1}}</style>`;
}).join("\n");

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width * 7.8 + 32}" height="${height}" viewBox="0 0 ${width * 7.8 + 32} ${height}" role="img" aria-label="Codebase MCP Bridge demo: an agent finds and fixes a bug, cannot undo a newer human edit, cannot rewrite npm test, cannot read stored secrets">
<style>
text{font:13px ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;white-space:pre;opacity:0;animation-duration:${total.toFixed(1)}s;animation-iteration-count:infinite;animation-timing-function:steps(1,end)}
.plain{fill:#c9d1d9}.title{fill:#ffffff;font-weight:700}.step{fill:#58a6ff;font-weight:700}.call{fill:#8b949e}.ok{fill:#3fb950}.no{fill:#d29922}
@media (prefers-reduced-motion:reduce){text{animation:none;opacity:1}}
</style>
<rect width="100%" height="100%" rx="8" fill="#0d1117"/>
<circle cx="18" cy="16" r="5" fill="#ff5f56"/><circle cx="36" cy="16" r="5" fill="#ffbd2e"/><circle cx="54" cy="16" r="5" fill="#27c93f"/>
${rows}
</svg>
`;
await fs.writeFile(path.resolve("docs", "demo.svg"), svg);
console.log(`Wrote docs/demo.svg (${lines.length} lines, ${total.toFixed(1)}s loop)`);
