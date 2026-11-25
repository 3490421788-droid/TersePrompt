#!/usr/bin/env node
/**
 * MCP STDIO Smoke Test for @terseprompt/mcp
 *
 * Spawns `packages/mcp/dist/index.js` over STDIO, completes the MCP JSON-RPC
 * handshake (`initialize` -> `notifications/initialized`), calls `tools/list`,
 * and asserts `analyze_intent` and `refine_prompt` are exposed with valid schemas.
 */

import { spawn } from "node:child_process";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");
const serverEntry = path.join(repoRoot, "packages", "mcp", "dist", "index.js");

const TIMEOUT_MS = 10_000;

function runSmokeTest() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [serverEntry], {
      cwd: repoRoot,
      stdio: ["pipe", "pipe", "pipe"],
    });

    let stdoutBuffer = "";
    let stderrBuffer = "";
    const pending = new Map();

    const timer = setTimeout(() => {
      child.kill();
      reject(
        new Error(
          `MCP smoke test timed out after ${TIMEOUT_MS}ms.\nstderr: ${stderrBuffer}`,
        ),
      );
    }, TIMEOUT_MS);

    function send(payload) {
      child.stdin.write(`${JSON.stringify(payload)}\n`);
    }

    function sendRequest(id, method, params) {
      return new Promise((res, rej) => {
        pending.set(id, { res, rej });
        send({ jsonrpc: "2.0", id, method, params });
      });
    }

    child.stderr.on("data", (chunk) => {
      stderrBuffer += chunk.toString("utf8");
    });

    child.stdout.on("data", (chunk) => {
      stdoutBuffer += chunk.toString("utf8");
      let nlIdx;
      while ((nlIdx = stdoutBuffer.indexOf("\n")) !== -1) {
        const line = stdoutBuffer.slice(0, nlIdx).trim();
        stdoutBuffer = stdoutBuffer.slice(nlIdx + 1);
        if (!line) continue;

        let msg;
        try {
          msg = JSON.parse(line);
        } catch (err) {
          clearTimeout(timer);
          child.kill();
          reject(new Error(`Invalid JSON-RPC frame on stdout: ${line}`));
          return;
        }

        if (msg.id !== undefined && pending.has(msg.id)) {
          const handler = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error) {
            handler.rej(new Error(`RPC error ${msg.error.code}: ${msg.error.message}`));
          } else {
            handler.res(msg.result);
          }
        }
      }
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on("exit", (code) => {
      if (pending.size > 0) {
        clearTimeout(timer);
        reject(
          new Error(
            `MCP server exited unexpectedly (code=${code}) while awaiting responses.\nstderr: ${stderrBuffer}`,
          ),
        );
      }
    });

    (async () => {
      try {
        const initResult = await sendRequest(1, "initialize", {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "terseprompt-smoke-test", version: "0.1.0" },
        });

        assert.equal(initResult.serverInfo?.name, "terseprompt");
        assert.ok(initResult.capabilities?.tools, "Server must advertise tools capability");

        send({ jsonrpc: "2.0", method: "notifications/initialized" });

        const listResult = await sendRequest(2, "tools/list", {});
        assert.ok(Array.isArray(listResult.tools), "tools/list must return a tools array");

        const byName = new Map(listResult.tools.map((t) => [t.name, t]));
        assert.ok(byName.has("analyze_intent"), "Missing tool: analyze_intent");
        assert.ok(byName.has("refine_prompt"), "Missing tool: refine_prompt");

        const analyzeTool = byName.get("analyze_intent");
        assert.equal(analyzeTool.inputSchema?.type, "object");
        assert.ok(analyzeTool.inputSchema?.properties?.rawPrompt, "analyze_intent missing rawPrompt");
        assert.ok(
          analyzeTool.inputSchema?.properties?.workspacePath,
          "analyze_intent missing workspacePath",
        );
        assert.ok(
          analyzeTool.inputSchema?.required?.includes("rawPrompt"),
          "analyze_intent must require rawPrompt",
        );

        const refineTool = byName.get("refine_prompt");
        assert.equal(refineTool.inputSchema?.type, "object");
        assert.ok(refineTool.inputSchema?.properties?.rawPrompt, "refine_prompt missing rawPrompt");
        assert.ok(
          refineTool.inputSchema?.properties?.workspacePath,
          "refine_prompt missing workspacePath",
        );
        assert.ok(
          refineTool.inputSchema?.properties?.clarifications,
          "refine_prompt missing clarifications",
        );
        assert.ok(
          refineTool.inputSchema?.required?.includes("rawPrompt"),
          "refine_prompt must require rawPrompt",
        );

        clearTimeout(timer);
        child.kill();
        resolve({
          serverInfo: initResult.serverInfo,
          tools: listResult.tools.map((t) => ({
            name: t.name,
            required: t.inputSchema?.required ?? [],
            properties: Object.keys(t.inputSchema?.properties ?? {}),
          })),
        });
      } catch (err) {
        clearTimeout(timer);
        child.kill();
        reject(err);
      }
    })();
  });
}

runSmokeTest()
  .then((summary) => {
    console.log("MCP STDIO smoke test PASSED:");
    console.log(JSON.stringify(summary, null, 2));
  })
  .catch((err) => {
    console.error("MCP STDIO smoke test FAILED:", err instanceof Error ? err.message : err);
    process.exit(1);
  });
