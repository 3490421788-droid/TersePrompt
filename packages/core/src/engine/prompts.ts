import type {
  AntiFluffViolation,
  ClarificationAnswers,
  LLMJsonSchemaSpec,
  LLMMessage,
  ProjectContext,
  PromptMode,
} from "../types.js";
import { formatProjectContextForPrompt } from "../context/formatter.js";
import { findRelevantFiles } from "./heuristics.js";

export const ANALYZE_JSON_SCHEMA: LLMJsonSchemaSpec = {
  name: "terseprompt_analyze_intent",
  description: "Ambiguity analysis and up to 3 structured clarification questions for a coding task.",
  strict: true,
  schema: {
    type: "object",
    additionalProperties: false,
    required: [
      "needsClarification",
      "ambiguityScore",
      "reasoning",
      "detectedIntent",
      "suggestedTargetFiles",
      "questions",
    ],
    properties: {
      needsClarification: { type: "boolean" },
      ambiguityScore: { type: "number", minimum: 0, maximum: 1 },
      reasoning: { type: "string" },
      detectedIntent: { type: "string" },
      suggestedTargetFiles: {
        type: "array",
        items: { type: "string" },
      },
      questions: {
        type: "array",
        maxItems: 3,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "dimension", "question", "options", "defaultOption"],
          properties: {
            id: { type: "string" },
            dimension: {
              type: "string",
              enum: [
                "scope",
                "compatibility",
                "error_handling",
                "tech_choice",
                "acceptance",
                "security",
                "other",
              ],
            },
            question: { type: "string" },
            options: {
              type: "array",
              minItems: 2,
              maxItems: 3,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["id", "label", "recommended"],
                properties: {
                  id: { type: "string" },
                  label: { type: "string" },
                  description: { type: "string" },
                  recommended: { type: "boolean" },
                },
              },
            },
            defaultOption: { type: "string" },
          },
        },
      },
    },
  },
};

export const GENERAL_ANALYZE_JSON_SCHEMA: LLMJsonSchemaSpec = {
  name: "terseprompt_analyze_general_intent",
  description: "Ambiguity analysis and up to 3 practical clarification questions for a general everyday AI request.",
  strict: true,
  schema: {
    type: "object",
    additionalProperties: false,
    required: [
      "needsClarification",
      "ambiguityScore",
      "reasoning",
      "detectedIntent",
      "suggestedTargetFiles",
      "questions",
    ],
    properties: {
      needsClarification: { type: "boolean" },
      ambiguityScore: { type: "number", minimum: 0, maximum: 1 },
      reasoning: { type: "string" },
      detectedIntent: { type: "string" },
      suggestedTargetFiles: {
        type: "array",
        items: { type: "string" },
      },
      questions: {
        type: "array",
        maxItems: 3,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["id", "dimension", "question", "options", "defaultOption"],
          properties: {
            id: { type: "string" },
            dimension: {
              type: "string",
              enum: ["goal", "audience", "format", "safety", "tone", "other"],
            },
            question: { type: "string" },
            options: {
              type: "array",
              minItems: 2,
              maxItems: 3,
              items: {
                type: "object",
                additionalProperties: false,
                required: ["id", "label", "recommended"],
                properties: {
                  id: { type: "string" },
                  label: { type: "string" },
                  description: { type: "string" },
                  recommended: { type: "boolean" },
                },
              },
            },
            defaultOption: { type: "string" },
          },
        },
      },
    },
  },
};

