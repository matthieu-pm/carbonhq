import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile, access } from "node:fs/promises";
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
await writeFile(path.join(bin, "codex"), `#!/bin/sh
case "$*" in
  --help) echo app-server;;
  'features list') echo 'image_generation stable true';;
  'login status') echo 'Logged in using ChatGPT';;
  *) echo 'Fixture refuses model calls' >&2; exit 71;;
esac
`, { mode: 0o755 });
const session = { sessionId, harness: "codex", cwd: project, projectPath: project, title: "Fixture", model: "gpt-6.2-sol", created: new Date().toISOString(), modified: new Date().toISOString(), archived: false, pinned: false };
await writeFile(path.join(home, "sessions/index.json"), JSON.stringify([session, { ...session, sessionId: "unverified" }]));
const envelope = payload => ({ id: crypto.randomUUID(), sessionId, harness: "codex", seq: 1, ts: new Date().toISOString(), payload });
const history = [
  envelope({ type: "turn_started" }),
  envelope({ type: "tool_call_started", callId: "proof", name: "image_generation", toolType: "other", input: {} }),
  envelope({ type: "tool_call_completed", callId: "proof", result: { text: "", isError: false, images: [{ path: path.join(project, "proof.png"), mimeType: "image/png" }] } }),
];
await writeFile(path.join(home, `sessions/${sessionId}.jsonl`), history.map(v => JSON.stringify(v)).join("\n") + "\n");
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
  const args = { sessionId, project, folder: "", canvas, prompt: "Fixture image", layer: null, fill: null };
  run(["generate", "Fixture image"], /plan allowance/);
  await assert.rejects(invoke("canvas_generation_prompt", { ...args, sessionId: "missing" }), /conversation/);
  await assert.rejects(invoke("canvas_generation_prompt", { ...args, sessionId: "unverified" }), /not verified/);
  await assert.rejects(invoke("canvas_generation_prompt", { ...args, layer: "missing", fill: "missing" }), /target layer/);
  const prepare = await invoke("canvas_generation_prompt", args);
  assert.equal(run(["read"]).data.elements.length, 0, "Preparing a request must not save an image");
  const target = JSON.parse(prepare.match(/canvas media at (".*?") \(create/)[1]);
  assert(target.startsWith(path.join(project, ".carbon/canvas-media/")));
  await mkdir(path.dirname(target), { recursive: true });
  await writeFile(target, png);
  const placed = run(["layer", "media", "page-1", path.relative(project, target)]).data.id;
  let saved = run(["read"]).data.elements.find(v => v.id === placed);
  assert.equal(saved.effects[0].fields.type, "Image");
  assert.equal(saved.effects[0].fields.image, "data:image/png;base64," + png.toString("base64"));
  assert.deepEqual(await readFile(target), png);
  const fill = saved.effects[0].id;
  await assert.rejects(invoke("canvas_generation_prompt", { ...args, layer: placed, fill: "missing" }), /existing fill/);
  const fillRequest = await invoke("canvas_generation_prompt", { ...args, layer: placed, fill });
  assert(fillRequest.includes("effect image"));
  run(["effect", "image", placed, fill, path.relative(project, target)]);
  saved = run(["read"]).data.elements.find(v => v.id === placed);
  assert.equal(saved.effects[0].fields.image, "data:image/png;base64," + png.toString("base64"));
  console.log("PASS: fixture capability, request guards, no save on prepare, project media, saved layer and fill; no model calls");
} finally {
  ws?.close();
  child.kill("SIGTERM");
  await new Promise(resolve => child.exitCode !== null ? resolve() : child.once("exit", resolve));
  await rm(home, { recursive: true, force: true });
}
