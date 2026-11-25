import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { parseJsonResponse, type LLMProvider } from "@terseprompt/core";
import { describe, expect, it } from "vitest";
import { createTersePromptMcpServer } from "../src/server.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..", "..");

function createStubProvider(): LLMProvider {
  return {
    async complete(req) {
      const system = req.messages[0]?.content ?? "";
      if (system.includes("Stage-1 Analyzer")) {
        return {
          content: JSON.stringify({
            needsClarification: true,
            ambiguityScore: 0.7,
            reasoning: "未明确缓存开关的配置方式与默认行为。",
            detectedIntent: "为 MCP Server 上下文缓存增加开关",
            suggestedTargetFiles: ["packages/mcp/src/cache.ts", "packages/mcp/src/server.ts"],
            questions: [
              {
                id: "q1",
                dimension: "tech_choice",
                question: "缓存开关通过什么方式配置？",
                options: [
                  { id: "A", label: "环境变量 TERSEPROMPT_CACHE_TTL_MS=0", recommended: true },
                  { id: "B", label: "Tool 参数 disableCache: boolean", recommended: false },
                ],
                defaultOption: "A",
              },
            ],
          }),
        };
      }

      return {
        content: `<task>
为 packages/mcp 的上下文缓存增加可配置的关闭开关，支持通过环境变量禁用缓存。
</task>

<target_files>
- packages/mcp/src/cache.ts
- packages/mcp/src/server.ts
</target_files>

<constraints>
- 默认保持 30 秒 TTL 行为不变；当 TERSEPROMPT_CACHE_TTL_MS=0 时每次调用实时扫描。
- 不修改 analyze_intent 和 refine_prompt 的既有必填参数契约。
</constraints>

<acceptance_criteria>
- 运行 \`pnpm -r build\` 与 \`pnpm test\` 全部通过。
</acceptance_criteria>`,
      };
    },
    async completeJson<T>(req) {
      const res = await this.complete(req);
      return parseJsonResponse<T>(res.content, req.validate);
    },
  };
}

describe("@terseprompt/mcp server tools", () => {
  it("lists and executes analyze_intent and refine_prompt end-to-end", async () => {
    const server = createTersePromptMcpServer({
      provider: createStubProvider(),
      cacheTtlMs: 10_000,
    });
    const client = new Client({ name: "vitest-mcp-client", version: "0.1.0" });

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([
      server.connect(serverTransport),
      client.connect(clientTransport),
    ]);

    try {
      const toolsRes = await client.listTools();
      const toolNames = toolsRes.tools.map((t) => t.name);
      expect(toolNames).toEqual(expect.arrayContaining(["analyze_intent", "refine_prompt"]));

      const analyzeRes = await client.callTool({
        name: "analyze_intent",
        arguments: {
          rawPrompt: "给 MCP Server 加个缓存开关",
          workspacePath: repoRoot,
        },
      });
      expect(analyzeRes.isError).toBeFalsy();
      const analyzeText =
        (analyzeRes.content as Array<{ type: string; text: string }>)[0]?.text ?? "";
      const analyzeJson = JSON.parse(analyzeText) as {
        needsClarification: boolean;
        questions: Array<{ id: string }>;
        suggestedTargetFiles: string[];
      };
      expect(analyzeJson.needsClarification).toBe(true);
      expect(analyzeJson.questions).toHaveLength(1);
      expect(analyzeJson.suggestedTargetFiles).toContain("packages/mcp/src/cache.ts");

      const refineRes = await client.callTool({
        name: "refine_prompt",
        arguments: {
          rawPrompt: "给 MCP Server 加个缓存开关",
          workspacePath: repoRoot,
          clarifications: { q1: "A: 环境变量 TERSEPROMPT_CACHE_TTL_MS=0" },
        },
      });
      expect(refineRes.isError).toBeFalsy();
      const refineText =
        (refineRes.content as Array<{ type: string; text: string }>)[0]?.text ?? "";
      expect(refineText).toContain("<task>");
      expect(refineText).toContain("<acceptance_criteria>");
      expect(refineText).toContain("packages/mcp/src/cache.ts");
    } finally {
      await client.close();
      await server.close();
    }
  });
});
