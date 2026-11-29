import { expect, it } from "vitest";
import { exportCode, fillImage } from "./codeExport";

it("exports a React module verbatim without measuring its content", () => {
  const code = "export default function App() { return <b>Hello</b>; }";
  expect(exportCode({}, { kind: "React", code }, {}, null).jsx).toBe(code);
});

it("extracts the selected image even when that fill is disabled", () => {
  const fill = (id, enabled, bytes) => ({ id, enabled, kind: "Fill", fields: {
    type: "Image", image: "data:image/png;base64," + bytes,
  } });
  const layer = { effects: [fill("a", false, "AQ=="), fill("b", true, "Ag==")] };
  expect(fillImage(layer).base64).toBe("Ag==");
  expect(fillImage(layer, "a").base64).toBe("AQ==");
  expect(() => fillImage(layer, "missing")).toThrow();
});