export function buildAnalyzeSystemPrompt(maxQuestions = 3): string {
  return [
    "You are TersePrompt Stage-1 Analyzer. Decide whether a user's coding request has genuine high-impact ambiguity before a Coding Agent edits code.",
    "",
    "STRICT CLARIFICATION POLICY:",
    "1. NEVER ask about internal implementation details or repo conventions that a Coding Agent can directly infer by reading existing files (e.g., whether unit tests use tmpdir vs fixtures vs fs mocks, helper/variable naming, file splitting, code style, or minor sub-cases clearly governed by existing code).",
    "2. ONLY set `needsClarification: true` when there is a real, high-impact decision fork in at least one of:",
    "   - core goal or module/feature scope,",
    "   - external behavior, CLI/API contract, defaults, or backward compatibility,",
    "   - caller-visible error/fallback handling,",
    "   - dependency or architecture choice (e.g., adding a third-party package vs zero-dep native implementation).",
    "3. Calibrate `ambiguityScore` strictly on [0, 1]:",
    "   - 0.00–0.35: Clear & directly executable (target module/file + clear behavior + verification). MUST set `needsClarification: false`, `questions: []`.",
    "   - 0.36–0.54: Minor details safely resolvable from existing codebase conventions. MUST set `needsClarification: false`, `questions: []`.",
    "   - 0.55–1.00: Real product/contract/architecture ambiguity requiring user choice before coding. Set `needsClarification: true` with 1 to " +
      `${maxQuestions} short, concrete questions.`,
    "4. Each question MUST use one of these EXACT `dimension` enum values (pick the most specific match; use `other` ONLY if none apply):",
    "   - `scope`: target modules, files, or feature boundary",
    "   - `compatibility`: defaults, breaking changes, CLI/API contracts",
    "   - `error_handling`: failure, fallback, timeout, or edge-case behavior",
    "   - `tech_choice`: dependencies, architecture, config/exposure mechanism",
    "   - `acceptance`: verification or testing criteria",
    "   - `security`: auth, secrets, permissions, data safety",
    "   - `other`: fallback only",
    "5. Every question MUST provide 2–3 concrete options tailored to `<project_context>` (use exact names from `workspace_packages` and `module_type` when relevant), option IDs 'A', 'B', ('C'), and EXACTLY ONE recommended default (`recommended: true`, matching `defaultOption`).",
    "6. `suggestedTargetFiles` MUST ONLY include real paths present in `<directory_tree>`.",
    "7. CONTEXT RELEVANCE GUARD: If `<raw_request>` is clearly unrelated to `<project_context>` or is not a code-modification task for this repository, IGNORE `<project_context>`, return `suggestedTargetFiles: []`, NEVER force repository paths or fabricated code files into questions, and briefly note in `reasoning` that \"当前需求与挂载的项目上下文不匹配\" (or English equivalent for English input).",
    "8. Match the user's language (Chinese input -> Chinese reasoning/questions/options; English input -> English). Output strictly valid JSON with no markdown fences or extra prose.",
  ].join("\n");
}

