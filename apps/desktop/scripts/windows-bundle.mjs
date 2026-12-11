import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export function bundleConfig(files) {
  const resources = {
    "../target/cli/release/carbon.exe": "bin/carbon.exe",
    "target/release/carbon-serve.exe": "bin/carbon-serve.exe",
  };
  for (const name of ["carbon-helper.exe", "libcef.dll", "chrome_elf.dll", "v8_context_snapshot.bin", "icudtl.dat", "resources.pak", "locales/en-US.pak"]) {
    if (!files.includes(name)) throw new Error(`Missing Chromium runtime file ${name}`);
  }
  for (const name of files) {
    if (/^locales\/[^/]+\.pak$/i.test(name)
      || /^(carbon-helper\.exe|libcef\.dll|chrome_elf\.dll|d3dcompiler_47\.dll|dx(il|compiler)\.dll|lib(EGL|GLESv2)\.dll|vk_swiftshader(_icd\.json|\.dll)|vulkan-1\.dll|icudtl\.dat|[^/]+\.(pak|bin))$/i.test(name)) {
      resources[`target/release/${name}`] = name;
    }
  }
  return { bundle: { resources, createUpdaterArtifacts: false } };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const release = "src-tauri/target/release";
  const config = bundleConfig([
    ...readdirSync(release),
    ...readdirSync(join(release, "locales")).map(name => `locales/${name}`),
  ]);
  for (const resource of Object.keys(config.bundle.resources)) {
    if (!existsSync(join("src-tauri", resource))) throw new Error(`Missing ${resource}`);
  }
  writeFileSync("src-tauri/target/windows-bundle.json", JSON.stringify(config, null, 2));
}
