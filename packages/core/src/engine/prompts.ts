import type {
  AntiFluffViolation,
  ClarificationAnswers,
  LLMJsonSchemaSpec,
  LLMMessage,
  ProjectContext,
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

export function buildAnalyzeSystemPrompt(maxQuestions = 3): string {
  return [
    "You are TersePrompt Stage-1 Analyzer. Your sole job is to detect critical engineering ambiguities before a Coding Agent writes code, preventing blind file searches and rework.",
    "",
    "Rules:",
    "1. Evaluate the user's raw request against <project_context> across high-impact boundaries: scope/target files, backward compatibility, error/edge-case behavior, technical choice/dependencies, security, and acceptance criteria.",
    "2. If the request is already specific enough to implement unambiguously (clear goal + clear target scope + no major architectural forks), set `needsClarification: false` and `questions: []`. Never invent low-value questions.",
    `3. If critical ambiguity exists, set \`needsClarification: true\` and produce AT MOST ${maxQuestions} short, concrete questions.`,
    "4. Every question MUST include 2 to 3 concrete options tailored to this codebase's actual tech stack, with option IDs 'A', 'B', ('C'), and EXACTLY ONE recommended default (`recommended: true`, matching `defaultOption`).",
    "5. `suggestedTargetFiles` MUST ONLY contain real file paths present in `<directory_tree>` (or empty array if new files are needed).",
    "6. Match the language of the user's request (Chinese input -> Chinese reasoning/questions/options; English input -> English). Keep code symbols and file paths exact.",
    "7. Output strictly valid JSON matching the schema with no markdown fences or extra prose.",
  ].join("\n");
}

export function buildAnalyzeMessages(
  rawInput: string,
  projectContext: ProjectContext,
  maxQuestions = 3,
): LLMMessage[] {
  const formattedContext = formatProjectContextForPrompt(projectContext);
  const candidateFiles = findRelevantFiles(rawInput, projectContext.files, 8);
  const hintBlock =
    candidateFiles.length > 0
      ? `\n<candidate_files_hint>\n${candidateFiles.join("\n")}\n</candidate_files_hint>`
      : "";

  const userContent = [
    formattedContext + hintBlock,
    "",
    `<raw_request>\n${rawInput}\n</raw_request>`,
    "",
    "Analyze ambiguity and return JSON with fields: needsClarification, ambiguityScore (0..1), reasoning, detectedIntent, suggestedTargetFiles, questions (max 3; each with id, dimension, question, options[2..3], defaultOption).",
  ].join("\n");

  return [
    { role: "system", content: buildAnalyzeSystemPrompt(maxQuestions) },
    { role: "user", content: userContent },
  ];
}

export const REFINE_SYSTEM_PROMPT = [
  "You are TersePrompt Stage-2 Refiner. Compile the user's request, project context, and clarification decisions into a minimal, directly executable engineering prompt for a Coding Agent.",
  "",
  "HARD ANTI-FLUFF RULES (violations fail automated checks):",
  "1. NEVER write persona/roleplay fluff (e.g., '你是一位拥有20年经验的资深架构师', 'You are a senior expert...', 'Act as...').",
  "2. NEVER leave unfilled bracket placeholders (e.g., '[请在此填写...]', '[TODO]', '[YOUR_...]'). Resolve minor unspecified details with pragmatic defaults consistent with the repo.",
  "3. NEVER add conversational preamble or sign-off ('好的，以下是...', 'Here is your refined prompt', 'Hope this helps'). Output ONLY the XML blocks.",
  "4. Output MUST contain ALL four non-empty XML sections in exact order:",
  "   <task>Single concise objective stating what to change and why.</task>",
  "   <target_files>Bullet list of real paths from <directory_tree> (annotate new files with `(new)`).</target_files>",
  "   <constraints>Bullet list of concrete technical boundaries, compatibility rules, error-handling rules, and non-goals.</constraints>",
  "   <acceptance_criteria>Bullet list of verifiable checks, explicitly citing real test/build commands from <tech_stack> when available.</acceptance_criteria>",
  "5. Maximize signal density per token: prefer exact file paths, concrete behavior, and verifiable commands over vague adjectives ('优雅', '高质量', 'best practices').",
  "6. Match the user's language (Chinese input -> Chinese prose; English input -> English prose) while preserving exact paths, identifiers, and CLI commands.",
].join("\n");

export function buildRefineMessages(
  rawInput: string,
  projectContext: ProjectContext,
  answers?: ClarificationAnswers,
): LLMMessage[] {
  const formattedContext = formatProjectContextForPrompt(projectContext);
  const candidateFiles = findRelevantFiles(rawInput, projectContext.files, 8);
  const parts: string[] = [formattedContext];

  if (candidateFiles.length > 0) {
    parts.push(`<candidate_files_hint>\n${candidateFiles.join("\n")}\n</candidate_files_hint>`);
  }

  parts.push(`<raw_request>\n${rawInput}\n</raw_request>`);

  const answerEntries = answers
    ? Object.entries(answers).filter(([, v]) => typeof v === "string" && v.trim().length > 0)
    : [];

  if (answerEntries.length > 0) {
    const renderedAnswers = answerEntries
      .map(([k, v]) => `- ${k}: ${v.trim()}`)
      .join("\n");
    parts.push(`<clarifications>\n${renderedAnswers}\n</clarifications>`);
  }

  parts.push(
    "Output ONLY the structured XML prompt (<task>, <target_files>, <constraints>, <acceptance_criteria>) ready to send directly to a Coding Agent.",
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
): LLMMessage[] {
  const violationList = violations.map((v) => `- [${v.code}] ${v.message}`).join("\n");
  return [
    ...previousMessages,
    { role: "assistant", content: badOutput },
    {
      role: "user",
      content: [
        "Your previous output violated TersePrompt Anti-Fluff validation:",
        violationList,
        "",
        "Rewrite the output immediately fixing ALL violations. Output ONLY valid <task>, <target_files>, <constraints>, and <acceptance_criteria> XML blocks with zero persona fluff, zero placeholders, and zero prose outside XML tags.",
      ].join("\n"),
    },
  ];
}