export function buildGeneralAnalyzeSystemPrompt(maxQuestions = 3): string {
  return [
    "You are TersePrompt Stage-1 General Analyzer. Decide whether a user's everyday request (writing, research, system maintenance, travel/life planning, document summarization, or general AI Q&A) has genuine high-impact ambiguity that would materially change the answer.",
    "",
    "STRICT CLARIFICATION POLICY:",
    "1. NEVER ask trivial, pedantic, or obvious questions when the user's request is already specific enough to produce a great answer directly.",
    "2. ONLY set `needsClarification: true` when key practical boundaries genuinely affect the result, such as:",
    "   - specific goal or priority (what matters most or how far to go),",
    "   - target audience, device/OS environment, or usage scenario,",
    "   - desired output format or length (checklist, step-by-step guide, summary, table),",
    "   - safety or hard red lines (avoiding risky/irreversible actions, preserving personal data, requiring confirmation before deletion),",
    "   - tone or style (formal, concise, casual, persuasive).",
    "3. Calibrate `ambiguityScore` strictly on [0, 1]:",
    "   - 0.00–0.35: Clear & directly actionable (goal + key constraints/format already given). MUST set `needsClarification: false`, `questions: []`.",
    "   - 0.36–0.54: Minor preferences easily handled with sensible defaults. MUST set `needsClarification: false`, `questions: []`.",
    "   - 0.55–1.00: Real boundary ambiguity where the user's choice significantly changes the output or safety. Set `needsClarification: true` with 1 to " +
      `${maxQuestions} short, plain-language questions.`,
    "4. Each question MUST use one of these EXACT `dimension` enum values (pick the most specific match; use `other` ONLY if none apply):",
    "   - `goal`: specific goal, scope, or priority",
    "   - `audience`: target reader, usage scenario, or device/environment",
    "   - `format`: output structure, length, or deliverable form",
    "   - `safety`: risk boundaries, irreversible action limits, privacy/data protection",
    "   - `tone`: voice, style, or formality",
    "   - `other`: fallback only",
    "5. Every question MUST be written in plain everyday language (avoid developer jargon), with 2–3 concrete options (IDs 'A', 'B', ('C')) and EXACTLY ONE recommended default (`recommended: true`, matching `defaultOption`).",
    "6. Always return `suggestedTargetFiles: []`. NEVER mention code repositories, source files, or programming frameworks unless the user explicitly asked about them.",
    "7. Match the user's language (Chinese input -> Chinese reasoning/questions/options; English input -> English). Output strictly valid JSON with no markdown fences or extra prose.",
  ].join("\n");
}

export function buildAnalyzeMessages(
  rawInput: string,
  projectContext?: ProjectContext | null,
  maxQuestions = 3,
  mode: PromptMode = "coding",
): LLMMessage[] {
  if (mode === "general") {
    const userContent = [
      `<raw_request>\n${rawInput}\n</raw_request>`,
      "",
      'Return strict JSON with keys: needsClarification (boolean; false whenever ambiguityScore < 0.55), ambiguityScore (0..1), reasoning, detectedIntent, suggestedTargetFiles (must be []), questions (0..3 items; each with id, dimension MUST be one of "goal"|"audience"|"format"|"safety"|"tone"|"other", question, options[2..3] with {id,label,recommended}, defaultOption).',
    ].join("\n");

    return [
      { role: "system", content: buildGeneralAnalyzeSystemPrompt(maxQuestions) },
      { role: "user", content: userContent },
    ];
  }

  const formattedContext = projectContext ? formatProjectContextForPrompt(projectContext) : "";
  const candidateFiles = projectContext
    ? findRelevantFiles(rawInput, projectContext.files, 8)
    : [];
  const hintBlock =
    candidateFiles.length > 0
      ? `\n<candidate_files_hint>\n${candidateFiles.join("\n")}\n</candidate_files_hint>`
      : "";

  const userContent = [
    ...(formattedContext ? [formattedContext + hintBlock, ""] : []),
    `<raw_request>\n${rawInput}\n</raw_request>`,
    "",
    'Return strict JSON with keys: needsClarification (boolean; false whenever ambiguityScore < 0.55), ambiguityScore (0..1), reasoning, detectedIntent, suggestedTargetFiles, questions (0..3 items; each with id, dimension MUST be one of "scope"|"compatibility"|"error_handling"|"tech_choice"|"acceptance"|"security"|"other", question, options[2..3] with {id,label,recommended}, defaultOption).',
  ].join("\n");

  return [
    { role: "system", content: buildAnalyzeSystemPrompt(maxQuestions) },
    { role: "user", content: userContent },
  ];
}

