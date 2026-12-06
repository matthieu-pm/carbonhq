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
  // `code` is ordinary source. `tpl` is the text of a template literal.
  // `interp` is a `${…}` expression, which is code again.
  const stack: ({ kind: "code" } | { kind: "tpl" } | { kind: "interp"; depth: number })[] = [
    { kind: "code" },
  ];
  let i = 0;
  while (i < source.length) {
    const frame = stack[stack.length - 1];
    if (frame.kind === "tpl") {
      if (source[i] === "\\") {
        i += 2;
        continue;
      }
      if (source[i] === "`") {
        stack.pop();
        i++;
        continue;
      }
      if (source[i] === "$" && source[i + 1] === "{") {
        stack.push({ kind: "interp", depth: 0 });
        i += 2;
        continue;
      }
      i++;
      continue;
    }
    const skipped = skipNonCode(source, i);
    if (skipped !== i) {
      i = skipped;
      continue;
    }
    if (source[i] === "`") {
      stack.push({ kind: "tpl" });
      i++;
      continue;
    }
    if (frame.kind === "interp") {
      if (source[i] === "{") frame.depth++;
      else if (source[i] === "}") {
        if (frame.depth === 0) {
          stack.pop();
          i++;
          continue;
        }
        frame.depth--;
      }
    }
    if (keywordAt(source, i, "import")) {
      const end = statementEnd(source, i + "import".length);
      collect(blankComments(source.slice(i, end)), lineAt(source, i), found);
      i = end;
      continue;
    }
    i++;
  }
  return found;
}

/// A dynamic import and `import *` have no brace list, and `import type` never calls Tauri.
function collect(stmt: string, line: number, found: DirectTauriImport[]): void {
  if (/^import\s*\(/.test(stmt)) {
    if (new RegExp(`^import\\s*\\(\\s*["'\`]${TAURI}["'\`]`).test(stmt)) {
      found.push({ line, name: "import()" });
    }
    return;
  }
  if (!new RegExp(`from\\s+["'\`]${TAURI}["'\`]`).test(stmt)) return;
  if (/^import\s+type\b/.test(stmt)) return;
  if (/^import\s*\*\s*as\b/.test(stmt)) {
    found.push({ line, name: "*" });
    return;
  }
  const brace = stmt.match(/\{([^}]*)\}/);
  if (!brace) return;
  for (const part of brace[1].split(",")) {
    const trimmed = part.trim();
    if (!trimmed || trimmed.startsWith("type ")) continue;
    const name = trimmed.split(/\s+as\s+/)[0]?.trim() ?? "";
    if (BANNED.has(name)) found.push({ line, name });
  }
}

