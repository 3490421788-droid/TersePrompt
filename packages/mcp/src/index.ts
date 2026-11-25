#!/usr/bin/env node
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createTersePromptMcpServer } from "./server.js";

function loadFallbackDotEnv(): void {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [process.cwd(), path.resolve(dir, "..", "..", "..")];
  for (const baseDir of candidates) {
    const envPath = path.join(baseDir, ".env");
    if (!existsSync(envPath)) continue;
    try {
      const content = readFileSync(envPath, "utf8");
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        const eqIdx = line.indexOf("=");
        if (eqIdx <= 0) continue;
        const key = line.slice(0, eqIdx).trim().replace(/^export\s+/, "");
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
        let value = line.slice(eqIdx + 1).trim();
        if (
          (value.startsWith('"') && value.endsWith('"')) ||
          (value.startsWith("'") && value.endsWith("'"))
        ) {
          value = value.slice(1, -1);
        }
        if (process.env[key] === undefined || process.env[key] === "") {
          process.env[key] = value;
        }
      }
      return;
    } catch {
      continue;
    }
  }
}

async function main(): Promise<void> {
  loadFallbackDotEnv();
  const server = createTersePromptMcpServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

main().catch((err) => {
  const message = err instanceof Error ? err.stack ?? err.message : String(err);
  process.stderr.write(`[terseprompt-mcp] Fatal startup error: ${message}\n`);
  process.exit(1);
});
