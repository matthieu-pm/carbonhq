const BARE = new Set(["claude", "codex", "pi", "fx", "grok", "gh"]);

/// A `Command::new` of an agent CLI, or of `gh`, by its bare name.
export type BareSpawn = { line: number; name: string };

/// `Command::new("claude")` and the same for the other agent CLIs and `gh`.
///
/// A bundled app inherits launchd's PATH, which does not contain them, so the
/// spawn has to go through `binpath`. `git` is on that PATH and is not checked.
/// Comments and string literals are not spawns.
export function bareAgentSpawns(source: string): BareSpawn[] {
  const found: BareSpawn[] = [];
  let i = 0;
  while (i < source.length) {
    const skipped = skipNonCode(source, i);
    if (skipped !== i) {
      i = skipped;
      continue;
    }
    if (source.startsWith("Command::new", i) && boundaryBefore(source, i)) {
      const match = /^Command::new\(\s*"([^"\\]*)"/.exec(source.slice(i));
      if (match && BARE.has(match[1])) {
        found.push({ line: source.slice(0, i).split("\n").length, name: match[1] });
      }
      i += "Command::new".length;
      continue;
    }
    i++;
  }
  return found;
}

function boundaryBefore(source: string, i: number): boolean {
  if (i === 0) return true;
  return !/[A-Za-z0-9_]/.test(source[i - 1]);
}

/// Comments and strings are not code. Rust block comments nest. Returns `i`
/// when `i` is code.
function skipNonCode(source: string, i: number): number {
  const c = source[i];
  const next = source[i + 1];
  if (c === "/" && next === "/") {
    while (i < source.length && source[i] !== "\n") i++;
    return i;
  }
  if (c === "/" && next === "*") {
    let depth = 1;
    i += 2;
    while (i < source.length && depth > 0) {
      if (source[i] === "/" && source[i + 1] === "*") {
        depth++;
        i += 2;
        continue;
      }
      if (source[i] === "*" && source[i + 1] === "/") {
        depth--;
        i += 2;
        continue;
      }
      i++;
    }
    return i;
  }
  const raw = rawStringEnd(source, i);
  if (raw !== -1) return raw;
  if (c === '"') {
    i++;
    while (i < source.length) {
      if (source[i] === "\\") {
        i += 2;
        continue;
      }
      if (source[i] === '"') return i + 1;
      if (source[i] === "\n") return i;
      i++;
    }
    return i;
  }
  return i;
}

/// End index of a raw string starting at `i`, or -1 when `i` is not one.
function rawStringEnd(source: string, i: number): number {
  if (source[i] !== "r") return -1;
  if (i > 0 && /[A-Za-z0-9_]/.test(source[i - 1])) return -1;
  let j = i + 1;
  let hashes = 0;
  while (source[j] === "#") {
    hashes++;
    j++;
  }
  if (source[j] !== '"') return -1;
  j++;
  while (j < source.length) {
    if (source[j] === '"') {
      let k = 0;
      while (k < hashes && source[j + 1 + k] === "#") k++;
      if (k === hashes) return j + 1 + hashes;
    }
    j++;
  }
  return source.length;
}
