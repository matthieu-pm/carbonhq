const BANNED = new Set(["invoke", "listen", "convertFileSrc"]);
const TAURI = "@tauri-apps/api/(?:core|event)";

/// A value import of `invoke`, `listen` or `convertFileSrc` from Tauri itself.
export type DirectTauriImport = { line: number; name: string };

/// Names imported from `@tauri-apps/api/core` or `event` that must come from
/// `@/lib/transport`. `convertFileSrc` is `fileSrc` there. `emit` stays legal.
export function directTauriImports(source: string): DirectTauriImport[] {
  if (!source.includes("@tauri-apps/api/core") && !source.includes("@tauri-apps/api/event")) {
    return [];
  }
  const found: DirectTauriImport[] = [];
  let i = 0;
  while (i < source.length) {
    const skipped = skipNonCode(source, i);
    if (skipped !== i) {
      i = skipped;
      continue;
    }
    if (keywordAt(source, i, "import")) {
      const end = statementEnd(source, i + "import".length);
      collect(source.slice(i, end), lineAt(source, i), found);
      i = end;
      continue;
    }
    i++;
  }
  return found;
}

function collect(stmt: string, line: number, found: DirectTauriImport[]): void {
  if (/^import\s*\(/.test(stmt)) {
    if (new RegExp(`^import\\s*\\(\\s*["']${TAURI}["']`).test(stmt)) {
      found.push({ line, name: "import()" });
    }
    return;
  }
  if (!new RegExp(`from\\s+["']${TAURI}["']`).test(stmt)) return;
  if (/^import\s+type\b/.test(stmt)) return;
  if (/^import\s*\*\s*as\b/.test(stmt)) {
    found.push({ line, name: "*" });
    return;
  }
  const brace = stmt.match(/\{([\s\S]*)\}/);
  if (!brace) return;
  for (const part of brace[1].split(",")) {
    const trimmed = part.trim();
    if (!trimmed || trimmed.startsWith("type ")) continue;
    const name = trimmed.split(/\s+as\s+/)[0]?.trim() ?? "";
    if (BANNED.has(name)) found.push({ line, name });
  }
}

/// Index just past this import. Strings and comments do not end it.
function statementEnd(source: string, i: number): number {
  let depth = 0;
  while (i < source.length) {
    const skipped = skipNonCode(source, i);
    if (skipped !== i) {
      i = skipped;
      continue;
    }
    const c = source[i];
    if (c === "(" || c === "{" || c === "[") depth++;
    else if (c === ")" || c === "}" || c === "]") {
      depth--;
      if (c === ")" && depth === 0) {
        let j = i + 1;
        while (j < source.length && (source[j] === " " || source[j] === "\t")) j++;
        return source[j] === ";" ? j + 1 : i + 1;
      }
    } else if (c === ";" && depth === 0) return i + 1;
    i++;
  }
  return i;
}

/// Comments and string literals are not code. Returns `i` when `i` is code.
function skipNonCode(source: string, i: number): number {
  const c = source[i];
  const next = source[i + 1];
  if (c === "/" && next === "/") {
    while (i < source.length && source[i] !== "\n") i++;
    return i;
  }
  if (c === "/" && next === "*") {
    i += 2;
    while (i < source.length && !(source[i] === "*" && source[i + 1] === "/")) i++;
    return Math.min(source.length, i + 2);
  }
  if (c === "'" || c === '"' || c === "`") return skipString(source, i);
  return i;
}

function skipString(source: string, i: number): number {
  const quote = source[i];
  i++;
  while (i < source.length) {
    if (source[i] === "\\") {
      i += 2;
      continue;
    }
    if (source[i] === quote) return i + 1;
    if (quote !== "`" && source[i] === "\n") return i;
    i++;
  }
  return i;
}

function keywordAt(source: string, i: number, word: string): boolean {
  if (!source.startsWith(word, i)) return false;
  const before = i === 0 ? "" : source[i - 1];
  const after = source[i + word.length] ?? "";
  if (before && /[A-Za-z0-9_$]/.test(before)) return false;
  if (/[A-Za-z0-9_$]/.test(after)) return false;
  return true;
}

function lineAt(source: string, index: number): number {
  return source.slice(0, index).split("\n").length;
}

/// True when this file is allowed to import those names from Tauri.
export function isTransportModule(path: string): boolean {
  return path.endsWith("/lib/transport.ts") || path.endsWith("\\lib\\transport.ts");
}
