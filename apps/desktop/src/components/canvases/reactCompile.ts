import { transform } from "sucrase";
import { parse } from "es-module-lexer/js";

export type CompileError = { message: string; line?: number; column?: number };
export type Compiled =
  | { ok: true; js: string; packages: string[]; stylesheets: string[] }
  | { ok: false; error: CompileError };

/** Modules the frame serves from its bundled React, never from the CDN. */
export const bundledModules = ["react", "react/jsx-runtime", "react/jsx-dev-runtime", "react-dom", "react-dom/client"];

const cdn = "https://esm.sh/";

/** Where a bare specifier loads from. React stays external so a package shares the frame's one copy. */
export function packageUrl(specifier: string) {
  return cdn + specifier + (specifier.includes("?") ? "&" : "?") + "external=react,react-dom";
}

function position(source: string, offset: number) {
  const before = source.slice(0, offset).split("\n");
  return { line: before.length, column: before[before.length - 1].length + 1 };
}

/**
 * Compiles a React layer's TSX into one ES module and lists what it imports.
 * Runs in the editor and in the CLI's QuickJS, so it reaches for no DOM or Node API.
 */
export function compileReact(source: string): Compiled {
  let js: string;
  try {
    js = transform(source, {
      transforms: ["typescript", "jsx"],
      jsxRuntime: "automatic",
      production: true,
      disableESTransforms: true,
      filePath: "Component.tsx",
    }).code;
  } catch (e) {
    const error = e as Error & { pos?: number };
    const message = error.message.replace(/^Error transforming [^:]*: /, "").replace(/\s*\(\d+:\d+\)$/, "");
    return { ok: false, error: { message, ...(typeof error.pos === "number" && position(source, error.pos)) } };
  }
  let imports, exports;
  try {
    [imports, exports] = parse(js);
  } catch (e) {
    return { ok: false, error: { message: (e as Error).message } };
  }
  if (!exports.some((e) => e.type !== "reexport-all" && e.name === "default" && !e.typeOnly))
    return { ok: false, error: { message: "Export the component as the module's default export." } };
  const packages = new Set<string>(), stylesheets: string[] = [];
  const cuts: [number, number][] = [];
  for (const entry of imports) {
    if (entry.type === "import-meta" || (entry.type === "dynamic" ? entry.glob : entry.typeOnly)) continue;
    const name = entry.specifier;
    if (!name) continue;
    if (/^\.{0,2}\//.test(name))
      return { ok: false, error: { message: `"${name}" is a relative import. A React layer is one file; import packages by name.` } };
    if (/\.css(?:\?|$)/.test(name)) {
      if (entry.type !== "static") continue;
      stylesheets.push(/^https?:/.test(name) ? name : cdn + name);
      cuts.push([entry.importStart, entry.importEnd]);
      continue;
    }
    if (/^https?:/.test(name) || bundledModules.includes(name)) continue;
    packages.add(name);
  }
  for (const [start, end] of cuts.reverse()) js = js.slice(0, start) + js.slice(end).replace(/^;/, "");
  return { ok: true, js, packages: [...packages], stylesheets };
}
