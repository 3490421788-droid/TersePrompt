#!/usr/bin/env node
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin, stdout, stderr } from "node:process";
import { fileURLToPath } from "node:url";
import {
  analyzePrompt,
  buildAnalyzeMessages,
  buildContextSummary,
  estimateTokens,
  findRelevantFiles,
  formatProjectContextForPrompt,
  refinePrompt,
  scanProject,
  type ClarificationAnswers,
  type ClarificationQuestion,
  type ProjectContext,
  type ScanOptions,
} from "@terseprompt/core";
import { CLI_HELP_TEXT, parseCliArgs, type CliOptions } from "./args.js";
import { loadEnvFiles } from "./env.js";

const CLI_VERSION = "0.1.0";
const CLI_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT_GUESS = path.resolve(CLI_DIR, "..", "..", "..");

function buildDryRunPayload(rawPrompt: string, ctx: ProjectContext) {
  const contextSnapshot = formatProjectContextForPrompt(ctx);
  const candidateFiles = findRelevantFiles(rawPrompt, ctx.files, 8);
  const stage1Messages = buildAnalyzeMessages(rawPrompt, ctx);
  const stage1PayloadText = stage1Messages.map((m) => m.content).join("\n\n");

  return {
    mode: "dry-run" as const,
    rawPrompt,
    contextSummary: buildContextSummary(ctx),
    workspace: {
      rootName: ctx.rootName,
      rootPath: ctx.rootPath,
      filesIncluded: ctx.files.length,
      totalFilesScanned: ctx.totalFilesScanned,
      truncated: ctx.truncated,
      excludedSummary: ctx.excludedSummary,
    },
    techStack: ctx.techStack,
    candidateFiles,
    contextSnapshot,
    estimatedTokens: {
      rawInput: estimateTokens(rawPrompt),
      projectContext: ctx.estimatedTokens,
      stage1RequestTotal: estimateTokens(stage1PayloadText),
    },
  };
}

function renderDryRunHuman(payload: ReturnType<typeof buildDryRunPayload>): string {
  const ex = payload.workspace.excludedSummary;
  const lines: string[] = [
    "=== TersePrompt Dry Run (No LLM Call) ===",
    `Summary:  ${payload.contextSummary}`,
    `Excluded: sensitive=${ex.excludedSensitive}, gitignore=${ex.ignoredByGitignore}, default=${ex.excludedByDefault}`,
    `Tokens:   raw_input=~${payload.estimatedTokens.rawInput}, project_context=~${payload.estimatedTokens.projectContext}, stage1_total=~${payload.estimatedTokens.stage1RequestTotal}`,
  ];

  if (payload.candidateFiles.length > 0) {
    lines.push(`Relevant: ${payload.candidateFiles.join(", ")}`);
  }

  lines.push(
    "",
    "--- Context Snapshot Sent to Model ---",
    payload.contextSnapshot,
    "--------------------------------------",
    "",
    `Raw Request: ${payload.rawPrompt}`,
  );

  return lines.join("\n");
}

function resolveUserAnswer(
  question: ClarificationQuestion,
  rawAnswer: string,
): string {
  const trimmed = rawAnswer.trim();
  if (!trimmed) {
    const defOpt =
      question.options.find((o) => o.id === question.defaultOption) ??
      question.options[0]!;
    return `${defOpt.id}: ${defOpt.label}`;
  }

  const matchedById = question.options.find(
    (o) => o.id.toLowerCase() === trimmed.toLowerCase(),
  );
  if (matchedById) {
    return `${matchedById.id}: ${matchedById.label}`;
  }

  const numericChoice = Number.parseInt(trimmed, 10);
  if (
    Number.isInteger(numericChoice) &&
    numericChoice >= 1 &&
    numericChoice <= question.options.length
  ) {
    const opt = question.options[numericChoice - 1]!;
    return `${opt.id}: ${opt.label}`;
  }

  return trimmed;
}

