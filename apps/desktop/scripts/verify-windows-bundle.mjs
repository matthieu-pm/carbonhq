import assert from "node:assert/strict";
import test from "node:test";
import { bundleConfig } from "./windows-bundle.mjs";

const runtime = ["carbon-helper.exe", "libcef.dll", "chrome_elf.dll", "v8_context_snapshot.bin", "icudtl.dat", "resources.pak", "locales/en-US.pak"];

test("bundle includes Chromium and places the CLI outside the GUI executable directory", () => {
  const files = [...runtime, "locales/fr.pak"];
  const { bundle } = bundleConfig([...files, "carbon.exe", "ade_lib.dll", "private.pdb", "other.exe"]);
  assert.deepEqual(Object.values(bundle.resources), ["bin/carbon.exe", "bin/carbon-serve.exe", ...files]);
  assert.equal(bundle.createUpdaterArtifacts, false);
});

test("incomplete browser installs fail before bundling", () => {
  for (const file of runtime) assert.throws(() => bundleConfig(runtime.filter(name => name !== file)), /Missing/);
});
