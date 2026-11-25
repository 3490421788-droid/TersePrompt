import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  buildContextSummary,
  TersePromptEngine,
  type AnalyzeResult,
  type LLMProvider,
  type RefineResult,
  type ScanOptions,
} from "@terseprompt/core";
import { z } from "zod";
import { ProjectContextCache } from "./cache.js";

export interface CreateServerOptions {
  provider?: LLMProvider;
  cacheTtlMs?: number;
}

function formatAnalyzeToolOutput(
  result: AnalyzeResult,
  contextSummary: string,
): string {
  const payload = {
    needsClarification: result.needsClarification,
    ambiguityScore: result.ambiguityScore,
    detectedIntent: result.detectedIntent,
    reasoning: result.reasoning,
    suggestedTargetFiles: result.suggestedTargetFiles,
    questions: result.questions,
    contextSummary,
    nextStep: result.needsClarification
      ? "Ask the user these clarification questions (or confirm recommended defaults), then call `refine_prompt` with the `clarifications` map."
      : "Input is already clear. Call `refine_prompt` directly without clarifications.",
  };

  return JSON.stringify(payload, null, 2);
}

function formatRefineToolOutput(result: RefineResult): string {
  const lines: string[] = [
    result.refinedPrompt,
    "",
    "---",
    `Context: ${result.contextSummary}`,
    `Tokens (est.): raw=${result.estimatedTokens.rawInput}, context=${result.estimatedTokens.projectContext}, refined=${result.estimatedTokens.refinedPrompt}`,
  ];

  if (!result.validation.valid) {
    lines.push(
      `Validation warnings: ${result.validation.violations.map((v) => v.code).join(", ")}`,
    );
  }

  return lines.join("\n");
}

function buildScanOptions(args: { maxDepth?: number; maxFiles?: number }): ScanOptions {
  const opts: ScanOptions = {};
  if (args.maxDepth !== undefined) opts.maxDepth = args.maxDepth;
  if (args.maxFiles !== undefined) opts.maxFiles = args.maxFiles;
  return opts;
}

export function createTersePromptMcpServer(
  options: CreateServerOptions = {},
): McpServer {
  const server = new McpServer({
    name: "terseprompt",
    version: "0.1.0",
  });

  const cache = new ProjectContextCache(options.cacheTtlMs);
  const getEngine = () =>
    new TersePromptEngine({
      provider: options.provider,
    });

  server.registerTool(
    "analyze_intent",
    {
      title: "Analyze Intent & Ambiguity",
      description:
        "Inspect a raw user coding request against the local workspace context, assess ambiguity, and return up to 3 concise clarification questions with options and recommended defaults (or confirm that the request is ready for direct refinement).",
      inputSchema: {
        rawPrompt: z
          .string()
          .min(1)
          .describe("The user's raw or colloquial coding request."),
        workspacePath: z
          .string()
          .optional()
          .describe(
            "Target project root directory path. Defaults to the current working directory.",
          ),
        maxDepth: z
          .number()
          .int()
          .min(0)
          .max(10)
          .optional()
          .describe("Optional maximum directory tree depth when scanning the workspace."),
        maxFiles: z
          .number()
          .int()
          .min(10)
          .max(500)
          .optional()
          .describe("Optional maximum number of files included in the scanned project tree."),
      },
    },
    async (args) => {
      try {
        const workspace = args.workspacePath?.trim() || process.cwd();
        const projectContext = await cache.getOrScan(workspace, buildScanOptions(args));
        const analysis = await getEngine().analyzePrompt(args.rawPrompt, projectContext);
        const contextSummary = buildContextSummary(projectContext);

        return {
          content: [
            {
              type: "text" as const,
              text: formatAnalyzeToolOutput(analysis, contextSummary),
            },
          ],
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: `analyze_intent failed: ${message}`,
            },
          ],
        };
      }
    },
  );

  server.registerTool(
    "refine_prompt",
    {
      title: "Refine Prompt",
      description:
        "Compile the user's raw request, scanned workspace context, and optional clarification answers into a terse, structured XML engineering prompt (<task>, <target_files>, <constraints>, <acceptance_criteria>) ready for a Coding Agent.",
      inputSchema: {
        rawPrompt: z
          .string()
          .min(1)
          .describe("The user's original coding request."),
        workspacePath: z
          .string()
          .optional()
          .describe(
            "Target project root directory path. Defaults to the current working directory.",
          ),
        clarifications: z
          .record(z.string(), z.string())
          .optional()
          .describe(
            "Optional key-value map of clarification question IDs (or question text) to the user's chosen answers.",
          ),
        maxDepth: z
          .number()
          .int()
          .min(0)
          .max(10)
          .optional()
          .describe("Optional maximum directory tree depth when scanning the workspace."),
        maxFiles: z
          .number()
          .int()
          .min(10)
          .max(500)
          .optional()
          .describe("Optional maximum number of files included in the scanned project tree."),
      },
    },
    async (args) => {
      try {
        const workspace = args.workspacePath?.trim() || process.cwd();
        const projectContext = await cache.getOrScan(workspace, buildScanOptions(args));
        const refined = await getEngine().refinePrompt(
          args.rawPrompt,
          projectContext,
          args.clarifications,
        );

        return {
          content: [
            {
              type: "text" as const,
              text: formatRefineToolOutput(refined),
            },
          ],
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        return {
          isError: true,
          content: [
            {
              type: "text" as const,
              text: `refine_prompt failed: ${message}`,
            },
          ],
        };
      }
    },
  );

  return server;
}
