import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { directTauriImports, isTransportModule } from "@/lib/tauriImports";

const srcDir = fileURLToPath(new URL("../", import.meta.url));

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sources(path));
    else if (name.endsWith(".ts") || name.endsWith(".tsx")) out.push(path);
  }
  return out;
}

describe("Tauri imports", () => {
  it("imports invoke, listen and convertFileSrc from @/lib/transport", () => {
    const hits = sources(srcDir)
      .filter((path) => !isTransportModule(path))
      .flatMap((path) =>
        directTauriImports(readFileSync(path, "utf8")).map(
          (hit) => `${path.slice(srcDir.length)}:${hit.line} ${hit.name}`,
        ),
      );
    expect(
      hits,
      "Import invoke, listen and convertFileSrc from @/lib/transport. A direct Tauri import skips the background server, so a remote session never sees the call, and convertFileSrc is not confined to the server's /file route.",
    ).toEqual([]);
  });
});
