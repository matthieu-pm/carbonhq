import { describe, expect, it } from "vitest";

import { isAtomSession } from "./types";

const id = "01a2485b-e7bc-7623-9b50-40e739b2304f";

describe("isAtomSession", () => {
  it("knows This Mac's Atoms by their root", () => {
    expect(isAtomSession({ projectPath: `/Users/a/.carbon/atoms/${id}` }, "/Users/a/.carbon/atoms")).toBe(true);
  });

  it("knows another server's Atoms by their folder's shape", () => {
    expect(isAtomSession({ projectPath: `/home/b/.carbon/atoms/${id}` }, "/Users/a/.carbon/atoms")).toBe(true);
  });

  it("leaves an ordinary project alone", () => {
    expect(isAtomSession({ projectPath: "/Users/a/code/atoms" }, "/Users/a/.carbon/atoms")).toBe(false);
    expect(isAtomSession({ projectPath: "/Users/a/code/atoms/not-an-id" }, null)).toBe(false);
  });
});
