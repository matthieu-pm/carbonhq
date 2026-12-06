/// An icon button named with the HTML `title` attribute.
export type IconButtonTitle = { line: number; tag: string };

/// Icon-sized `<Button>` tags that set `title`.
///
/// `title` is for text the layout truncates. A control's name goes on
/// `aria-label`, and the hover text goes in `Tooltip`. See DESIGN.md.
export function iconButtonsUsingTitle(source: string): IconButtonTitle[] {
  // Comments between attributes are legal here (`it's` inside one would
  // otherwise look like a string and swallow the tag's `>`).
  const text = stripComments(source);
  const found: IconButtonTitle[] = [];
  let i = 0;
  while (i < text.length) {
    const start = text.indexOf("<Button", i);
    if (start === -1) break;
    const boundary = text[start + "<Button".length];
    if (boundary !== undefined && /[A-Za-z0-9_]/.test(boundary)) {
      i = start + "<Button".length;
      continue;
    }
    const end = openingTagEnd(text, start);
    // One tag the scan cannot close must not hide every button after it.
    if (end === -1) {
      i = start + "<Button".length;
      continue;
    }
    const tag = text.slice(start, end);
    if (hasIconSize(tag) && /\btitle\s*=/.test(tag)) {
      found.push({ line: text.slice(0, start).split("\n").length, tag });
    }
    i = end + 1;
  }
  return found;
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
    // An apostrophe in JSX text (`Don't`) is not a string. Treating it as
    // one swallows the next `//` comment, and the tag scan then misses `>`.
    if ((c === "'" || c === '"' || c === "`") && jsStringAt(source, i)) {
      quote = c;
      out += c;
      i++;
      continue;
    }
    if (c === "/" && next === "/") {
      let j = i;
      while (j < source.length && source[j] !== "\n") j++;
      out += " ".repeat(j - i);
      i = j;
      continue;
    }
    if (c === "/" && next === "*") {
      let j = i + 2;
      while (j < source.length && !(source[j] === "*" && source[j + 1] === "/")) j++;
      j = Math.min(source.length, j + 2);
      out += source.slice(i, j).replace(/[^\n]/g, " ");
      i = j;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/// A quote starts a JS string when the previous token can precede one.
/// `Don't` in JSX text does not.
function jsStringAt(source: string, index: number): boolean {
  let j = index - 1;
  while (j >= 0 && (source[j] === " " || source[j] === "\t" || source[j] === "\n" || source[j] === "\r")) {
    j--;
  }
  if (j < 0) return true;
  return "=([{,:?&|!+-*/~^%".includes(source[j]);
}

function hasIconSize(tag: string): boolean {
  return /\bsize\s*=\s*(?:"icon|'icon|\{\s*"icon|\{\s*'icon)/.test(tag);
}

/// Index of the tag's closing `>`, ignoring `>` inside strings and `{…}`.
function openingTagEnd(source: string, start: number): number {
  let depth = 0;
  let quote: "'" | '"' | "`" | null = null;
  for (let i = start; i < source.length; i++) {
    const c = source[i];
    if (quote) {
      if (c === "\\") {
        i++;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if ((c === "'" || c === '"' || c === "`") && jsStringAt(source, i)) {
      quote = c;
      continue;
    }
    if (c === "{") depth++;
    else if (c === "}") depth = Math.max(0, depth - 1);
    else if (c === ">" && depth === 0) return i;
  }
  return -1;
}