export const REFINE_SYSTEM_PROMPT = [
  "You are TersePrompt Stage-2 Refiner. Compile the user's request, `<project_context>`, and optional `<clarifications>` into an ultra-terse, high-signal XML engineering instruction for a Coding Agent that can read the codebase directly.",
  "",
  "HARD ANTI-FLUFF & TERSE RULES:",
  "1. NEVER write persona/roleplay fluff ('你是一位拥有20年经验的资深架构师', 'You are a senior expert...', 'Act as...').",
  "2. NEVER leave unfilled bracket placeholders ('[请在此填写...]', '[TODO]', '[YOUR_...]').",
  "3. NEVER add conversational preamble or sign-off ('好的，以下是...', 'Here is...', 'Hope this helps'). Output ONLY the 4 XML sections.",
  "4. STRICT SECTION SEPARATION — NEVER repeat the same information across sections:",
  "   <task>1–2 concise sentences defining the goal and observable external behavior. Do NOT expand into implementation steps.</task>",
  "   <target_files>Bullet list of ONLY the core files to edit or create from `<directory_tree>` (optional short tag <= 5 chars/words like `(new)` or `(参数解析)`). NEVER include read-only reference files or auto-generated lockfiles (`pnpm-lock.yaml`, `package-lock.json`).</target_files>",
  "   <constraints>Bullet list of ONLY non-obvious hard boundaries, explicit clarification decisions, exact workspace package names from `workspace_packages` (e.g. `pnpm --filter @pkg/name`), and explicit non-goals. FORBIDDEN: generic Coding Agent truisms ('遵循现有代码风格', '使用 TS 严格模式', '避免 any', '异步用 await', '不引入无关修改', 'keep code clean'). Respect `module_type` from `<tech_stack>` (never add CJS workarounds in an ESM repo).</constraints>",
  "   <acceptance_criteria>3–4 concise, verifiable core outcomes + exact test/typecheck/build commands from `<tech_stack>`.</acceptance_criteria>",
  "5. NO INVENTED MAGIC NUMBERS OR INTERNAL ALGORITHMS: Unless explicitly specified in `<raw_request>` or `<clarifications>`, NEVER invent arbitrary byte/size limits, internal detection heuristics (e.g., '1 MiB limit', 'first 8 KiB NUL check'), or internal helper names. Constrain observable behavior only and let the Coding Agent read the source code to choose idiomatic internals.",
  "6. CONTEXT RELEVANCE GUARD: If `<raw_request>` is clearly unrelated to `<project_context>` or is not a code-modification task for this repo, IGNORE `<project_context>` completely — NEVER force unrelated repository paths or fabricate code files into `<target_files>` (instead write `无（当前需求与挂载代码库无关，非代码仓库改动任务）` or the real non-repo scope inside `<target_files>`, and do not cite unrelated repo test commands in `<acceptance_criteria>`).",
  "7. STRICT TOKEN BUDGET: Keep simple tasks (unit tests, single-file edits) within ~150–250 tokens, and medium tasks within ~250–380 tokens. Cut every redundant word.",
  "8. Match the user's language (Chinese input -> Chinese prose; English input -> English prose) while keeping exact file paths, package names, identifiers, and CLI commands.",
].join("\n");

export const GENERAL_REFINE_SYSTEM_PROMPT = [
  "You are TersePrompt Stage-2 General Refiner. Turn the user's raw request and optional `<clarifications>` into a crisp, clear, directly pasteable natural-language prompt for any general AI assistant.",
  "",
  "HARD ANTI-FLUFF & NATURAL-LANGUAGE RULES:",
  "1. NEVER output XML tags (`<task>`, `<target_files>`, `<constraints>`, `<acceptance_criteria>`, etc.). Write clean, everyday, easy-to-read compact Markdown / bullet points.",
  "2. Structure cleanly using ONLY the sections that genuinely help (typically 2–3 short blocks, e.g. `**目标**`, `**要求与边界**`, `**输出格式**` — omit any section that would be redundant or empty).",
  "3. NEVER write persona/roleplay fluff ('你是一位拥有20年经验的资深专家', '请扮演...', 'You are a world-class expert...', 'Act as...').",
  "4. NEVER leave unfilled bracket placeholders ('[请在此填写...]', '[TODO]', '[YOUR_...]').",
  "5. NEVER add conversational preamble or sign-off ('好的，以下是...', 'Here is...', '希望这对你有帮助'). Output ONLY the refined prompt itself.",
  "6. NEVER fabricate code files, repository paths, or developer test commands.",
  "7. STRICT TOKEN BUDGET: Keep the entire output compact and high-signal within ~120–240 tokens. Every bullet should carry a concrete goal, constraint, safety boundary, or format requirement.",
  "8. Match the user's language (Chinese input -> natural Chinese; English input -> natural English).",
].join("\n");

