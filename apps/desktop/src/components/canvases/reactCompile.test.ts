import { describe, expect, it } from "vitest";
import { compileReact, packageUrl } from "./reactCompile";
import { newLayer, readDocument, reactStarter } from "./document";

describe("compileReact", () => {
  it("compiles TSX with automatic JSX and keeps React out of the package list", () => {
    const out = compileReact(`import { useState } from "react";
type P = { label?: string };
export default function App({ label = "Hi" }: P) {
  const [n, set] = useState(0);
  return <button onClick={() => set(n + 1)}>{label} {n}</button>;
}`);
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.js).toContain('from "react/jsx-runtime"');
    expect(out.js).not.toContain(": P");
    expect(out.packages).toEqual([]);
  });

  it("lists npm packages and lifts CSS imports out of the module", () => {
    const out = compileReact(`import { motion } from "framer-motion";
import "react-day-picker/style.css";
import confetti from "canvas-confetti@1.9.3";
export default () => <motion.div onClick={() => confetti()} />;
const later = () => import("lodash-es");`);
    expect(out.ok && out.packages).toEqual(["framer-motion", "canvas-confetti@1.9.3", "lodash-es"]);
    expect(out.ok && out.stylesheets).toEqual(["https://esm.sh/react-day-picker/style.css"]);
    expect(out.ok && out.js).not.toContain("style.css");
  });

  it("reports a syntax error at its line and column", () => {
    const out = compileReact("export default function A() {\n  return <div>;\n}");
    expect(out.ok).toBe(false);
    if (out.ok) return;
    expect(out.error.line).toBe(2);
    expect(out.error.message).not.toMatch(/\(\d+:\d+\)$/);
  });

  it("refuses a module with no default export or a relative import", () => {
    expect(compileReact("export const A = () => null;")).toMatchObject({ ok: false });
    const relative = compileReact('import B from "./B";\nexport default B;');
    expect(!relative.ok && relative.error.message).toMatch(/relative import/);
  });

  it("keeps React external on package URLs", () => {
    expect(packageUrl("recharts")).toBe("https://esm.sh/recharts?external=react,react-dom");
    expect(packageUrl("x?bundle")).toBe("https://esm.sh/x?bundle&external=react,react-dom");
  });

  it("compiles the starter a new layer gets", () => {
    expect(compileReact(reactStarter).ok).toBe(true);
  });
});

describe("React layers in the document", () => {
  const doc = (layer: object) =>
    JSON.stringify({ version: 1, pages: [{ id: "p", name: "P", background: "#000" }], tokens: [], elements: [layer] });

  it("round-trips a new layer through the validator", () => {
    const layer = newLayer("React", "p", null, 0, 0);
    expect(layer.code).toBe(reactStarter);
    expect(layer.effects).toEqual([]);
    expect(readDocument(doc({ ...layer, css: ".a{}" })).elements[0].kind).toBe("React");
  });

  it("rejects code on other kinds and a React layer with no code", () => {
    const rect = newLayer("Rectangle", "p", null, 0, 0);
    expect(() => readDocument(doc({ ...rect, code: "x" }))).toThrow();
    const { code: _, ...bare } = newLayer("React", "p", null, 0, 0);
    expect(() => readDocument(doc(bare))).toThrow();
  });
});
