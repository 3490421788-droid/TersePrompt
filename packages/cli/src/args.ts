import { parseArgs } from "node:util";
import type { PromptMode } from "@terseprompt/core";

export interface CliOptions {
  rawPrompt: string;
  cwd: string;
  mode: PromptMode;
  dryRun: boolean;
  skipClarify: boolean;
  yes: boolean;
  json: boolean;
  help: boolean;
  version: boolean;
  maxDepth?: number;
  maxFiles?: number;
}

function parseOptionalPositiveInt(
  value: string | undefined,
  flagName: string,
  min = 0,
): number | undefined {
  if (value === undefined) return undefined;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < min) {
    throw new Error(`Invalid value for ${flagName}: "${value}" (expected integer >= ${min})`);
  }
  return parsed;
}

function parsePromptMode(value: string | undefined): PromptMode {
  if (value === undefined) return "coding";
  const normalized = value.trim().toLowerCase();
  if (normalized === "coding" || normalized === "general") {
    return normalized;
  }
  throw new Error(
    `Invalid value for --mode: "${value}" (expected "coding" or "general")`,
  );
}

export function parseCliArgs(argv: string[]): CliOptions {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      cwd: { type: "string", short: "C" },
      mode: { type: "string", short: "m" },
      "dry-run": { type: "boolean", default: false },
      "skip-clarify": { type: "boolean", default: false },
      yes: { type: "boolean", short: "y", default: false },
      json: { type: "boolean", default: false },
      "max-depth": { type: "string" },
      "max-files": { type: "string" },
      help: { type: "boolean", short: "h", default: false },
      version: { type: "boolean", short: "v", default: false },
    },
  });

  return {
    rawPrompt: positionals.join(" ").trim(),
    cwd: values.cwd?.trim() || process.cwd(),
    mode: parsePromptMode(values.mode),
    dryRun: Boolean(values["dry-run"]),
    skipClarify: Boolean(values["skip-clarify"]),
    yes: Boolean(values.yes),
    json: Boolean(values.json),
    help: Boolean(values.help),
    version: Boolean(values.version),
    maxDepth: parseOptionalPositiveInt(values["max-depth"], "--max-depth", 0),
    maxFiles: parseOptionalPositiveInt(values["max-files"], "--max-files", 1),
  };
}

export const CLI_HELP_TEXT = `TersePrompt CLI (tprompt) - Context-aware prompt refinement engine

Usage:
  tprompt "<raw prompt>" [options]
  pnpm cli "<raw prompt>" --cwd ./ [--dry-run]
  pnpm cli "我想安全清理 C 盘空间" --mode general

Options:
  -m, --mode <mode>     Prompt refinement mode: coding | general (default: coding)
  -C, --cwd <path>      Target workspace directory (coding mode only, default: current directory)
      --dry-run         Preview context snapshot & token estimate without calling LLM
      --skip-clarify    Skip Stage-1 ambiguity questions and go directly to refinement
  -y, --yes             Auto-accept recommended defaults for clarification questions
      --max-depth <n>   Maximum directory scan depth (default: 5)
      --max-files <n>   Maximum files included in directory tree (default: 120)
      --json            Output machine-readable JSON
  -h, --help            Show this help message
  -v, --version         Show version

Environment Variables (required unless --dry-run or local Ollama):
  TERSEPROMPT_API_KEY   API key for OpenAI-compatible provider
  TERSEPROMPT_BASE_URL  Base URL (default: https://api.openai.com/v1)
  TERSEPROMPT_MODEL     Model name (default: gpt-4o-mini)
`;
