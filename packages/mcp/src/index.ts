#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createTersePromptMcpServer } from "./server.js";

async function main(): Promise<void> {
  const server = createTersePromptMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  const message = err instanceof Error ? err.stack ?? err.message : String(err);
  process.stderr.write(`[terseprompt-mcp] Fatal startup error: ${message}\n`);
  process.exit(1);
});