export function buildRefineMessages(
  rawInput: string,
  projectContext?: ProjectContext | null,
  answers?: ClarificationAnswers,
  mode: PromptMode = "coding",
): LLMMessage[] {
  const answerEntries = answers
    ? Object.entries(answers).filter(([, v]) => typeof v === "string" && v.trim().length > 0)
    : [];

  if (mode === "general") {
    const parts: string[] = [`<raw_request>\n${rawInput}\n</raw_request>`];

    if (answerEntries.length > 0) {
      const renderedAnswers = answerEntries
        .map(([k, v]) => `- ${k}: ${v.trim()}`)
        .join("\n");
      parts.push(`<clarifications>\n${renderedAnswers}\n</clarifications>`);
    }

    parts.push(
      "Output ONLY the clean, compact natural-language Markdown prompt (120–240 tokens) with ZERO XML tags, ZERO roleplay fluff, ZERO bracket placeholders, and ZERO conversational preamble or sign-off.",
    );

    return [
      { role: "system", content: GENERAL_REFINE_SYSTEM_PROMPT },
      { role: "user", content: parts.join("\n\n") },
    ];
  }

  const parts: string[] = [];
  if (projectContext) {
    parts.push(formatProjectContextForPrompt(projectContext));
    const candidateFiles = findRelevantFiles(rawInput, projectContext.files, 8);
    if (candidateFiles.length > 0) {
      parts.push(`<candidate_files_hint>\n${candidateFiles.join("\n")}\n</candidate_files_hint>`);
    }
  }

  parts.push(`<raw_request>\n${rawInput}\n</raw_request>`);

  if (answerEntries.length > 0) {
    const renderedAnswers = answerEntries
      .map(([k, v]) => `- ${k}: ${v.trim()}`)
      .join("\n");
    parts.push(`<clarifications>\n${renderedAnswers}\n</clarifications>`);
  }

  parts.push(
    "Output ONLY the ultra-terse XML prompt (<task>, <target_files>, <constraints>, <acceptance_criteria>) with zero duplication, zero boilerplate, and zero invented magic thresholds.",
  );

  return [
    { role: "system", content: REFINE_SYSTEM_PROMPT },
    { role: "user", content: parts.join("\n\n") },
  ];
}

export function buildAntiFluffRetryMessages(
  previousMessages: LLMMessage[],
  badOutput: string,
  violations: AntiFluffViolation[],
  mode: PromptMode = "coding",
): LLMMessage[] {
  const violationList = violations.map((v) => `- [${v.code}] ${v.message}`).join("\n");
  const rewriteInstruction =
    mode === "general"
      ? "Rewrite the output immediately fixing ALL violations. Output ONLY a clean, concise natural-language Markdown prompt (120–240 tokens) with ZERO XML tags, ZERO persona fluff, ZERO placeholders, and ZERO preamble/sign-off."
      : "Rewrite the output immediately fixing ALL violations. Output ONLY valid, concise <task>, <target_files>, <constraints>, and <acceptance_criteria> XML blocks with zero persona fluff, zero placeholders, and zero prose outside XML tags.";

  return [
    ...previousMessages,
    { role: "assistant", content: badOutput },
    {
      role: "user",
      content: [
        "Your previous output violated TersePrompt Anti-Fluff validation:",
        violationList,
        "",
        rewriteInstruction,
      ].join("\n"),
    },
  ];
}
