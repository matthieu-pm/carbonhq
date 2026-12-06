const BARE = /Command::new\(\s*"(claude|codex|pi|fx|grok|gh)"/;

/// A `Command::new` of an agent CLI, or of `gh`, by its bare name.
export type BareSpawn = { line: number; name: string };

/// `Command::new("claude")` and the same for the other agent CLIs and `gh`.
///
/// A bundled app inherits launchd's PATH, which does not contain them, so the
/// spawn has to go through `binpath`. `git` is on that PATH and is not checked.
export function bareAgentSpawns(source: string): BareSpawn[] {
  const text = stripRustComments(source);
  const found: BareSpawn[] = [];
  const re = new RegExp(BARE, "g");
  for (const match of text.matchAll(re)) {
    found.push({
      line: text.slice(0, match.index ?? 0).split("\n").length,
      name: match[1] ?? "",
    });
  }
  return found;
}

function stripRustComments(source: string): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    const next = source[i + 1];
    if (c === "/" && next === "/") {
      while (i < source.length && source[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && next === "*") {
      i += 2;
      while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) {
        if (source[i] === "\n") out += "\n";
        i++;
      }
      i = Math.min(source.length, i + 2);
      continue;
    }
    if (c === '"') {
      out += c;
      i++;
      while (i < source.length) {
        const d = source[i];
        out += d;
        i++;
        if (d === "\\") {
          out += source[i] ?? "";
          i++;
          continue;
        }
        if (d === '"') break;
      }
      continue;
    }
    out += c;
    i++;
  }
  return out;
}
