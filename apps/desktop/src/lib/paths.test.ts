import { describe, expect, it } from "vitest";
import { isAbsolutePath, pathBasename } from "./paths";

describe("machine paths", () => {
  it.each([String.raw`C:\work\été.ts`, "D:/work/été.ts", String.raw`\\nas\share\été.ts`, "/work/été.ts"])
    ("reads paths from either machine: %s", (path) => {
      expect(isAbsolutePath(path)).toBe(true);
      expect(pathBasename(path)).toBe("été.ts");
    });

  it("reads the basename of a remote Windows key", () => {
    const path = String.raw`C:\work\été.ts`;
    expect(pathBasename(`carbon://pc/${encodeURIComponent(path)}`)).toBe("été.ts");
    expect(isAbsolutePath("C:relative.ts")).toBe(false);
    expect(isAbsolutePath("https://example.com/file.ts")).toBe(false);
  });
});
