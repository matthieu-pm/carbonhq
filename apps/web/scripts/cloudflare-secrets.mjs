#!/usr/bin/env node
// Stores the site's secrets on the carbon-web worker. Run once, and again when
// one changes; deploys keep them. Values come from the environment and go to
// wrangler on stdin, so none lands on a command line or in a file:
//
//   carbon secret command --purpose "Store the site's Resend secrets on Cloudflare" \
//     --field RESEND_API_KEY --field RESEND_NEWSLETTER_SEGMENT_ID \
//     --field RESEND_WELCOME_TEMPLATE_ID -- node apps/web/scripts/cloudflare-secrets.mjs

import { spawnSync } from "node:child_process";
import path from "node:path";

const NAMES = ["RESEND_API_KEY", "RESEND_NEWSLETTER_SEGMENT_ID", "RESEND_WELCOME_TEMPLATE_ID"];

const missing = NAMES.filter((name) => !process.env[name]);
if (missing.length) {
  console.error(`Missing from the environment: ${missing.join(", ")}`);
  process.exit(1);
}

const web = path.resolve(import.meta.dirname, "..");
const result = spawnSync(path.join(web, "node_modules/.bin/wrangler"), ["secret", "bulk"], {
  cwd: web,
  input: JSON.stringify(Object.fromEntries(NAMES.map((name) => [name, process.env[name]]))),
  stdio: ["pipe", "inherit", "inherit"],
});
process.exit(result.status ?? 1);
