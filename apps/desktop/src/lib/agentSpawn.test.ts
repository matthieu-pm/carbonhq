import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { bareAgentSpawns } from "@/lib/agentSpawn";

const rustDir = fileURLToPath(new URL("../../src-tauri/", import.meta.url));

function rustFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "target") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...rustFiles(path));
    else if (name.endsWith(".rs")) out.push(path);
  }
  return out;
}

describe("agent binaries", () => {
  it("spawns claude, codex, pi, fx, grok and gh through binpath", () => {
    const hits = rustFiles(rustDir).flatMap((path) =>
      bareAgentSpawns(readFileSync(path, "utf8")).map(
        (hit) => `${path.slice(rustDir.length)}:${hit.line} ${hit.name}`,
      ),
    );
    expect(
      hits,
      'Spawn through binpath (claude(), codex(), pi(), fx(), grok(), gh()), not Command::new with the bare name. A bundled app inherits launchd PATH, which does not contain them.',
    ).toEqual([]);
  });
});