/// Index just past this import. A specifier with no semicolon ends the
/// statement, so the next import is not swallowed into this one.
function statementEnd(source: string, i: number): number {
  let depth = 0;
  let expectSpecifier = false;
  while (i < source.length) {
    if (expectSpecifier && (source[i] === "'" || source[i] === '"' || source[i] === "`")) {
      const end = source[i] === "`" ? skipTemplateSpecifier(source, i) : skipString(source, i);
      return finishSpecifier(source, end);
    }
    const skipped = skipNonCode(source, i);
    if (skipped !== i) {
      i = skipped;
      continue;
    }
    if (source[i] === "`") {
      i = skipTemplateSpecifier(source, i);
      continue;
    }
    const c = source[i];
    if (depth === 0 && keywordAt(source, i, "from")) {
      expectSpecifier = true;
      i += "from".length;
      continue;
    }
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

function finishSpecifier(source: string, end: number): number {
  let j = end;
  while (j < source.length && (source[j] === " " || source[j] === "\t")) j++;
  if (keywordAt(source, j, "assert") || keywordAt(source, j, "with")) return statementEnd(source, j);
  return source[j] === ";" ? j + 1 : end;
}

function blankComments(stmt: string): string {
  let out = "";
  let i = 0;
  while (i < stmt.length) {
    const c = stmt[i];
    const next = stmt[i + 1];
    if (c === "/" && (next === "/" || next === "*")) {
      const start = i;
      if (next === "/") {
        while (i < stmt.length && stmt[i] !== "\n") i++;
      } else {
        i += 2;
        while (i < stmt.length && !(stmt[i] === "*" && stmt[i + 1] === "/")) i++;
        i = Math.min(stmt.length, i + 2);
      }
      out += " ".repeat(i - start);
      continue;
    }
    if (c === "'" || c === '"') {
      const end = skipString(stmt, i);
      out += stmt.slice(i, end);
      i = end;
      continue;
    }
    if (c === "`") {
      const end = skipTemplateSpecifier(stmt, i);
      out += stmt.slice(i, end);
      i = end;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/// Comments, strings and regular expressions are not code. Returns `i` when `i` is code.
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
  if (c === "'" || c === '"') return skipString(source, i);
  return skipRegexLiteral(source, i);
}

function skipTemplateSpecifier(source: string, i: number): number {
  i++;
  while (i < source.length) {
    if (source[i] === "\\") {
      i += 2;
      continue;
    }
    if (source[i] === "`") return i + 1;
    i++;
  }
  return i;
}

/// A `/…/` is a regular expression when the previous token cannot end an
/// expression. Braces inside it are pattern text, so they must not move the
/// `${…}` depth. A `]` closes a character class, including an empty one.
const EXPR_KEYWORDS = new Set([
  "await",
  "case",
  "debugger",
  "default",
  "delete",
  "do",
  "else",
  "extends",
  "in",
  "instanceof",
  "new",
  "of",
  "return",
  "throw",
  "typeof",
  "void",
  "yield",
]);

function skipRegexLiteral(source: string, i: number): number {
  if (source[i] !== "/" || source[i + 1] === "/" || source[i + 1] === "*") return i;
  if (!expectsRegex(source, i)) return i;
  let j = i + 1;
  let inClass = false;
  while (j < source.length) {
    const c = source[j];
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (c === "\n" || c === "\r") return i;
    if (inClass) {
      if (c === "]") inClass = false;
      j++;
      continue;
    }
    if (c === "[") {
      inClass = true;
      j++;
      continue;
    }
    if (c === "/") {
      j++;
      const seen = new Set<string>();
      while (j < source.length && "dgimsuyv".includes(source[j]) && !seen.has(source[j])) {
        seen.add(source[j]);
        j++;
      }
      return j;
    }
    j++;
  }
  return i;
}

function expectsRegex(source: string, i: number): boolean {
  const j = previousSignificant(source, i);
  if (j < 0) return true;
  return !endsExpression(source, j);
}

const CONTROL_HEADER = new Set(["if", "while", "for", "switch", "with", "catch"]);

/// True when the token ending at `j` is a value. A `!` after a value is a
/// non-null assertion, so `/` after it is division. `!` after `if (…)` or a
/// block is prefix negation, and the `/` that follows is a regular expression.
function endsExpression(source: string, j: number): boolean {
  const c = source[j];
  if ((c === "+" || c === "-") && source[j - 1] === c) return true;
  if (c === "!") {
    const prev = previousSignificant(source, j);
    if (prev < 0) return false;
    if (source[prev] === "}" && !braceEndsExpression(source, prev)) return false;
    if (source[prev] === ")" && closesControlHeader(source, prev)) return false;
    return endsExpression(source, prev);
  }
  if (c === "}") return braceEndsExpression(source, j);
  if (/[A-Za-z0-9_$)\]]/.test(c) || c === "'" || c === '"' || c === "`") {
    const word = identEndingAt(source, j);
    return word === null || !EXPR_KEYWORDS.has(word);
  }
  return false;
}

/// `)` of `if (…)` / `while (…)` / `for (…)` starts the body, so a following
/// `!` is not a non-null assertion on that paren.
function closesControlHeader(source: string, close: number): boolean {
  const open = matchingOpenParen(source, close);
  if (open < 0) return false;
  const before = previousSignificant(source, open);
  if (before < 0) return false;
  const word = identEndingAt(source, before);
  if (word === null || !CONTROL_HEADER.has(word)) return false;
  // `.catch(` is a method. The keyword only heads a statement on its own.
  const dot = previousSignificant(source, before - word.length + 1);
  return !(dot >= 0 && source[dot] === ".");
}

const BLOCK_WORD = new Set(["else", "do", "try", "finally", "function", "class"]);

/// A `}` ends a value when it closes an object or a type. A statement block
/// does not, so `/` after `if (ok) {}` stays a regular expression.
function braceEndsExpression(source: string, close: number): boolean {
  const open = matchingOpenBrace(source, close);
  if (open < 0) return true;
  const before = previousSignificant(source, open);
  if (before < 0) return false;
  if (source[before] === ">" && source[before - 1] === "=") return false;
  if (source[before] === ")" && (closesControlHeader(source, before) || functionLike(source, before))) {
    return false;
  }
  if (declarationBlock(source, before)) return false;
  const word = identEndingAt(source, before);
  return word === null || !BLOCK_WORD.has(word);
}

/// `class A {}` and `class A extends B {}` are statement blocks. The name
/// sits between `class` and `{`, so the word immediately before `{` is not
/// the keyword. A method named `class` is not a declaration.
function declarationBlock(source: string, before: number): boolean {
  let j = before;
  for (let n = 0; n < 8 && j >= 0; n++) {
    const word = identEndingAt(source, j);
    if (word === null) return false;
    if ((word === "class" || word === "function") && !keywordAfterDot(source, j, word)) return true;
    j = previousSignificant(source, j - word.length + 1);
  }
  return false;
}

function keywordAfterDot(source: string, end: number, word: string): boolean {
  const dot = previousSignificant(source, end - word.length + 1);
  return dot >= 0 && source[dot] === ".";
}

function functionLike(source: string, close: number): boolean {
  const open = matchingOpenParen(source, close);
  if (open < 0) return false;
  const name = previousSignificant(source, open);
  if (name < 0) return false;
  const word = identEndingAt(source, name);
  if (word === "function") return true;
  if (word === null) return false;
  const kw = previousSignificant(source, name - word.length + 1);
  return kw >= 0 && identEndingAt(source, kw) === "function";
}

/// One answer per brace while a match is running. A `/` after `}` asks again
/// for an earlier brace, and repeating that walk is what made a long file stall.
let braceCache: Map<number, number> | null = null;

/// The `{` that `close` ends. Walks forward so a `/` inside a string is not
/// paired with a later division sign, and a `}` inside `/}/` stays pattern text.
/// A `/` after an earlier `}` rescans only up to that brace, so the walk cannot loop.
function matchingOpenBrace(source: string, close: number): number {
  const top = braceCache === null;
  if (top) braceCache = new Map();
  try {
    const hit = braceCache.get(close);
    if (hit !== undefined) return hit;
    braceCache.set(close, -1);
    const stack: number[] = [];
    let i = 0;
    while (i < close) {
      const skipped = skipNonCode(source, i);
      if (skipped !== i) {
        i = skipped;
        continue;
      }
      if (source[i] === "`") {
        i = scanTemplateBraces(source, i, close, stack);
        continue;
      }
      if (source[i] === "{") stack.push(i);
      else if (source[i] === "}" && stack.length) stack.pop();
      i++;
    }
    const open = stack.length ? stack[stack.length - 1] : -1;
    braceCache.set(close, open);
    return open;
  } finally {
    if (top) braceCache = null;
  }
}

function scanTemplateBraces(source: string, i: number, limit: number, stack: number[]): number {
  i++;
  while (i < limit && i < source.length) {
    if (source[i] === "\\") {
      i += 2;
      continue;
    }
    if (source[i] === "`") return i + 1;
    if (source[i] === "$" && source[i + 1] === "{") {
      i += 2;
      let depth = 0;
      while (i < limit && i < source.length) {
        const skipped = skipNonCode(source, i);
        if (skipped !== i) {
          i = skipped;
          continue;
        }
        if (source[i] === "`") {
          i = scanTemplateBraces(source, i, limit, stack);
          continue;
        }
        if (source[i] === "{") {
          stack.push(i);
          depth++;
        } else if (source[i] === "}") {
          if (depth === 0) {
            i++;
            break;
          }
          stack.pop();
          depth--;
        }
        i++;
      }
      continue;
    }
    i++;
  }
  return i;
}

function matchingOpenParen(source: string, close: number): number {
  let depth = 0;
  for (let j = close; j >= 0; j--) {
    const c = source[j];
    if (c === "'" || c === '"' || c === "`") {
      j = openingQuote(source, j);
      continue;
    }
    if (c === "/" && source[j - 1] === "*") {
      j -= 2;
      while (j >= 0 && !(source[j] === "/" && source[j + 1] === "*")) j--;
      continue;
    }
    if (c === ")") depth++;
    else if (c === "(") {
      depth--;
      if (depth === 0) return j;
    }
  }
  return -1;
}

function openingQuote(source: string, end: number): number {
  const quote = source[end];
  for (let j = end - 1; j >= 0; j--) {
    if (source[j] !== quote || escaped(source, j)) continue;
    return j;
  }
  return 0;
}

function escaped(source: string, j: number): boolean {
  let slashes = 0;
  while (j - 1 - slashes >= 0 && source[j - 1 - slashes] === "\\") slashes++;
  return slashes % 2 === 1;
}

function previousSignificant(source: string, i: number): number {
  let j = i - 1;
  while (j >= 0) {
    const c = source[j];
    if (c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f") {
      j--;
      continue;
    }
    if (c === "/" && source[j - 1] === "*") {
      j -= 2;
      while (j >= 0 && !(source[j] === "/" && source[j + 1] === "*")) j--;
      j--;
      continue;
    }
    const lineStart = source.lastIndexOf("\n", j) + 1;
    const lineComment = source.lastIndexOf("//", j);
    if (lineComment >= lineStart) {
      j = lineComment - 1;
      continue;
    }
    return j;
  }
  return -1;
}

function identEndingAt(source: string, j: number): string | null {
  if (!/[A-Za-z0-9_$]/.test(source[j])) return null;
  let start = j;
  while (start > 0 && /[A-Za-z0-9_$]/.test(source[start - 1])) start--;
  return source.slice(start, j + 1);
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
