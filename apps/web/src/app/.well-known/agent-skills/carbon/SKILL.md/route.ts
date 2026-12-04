import { readFile } from "node:fs/promises";
import path from "node:path";

export const dynamic = "force-static";

export async function GET() {
  const skill = await readFile(path.resolve("../cli/skill/SKILL.md"), "utf8");

  return new Response(skill, {
    headers: {
      "Content-Type": 'text/markdown; charset=utf-8; profile="urn:air:agent-skills"',
      "Access-Control-Allow-Origin": "*",
    },
  });
}
