import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { iconButtonsUsingTitle } from "@/lib/iconButtonTitle";

const srcDir = fileURLToPath(new URL("../", import.meta.url));

function tsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...tsxFiles(path));
    else if (name.endsWith(".tsx")) out.push(path);
  }
  return out;
}

describe("icon buttons", () => {
  it("names the control on aria-label and puts hover text in Tooltip", () => {
    const hits = tsxFiles(srcDir).flatMap((path) =>
      iconButtonsUsingTitle(readFileSync(path, "utf8")).map(
        (hit) => `${path.slice(srcDir.length)}:${hit.line}`,
      ),
    );
    expect(
      hits,
      "Put the name on aria-label and the hover text in Tooltip. title is only for text the layout truncates. See DESIGN.md.",
    ).toEqual([]);
  });
});
