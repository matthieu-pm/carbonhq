import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile, access, rename, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const cli = process.env.CANVAS_TEST_CLI ?? fileURLToPath(new URL("../../cli/target/debug/carbon", import.meta.url));
const server = process.env.CANVAS_TEST_SERVER ?? fileURLToPath(new URL("../src-tauri/target/debug/carbon-serve", import.meta.url));
const home = await realpath(await mkdtemp(path.join(tmpdir(), "canvas-generation-")));
const project = path.join(home, "project");
const bin = path.join(home, "bin");
const sessionId = "760e6247-a67d-4493-beb0-848ab177998a";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
await Promise.all([mkdir(project), mkdir(bin), mkdir(path.join(home, "sessions"))]);
await writeFile(path.join(home, "probe-mode"), "ready");
await writeFile(path.join(bin, "codex"), `#!/bin/sh
mode=$(cat "$CARBON_HOME/probe-mode")
case "$*" in
  --help) echo app-server;;
  'features list')
    case "$mode" in
      feature-off) echo 'image_generation stable false';;
      probe-error) exit 17;;
      *) echo 'image_generation stable true';;
    esac;;
  'login status')
    case "$mode" in
      logged-out) echo 'Not logged in' >&2; exit 1;;
      api-key) echo 'Logged in using an API key';;
      *) echo 'Logged in using ChatGPT';;
    esac;;
  *) echo 'Fixture refuses model calls' >&2; exit 71;;
esac
`, { mode: 0o755 });
const session = { sessionId, harness: "codex", cwd: project, projectPath: project, title: "Fixture", model: "gpt-6.2-sol", created: new Date().toISOString(), modified: new Date().toISOString(), archived: false, pinned: false };
await writeFile(path.join(home, "sessions/index.json"), JSON.stringify([session, { ...session, sessionId: "unverified" }]));
if (process.env.CANVAS_TEST_CHROMIUM) await symlink(process.env.CANVAS_TEST_CHROMIUM, path.join(home, "chromium"), "dir");
const env = { ...process.env, PATH: bin + path.delimiter + process.env.PATH, CARBON_HOME: home, CARBON_ENDPOINT: path.join(home, "carbon.sock"), CARBON_NO_ANALYTICS: "1" };
delete env.CARBON_SESSION_ID;
const child = spawn(server, ["--port", "0"], { env, stdio: "ignore" });
let ws;
let canvas;
function run(args, error) {
  const result = spawnSync(cli, ["canvas", "--project", project, ...(canvas ? ["--canvas", canvas] : []), ...args], { env, encoding: "utf8", timeout: 60000 });
  if (error) { assert.notEqual(result.status, 0); assert.match(result.stderr, error); return; }
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}
const pending = new Map();
let nextId = 0;
async function invoke(cmd, args) {
  const id = ++nextId;
  return new Promise((resolve, reject) => { pending.set(id, { resolve, reject }); ws.send(JSON.stringify({ id, cmd, args })); });
}
try {
  for (let n = 0; ; n++) {
    try { await access(env.CARBON_ENDPOINT); break; } catch (err) { if (n > 200 || child.exitCode !== null) throw err; await delay(50); }
  }
  run(["attach"]);
  canvas = run(["create"]).name;
  const port = (await readFile(path.join(home, "serve-port"), "utf8")).split("\n")[0];
  const token = (await readFile(path.join(home, "serve-token"), "utf8")).trim();
  ws = new WebSocket(`ws://127.0.0.1:${port}`);
  await new Promise((resolve, reject) => {
    ws.onopen = () => ws.send(JSON.stringify({ v: 1, token }));
    ws.onerror = reject;
    ws.onmessage = ({ data }) => { const frame = JSON.parse(data); frame.err ? reject(Error(frame.err)) : resolve(); };
  });
  ws.onmessage = ({ data }) => { const frame = JSON.parse(data); const call = pending.get(frame.id); if (!call) return; pending.delete(frame.id); frame.err ? call.reject(Error(frame.err)) : call.resolve(frame.ok); };
  const args = { sessionId, project, folder: "", canvas, prompt: "Fixture image", harness: "codex", acceptPlanUsage: true, layer: null, fill: null };
  run(["generate", "Fixture image"], /billing source/);
  await assert.rejects(invoke("canvas_generation_prompt", args), /unknown command/);
  await assert.rejects(invoke("canvas_generate_image", { ...args, acceptPlanUsage: false }), /Acknowledge/);
  await assert.rejects(invoke("canvas_generate_image", args), /image-only operation/);
  await assert.rejects(invoke("canvas_generate_image", { ...args, sessionId: "fresh-conversation" }), /image-only operation/);
  await assert.rejects(invoke("canvas_generate_image", { ...args, sessionId: "fresh-other-agent", harness: "claude_code" }), /billing source are not verified/);
  for (const [mode, error] of [["feature-off", /disabled/], ["probe-error", /report its features/], ["logged-out", /logged out/], ["api-key", /subscription login/]]) {
    await writeFile(path.join(home, "probe-mode"), mode);
    await assert.rejects(invoke("canvas_generate_image", args), error);
  }
  await writeFile(path.join(home, "probe-mode"), "ready");
  assert.equal(run(["read"]).data.elements.length, 0, "Rejected generation must not save an image");
  await assert.rejects(access(path.join(project, ".carbon")), { code: "ENOENT" });
  const placement = { project, folder: "", canvas, page: "page-1", image: png.toString("base64"), layer: null, fill: null };
  await assert.rejects(invoke("canvas_place_generated_png", { ...placement, layer: "missing", fill: "missing" }), /target layer/);
  const receipt = await invoke("canvas_place_generated_png", placement);
  assert.equal(receipt.status, "saved");
  assert.equal(receipt.saved, true);
  assert(receipt.path.startsWith(".carbon/canvas-media/"));
  assert.deepEqual(await readFile(path.join(project, receipt.path)), png);
  const placed = receipt.data.id;
  let saved = run(["read"]).data.elements.find(v => v.id === placed);
  assert.equal(saved.effects[0].fields.type, "Image");
  assert.equal(saved.effects[0].fields.image, "data:image/png;base64," + png.toString("base64"));
  const fill = saved.effects[0].id;
  const fillReceipt = await invoke("canvas_place_generated_png", { ...placement, layer: placed, fill });
  assert.equal(fillReceipt.saved, true);
  assert.deepEqual(await readFile(path.join(project, fillReceipt.path)), png);
  saved = run(["read"]).data.elements.find(v => v.id === placed);
  assert.equal(saved.effects[0].fields.image, "data:image/png;base64," + png.toString("base64"));
  const outside = path.join(home, "outside");
  await mkdir(outside);
  const before = run(["read"]);
  await rename(path.join(project, ".carbon"), path.join(home, "saved-carbon"));
  await symlink(outside, path.join(project, ".carbon"), "dir");
  await assert.rejects(invoke("canvas_place_generated_png", placement), /media directory/);
  assert.deepEqual(await readdir(outside), []);
  assert.deepEqual(run(["read"]), before);
  await rm(path.join(project, ".carbon"));
  await rename(path.join(home, "saved-carbon"), path.join(project, ".carbon"));
  await rename(path.join(project, ".carbon/canvas-media"), path.join(home, "saved-media"));
  await symlink(outside, path.join(project, ".carbon/canvas-media"), "dir");
  await assert.rejects(invoke("canvas_place_generated_png", placement), /media directory/);
  assert.deepEqual(await readdir(outside), []);
  assert.deepEqual(run(["read"]), before);
  console.log("PASS: unsupported generation starts no agent; fresh-chat availability; distinct probe errors; Carbon-owned file/layer/fill placement; symlink confinement; no model calls");
} finally {
  ws?.close();
  child.kill("SIGTERM");
  await new Promise(resolve => child.exitCode !== null ? resolve() : child.once("exit", resolve));
  await rm(home, { recursive: true, force: true });
}