async function promptForClarifications(
  questions: ClarificationQuestion[],
  autoAcceptDefaults: boolean,
): Promise<ClarificationAnswers> {
  const answers: ClarificationAnswers = {};

  if (autoAcceptDefaults || !stdin.isTTY) {
    for (const q of questions) {
      answers[q.question] = resolveUserAnswer(q, "");
    }
    return answers;
  }

  const rl = createInterface({ input: stdin, output: stdout });
  try {
    stdout.write(`\n需要澄清以下 ${questions.length} 个关键边界（直接回车采用推荐默认值，或输入选项字母/自定义内容）：\n`);

    for (let i = 0; i < questions.length; i += 1) {
      const q = questions[i]!;
      stdout.write(`\n[${i + 1}/${questions.length}] (${q.dimension}) ${q.question}\n`);
      for (const opt of q.options) {
        const badge = opt.id === q.defaultOption ? " [推荐]" : "";
        const desc = opt.description ? ` — ${opt.description}` : "";
        stdout.write(`  ${opt.id}. ${opt.label}${badge}${desc}\n`);
      }

      const raw = await rl.question(`请选择 [${q.defaultOption}]: `);
      answers[q.question] = resolveUserAnswer(q, raw);
    }
  } finally {
    rl.close();
  }

  return answers;
}

async function run(options: CliOptions): Promise<void> {
  if (options.help) {
    stdout.write(CLI_HELP_TEXT);
    return;
  }

  if (options.version) {
    stdout.write(`tprompt v${CLI_VERSION}\n`);
    return;
  }

  if (!options.rawPrompt) {
    stderr.write("Error: Missing prompt text.\n\n");
    stderr.write(CLI_HELP_TEXT);
    process.exitCode = 1;
    return;
  }

  const scanOptions: ScanOptions = {};
  if (options.maxDepth !== undefined) scanOptions.maxDepth = options.maxDepth;
  if (options.maxFiles !== undefined) scanOptions.maxFiles = options.maxFiles;

  const projectContext = await scanProject(options.cwd, scanOptions);

  if (options.dryRun) {
    const payload = buildDryRunPayload(options.rawPrompt, projectContext);
    if (options.json) {
      stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    } else {
      stdout.write(`${renderDryRunHuman(payload)}\n`);
    }
    return;
  }

  if (!options.json) {
    stderr.write(`[TersePrompt] ${buildContextSummary(projectContext)}\n`);
  }

  let clarifications: ClarificationAnswers | undefined;
  let analysisResult;

  if (!options.skipClarify) {
    if (!options.json) {
      stderr.write("[TersePrompt] Stage 1: Analyzing ambiguity...\n");
    }
    analysisResult = await analyzePrompt(options.rawPrompt, projectContext);

    if (analysisResult.needsClarification && analysisResult.questions.length > 0) {
      if (!options.json) {
        stderr.write(`[TersePrompt] Ambiguity detected: ${analysisResult.reasoning}\n`);
      }
      clarifications = await promptForClarifications(
        analysisResult.questions,
        options.yes,
      );
    } else if (!options.json) {
      stderr.write("[TersePrompt] Input is already clear. Skipping clarification.\n");
    }
  }

  if (!options.json) {
    stderr.write("[TersePrompt] Stage 2: Refining engineering prompt...\n");
  }
  const refined = await refinePrompt(options.rawPrompt, projectContext, clarifications);

  if (options.json) {
    stdout.write(
      `${JSON.stringify(
        {
          analysis: analysisResult ?? null,
          clarifications: clarifications ?? null,
          result: refined,
        },
        null,
        2,
      )}\n`,
    );
    return;
  }

  stdout.write(`\n${refined.refinedPrompt}\n\n`);
  stderr.write(
    `[TersePrompt] Done | Anti-Fluff: ${refined.validation.valid ? "PASS" : `WARN (${refined.validation.violations.map((v) => v.code).join(", ")})`} | Est. Tokens: raw=${refined.estimatedTokens.rawInput}, context=${refined.estimatedTokens.projectContext}, refined=${refined.estimatedTokens.refinedPrompt}\n`,
  );
}

async function main(): Promise<void> {
  try {
    const options = parseCliArgs(process.argv.slice(2));
    loadEnvFiles([process.cwd(), options.cwd, REPO_ROOT_GUESS]);
    await run(options);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    stderr.write(`[TersePrompt] Error: ${message}\n`);
    process.exitCode = 1;
  }
}

void main();
