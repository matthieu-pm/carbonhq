const BARE = new Set(["claude", "codex", "pi", "fx", "grok", "gh"]);

/// A `Command::new` of an agent CLI, or of `gh`, by its bare name.
export type BareSpawn = { line: number; name: string };

/// `Command::new("claude")` and the same for the other agent CLIs and `gh`.
///
/// A bundled app inherits launchd's PATH, which does not contain them, so the
/// spawn has to go through `binpath`. `git` is on that PATH and is not checked.
/// Comments, string literals and byte strings are not spawns.
export function bareAgentSpawns(source: string): BareSpawn[] {
  const found: BareSpawn[] = [];
  let i = 0;
  while (i < source.length) {
    const skipped = skipNonCode(source, i);
    if (skipped !== i) {
      i = skipped;
      continue;
    }
    if (source.startsWith("Command", i) && boundaryBefore(source, i)) {
      const name = spawnedName(source, i + "Command".length);
      if (name !== null && BARE.has(name)) {
        found.push({ line: source.slice(0, i).split("\n").length, name });
      }
      i += "Command".length;
      continue;
    }
    i++;
  }
  return found;
}

/// The string literal passed to `Command::new`, read from just after
/// `Command`. Rust allows whitespace and comments between every token.
function spawnedName(source: string, i: number): string | null {
  i = skipTrivia(source, i);
  if (!source.startsWith("::", i)) return null;
  i = skipTrivia(source, i + 2);
  if (!source.startsWith("new", i)) return null;
  i = skipTrivia(source, i + 3);
  if (source[i] !== "(") return null;
  i = skipTrivia(source, i + 1);
  // A byte or C string is not an `OsStr`, so only plain and raw strings spawn.
  const literal = stringLiteral(source, i);
  return literal && literal.prefix === "" ? literal.value : null;
}

function skipTrivia(source: string, i: number): number {
  while (i < source.length) {
    if (/\s/.test(source[i])) {
      i++;
      continue;
    }
    const end = commentEnd(source, i);
    if (end === -1) return i;
    i = end;
  }
  return i;
}

function boundaryBefore(source: string, i: number): boolean {
  if (i === 0) return true;
  return !/[A-Za-z0-9_]/.test(source[i - 1]);
}

/// Comments and literals are not code. Returns `i` when `i` is code.
function skipNonCode(source: string, i: number): number {
  const comment = commentEnd(source, i);
  if (comment !== -1) return comment;
  const literal = stringLiteral(source, i);
  if (literal) return literal.end;
  if (source[i] === "b" && source[i + 1] === "'" && boundaryBefore(source, i)) {
    const byteChar = charOrLifetimeEnd(source, i + 1);
    if (byteChar !== -1) return byteChar;
  }
  if (boundaryBefore(source, i)) {
    const charLit = charOrLifetimeEnd(source, i);
    if (charLit !== -1) return charLit;
  }
  return i;
}

/// End of a line or block comment starting at `i`, or -1. Block comments nest.
function commentEnd(source: string, i: number): number {
  if (source[i] !== "/") return -1;
  if (source[i + 1] === "/") {
    while (i < source.length && source[i] !== "\n") i++;
    return i;
  }
  if (source[i + 1] !== "*") return -1;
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

type StringLiteral = { end: number; prefix: string; value: string | null };

/// A string literal starting at `i` — `"…"`, `r"…"`, `r#"…"#` with any number
/// of hashes, and each of those behind a `b` or `c` prefix — or null. `value`
/// is null for a plain string cut off by the end of the line.
function stringLiteral(source: string, i: number): StringLiteral | null {
  let j = i;
  let prefix = "";
  if (source[j] === "b" || source[j] === "c") prefix = source[j++];
  const raw = source[j] === "r";
  if ((prefix || raw) && !boundaryBefore(source, i)) return null;
  if (raw) {
    j++;
    let hashes = 0;
    while (source[j] === "#") {
      hashes++;
      j++;
    }
    if (source[j] !== '"') return null;
    const start = j + 1;
    const close = '"' + "#".repeat(hashes);
    const stop = source.indexOf(close, start);
    if (stop === -1) return { end: source.length, prefix, value: null };
    return { end: stop + close.length, prefix, value: source.slice(start, stop) };
  }
  if (source[j] !== '"') return null;
  const start = ++j;
  while (j < source.length) {
    if (source[j] === "\\") {
      j += 2;
      continue;
    }
    if (source[j] === '"') return { end: j + 1, prefix, value: source.slice(start, j) };
    if (source[j] === "\n") return { end: j, prefix, value: null };
    j++;
  }
  return { end: j, prefix, value: null };
}

/// End of a `'x'`, `'"'`, `'\n'` or `'lifetime` starting at `i`, or -1.
/// A character's quote must not open a string and hide the rest of the line.
function charOrLifetimeEnd(source: string, i: number): number {
  if (source[i] !== "'") return -1;
  const next = source[i + 1];
  if (next === undefined) return -1;
  if (/[A-Za-z_]/.test(next)) {
    let j = i + 2;
    while (j < source.length && /[A-Za-z0-9_]/.test(source[j])) j++;
    return j;
  }
  if (next === "\\") {
    let j = i + 2;
    if (source[j] === "x") j = i + 5;
    else if (source[j] === "u" && source[j + 1] === "{") {
      j += 2;
      while (j < source.length && source[j] !== "}") j++;
      j++;
    } else j++;
    return source[j] === "'" ? j + 1 : -1;
  }
  return source[i + 2] === "'" ? i + 3 : -1;
}
