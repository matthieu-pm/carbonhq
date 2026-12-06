const BANNED = new Set(["invoke", "listen", "convertFileSrc"]);

/// A value import of `invoke`, `listen` or `convertFileSrc` from Tauri itself.
export type DirectTauriImport = { line: number; name: string };

/// Names imported from `@tauri-apps/api/core` or `event` that must come from
/// `@/lib/transport` instead. `emit` and the mock helpers stay legal: a demo
/// emits into the page, and the transport module is the one place that talks
/// to Tauri directly.
export function directTauriImports(source: string): DirectTauriImport[] {
  if (!source.includes("@tauri-apps/api/core") && !source.includes("@tauri-apps/api/event")) {
    return [];
  }
  const text = stripComments(source);
  const found: DirectTauriImport[] = [];
  const fromRe = /from\s+["']@tauri-apps\/api\/(?:core|event)["']/g;
  for (const match of text.matchAll(fromRe)) {
    const importAt = text.lastIndexOf("import", match.index);
    if (importAt === -1) continue;
    const between = text.slice(importAt, match.index ?? 0);
    if (between.includes(";") || between.includes("\nimport")) continue;
    if (/^import\s+type\b/.test(between)) continue;
    const line = text.slice(0, importAt).split("\n").length;
    for (const name of importedNames(between)) {
      if (BANNED.has(name)) found.push({ line, name });
    }
  }
  const dynamic = /import\s*\(\s*["']@tauri-apps\/api\/(?:core|event)["']\s*\)/g;
  for (const match of text.matchAll(dynamic)) {
    found.push({
      line: text.slice(0, match.index ?? 0).split("\n").length,
      name: "import()",
    });
  }
  return found;
}

function importedNames(clause: string): string[] {
  const brace = clause.match(/\{([\s\S]*)\}/);
  if (!brace) return [];
  return brace[1]
    .split(",")
    .map((part) => part.replace(/^\s*type\s+/, "").trim().split(/\s+as\s+/)[0]?.trim() ?? "")
    .filter((name) => name.length > 0);
}

function stripComments(source: string): string {
  let out = "";
  let quote: "'" | '"' | "`" | null = null;
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    const next = source[i + 1];
    if (quote) {
      out += c;
      i++;
      if (c === "\\") {
        out += source[i] ?? "";
        i++;
      } else if (c === quote) quote = null;
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      quote = c;
      out += c;
      i++;
      continue;
    }
    if (c === "/" && (next === "/" || next === "*")) {
      const block = next === "*";
      let j = i + 2;
      if (block) {
        while (j < source.length && !(source[j] === "*" && source[j + 1] === "/")) j++;
        j = Math.min(source.length, j + 2);
      } else {
        while (j < source.length && source[j] !== "\n") j++;
      }
      out += source.slice(i, j).replace(/[^\n]/g, " ");
      i = j;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/// True when this file is allowed to import those names from Tauri.
export function isTransportModule(path: string): boolean {
  return path.endsWith("/lib/transport.ts") || path.endsWith("\\lib\\transport.ts");
}
