import { SITE } from "@/lib/links";

export const DOCS_MCP_URL = `${SITE}/mcp`;

export const DOCS_MCP_INFO = {
  name: "sh.carbonhq/docs",
  version: "1.0.0",
  title: "Carbon Docs",
  description: "Find and read the public Carbon documentation.",
  websiteUrl: `${SITE}/docs`,
};

export const DOCS_MCP_CAPABILITIES = { tools: { listChanged: false } };

export const MCP_SERVER_CARD_TYPE = "application/mcp-server-card+json";
export const MCP_DISCOVERY_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Cache-Control": "public, max-age=300",
};
