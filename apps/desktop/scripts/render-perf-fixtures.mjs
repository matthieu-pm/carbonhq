// Copies the most recent sessions of a Carbon home into node_modules/.cache, for
// demo/render-perf.html. Vite serves only files inside apps/desktop, and real
// transcripts must never be committed, so they land in an ignored cache.
//
//   node scripts/render-perf-fixtures.mjs [home=~/.carbon] [count=40]

import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const home = process.argv[2] ?? join(homedir(), ".carbon");
const count = Number(process.argv[3] ?? 40);
const out = join(import.meta.dirname, "..", "node_modules", ".cache", "render-perf");

const index = JSON.parse(readFileSync(join(home, "sessions", "index.json"), "utf8"));
const picked = index
  .filter((item) => !item.hidden && existsSync(join(home, "sessions", `${item.sessionId}.jsonl`)))
  .sort((a, b) => b.modified.localeCompare(a.modified))
  .slice(0, count)
  .map((item) => ({ ...item, archived: false, status: "idle" }));

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const item of picked) {
  copyFileSync(join(home, "sessions", `${item.sessionId}.jsonl`), join(out, `${item.sessionId}.jsonl`));
}
writeFileSync(join(out, "index.json"), JSON.stringify(picked));
console.log(`${picked.length} sessions copied to ${out}`);
