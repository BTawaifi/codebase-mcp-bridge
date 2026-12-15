// Print the CHANGELOG.md section for one version, e.g. `node scripts/release-notes.mjs v1.1.0`.
import fs from "node:fs";

const version = (process.argv[2] ?? "").replace(/^v/, "");
const changelog = fs.readFileSync(new URL("../CHANGELOG.md", import.meta.url), "utf8");
const start = changelog.indexOf(`## ${version}`);
if (!version || start === -1) {
  console.error(`No CHANGELOG.md section for ${version || "(missing version)"}`);
  process.exit(1);
}
const rest = changelog.slice(start);
const next = rest.indexOf("\n## ", 1);
console.log((next === -1 ? rest : rest.slice(0, next)).trim());
