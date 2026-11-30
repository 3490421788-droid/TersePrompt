import type {
  AnalyzeResult,
  ClarificationAnswers,
  ClarificationDimension,
  ClarificationOption,
  ClarificationQuestion,
  EngineOptions,
  LLMProvider,
  ProjectContext,
  PromptMode,
  RefineResult,
} from "../types.js";
import { buildContextSummary, estimateTokens } from "../context/formatter.js";
import { createProviderFromEnv } from "../llm/provider.js";
import {
  extractXmlSections,
  sanitizeRefinedPrompt,
  validateRefinedPrompt,
} from "./anti-fluff.js";
import { normalizeRawInput } from "./heuristics.js";
import {
  ANALYZE_JSON_SCHEMA,
  GENERAL_ANALYZE_JSON_SCHEMA,
  buildAnalyzeMessages,
  buildAntiFluffRetryMessages,
  buildRefineMessages,
} from "./prompts.js";

const VALID_CODING_DIMENSIONS = new Set<ClarificationDimension>([
  "scope",
  "compatibility",
  "error_handling",
  "tech_choice",
  "acceptance",
  "security",
  "other",
]);

const VALID_GENERAL_DIMENSIONS = new Set<ClarificationDimension>([
  "goal",
  "audience",
  "format",
  "safety",
  "tone",
  "other",
]);

const OPTION_IDS = ["A", "B", "C"] as const;
export const DEFAULT_CLARIFICATION_THRESHOLD = 0.55;
export const GENERAL_MODE_CONTEXT_SUMMARY = "通用日常模式（未注入项目上下文）";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeQuestion(
  raw: unknown,
  index: number,
  mode: PromptMode,
): ClarificationQuestion | null {
  if (!isRecord(raw)) return null;

  const questionText = typeof raw.question === "string" ? raw.question.trim() : "";
  if (!questionText) return null;

  const rawOptions = Array.isArray(raw.options) ? raw.options : [];
  const options: ClarificationOption[] = [];
  const seenLabels = new Set<string>();

  for (const item of rawOptions) {
    if (options.length >= 3) break;

    if (typeof item === "string" && item.trim()) {
      const label = item.trim();
      if (seenLabels.has(label.toLowerCase())) continue;
      seenLabels.add(label.toLowerCase());
      options.push({
        id: OPTION_IDS[options.length]!,
        label,
        recommended: false,
      });
      continue;
    }

    if (isRecord(item)) {
      const label = typeof item.label === "string" ? item.label.trim() : "";
      if (!label || seenLabels.has(label.toLowerCase())) continue;
      seenLabels.add(label.toLowerCase());
      const rawId =
        typeof item.id === "string" && item.id.trim()
          ? item.id.trim().toUpperCase()
          : OPTION_IDS[options.length]!;
      options.push({
        id: rawId,
        label,
        description:
          typeof item.description === "string" && item.description.trim()
            ? item.description.trim()
            : undefined,
        recommended: item.recommended === true,
      });
    }
  }

  // Enforce at least 2 concrete options per question
  if (options.length < 2) {
    return null;
  }

  // Resolve a single guaranteed recommended defaultOption matching an option id
  const rawDefault =
    typeof raw.defaultOption === "string" ? raw.defaultOption.trim() : "";
  let defaultOpt =
    options.find(
      (opt) =>
        opt.id.toLowerCase() === rawDefault.toLowerCase() ||
        opt.label.toLowerCase() === rawDefault.toLowerCase(),
    ) ??
    options.find((opt) => opt.recommended) ??
    options[0]!;

  for (const opt of options) {
    opt.recommended = opt.id === defaultOpt.id;
  }

  const validDims =
    mode === "general" ? VALID_GENERAL_DIMENSIONS : VALID_CODING_DIMENSIONS;
  const rawDim =
    typeof raw.dimension === "string"
      ? (raw.dimension.trim().toLowerCase().replace(/[\s-]+/g, "_") as ClarificationDimension)
      : "other";
  const dimension: ClarificationDimension = validDims.has(rawDim) ? rawDim : "other";

  const id =
    typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : `q${index + 1}`;

  return {
    id,
    dimension,
    question: questionText,
    options,
    defaultOption: defaultOpt.id,
  };
}

function validateAndNormalizeAnalyzeResult(
  data: unknown,
  projectContext: ProjectContext | null | undefined,
  maxQuestions: number,
  clarificationThreshold: number,
  mode: PromptMode,
): AnalyzeResult {
  if (!isRecord(data)) {
    throw new Error("Analyze response must be a JSON object.");
  }

  if (typeof data.needsClarification !== "boolean") {
    throw new Error("Analyze response missing boolean field `needsClarification`.");
  }

  // General mode strictly forbids suggested repository files.
  let suggestedTargetFiles: string[] = [];
  if (mode === "coding" && projectContext) {
    const realFileSet = new Set(projectContext.files);
    const rawSuggested = Array.isArray(data.suggestedTargetFiles)
      ? data.suggestedTargetFiles
      : [];
    suggestedTargetFiles = rawSuggested
      .filter((f): f is string => typeof f === "string" && realFileSet.has(f.trim()))
      .map((f) => f.trim());
  }

  const clampedMax = Math.min(3, Math.max(1, maxQuestions));
  const rawQuestions = Array.isArray(data.questions) ? data.questions : [];
  const questions: ClarificationQuestion[] = [];

  if (data.needsClarification) {
    for (let i = 0; i < rawQuestions.length && questions.length < clampedMax; i += 1) {
      const normalized = normalizeQuestion(rawQuestions[i], questions.length, mode);
      if (normalized) {
        questions.push(normalized);
      }
    }
  }

  const rawScore =
    typeof data.ambiguityScore === "number"
      ? data.ambiguityScore
      : data.needsClarification && questions.length > 0
        ? 0.7
        : 0.15;
  const ambiguityScore = Math.min(1, Math.max(0, Number.isFinite(rawScore) ? rawScore : 0.5));
  const needsClarification =
    data.needsClarification &&
    ambiguityScore >= clarificationThreshold &&
    questions.length > 0;

  return {
    needsClarification,
    ambiguityScore,
    reasoning:
      typeof data.reasoning === "string" && data.reasoning.trim()
        ? data.reasoning.trim()
        : needsClarification
          ? mode === "general"
            ? "Key task boundaries need quick confirmation."
            : "Key engineering boundaries need clarification."
          : "Request is sufficiently specified for direct execution.",
    detectedIntent:
      typeof data.detectedIntent === "string" && data.detectedIntent.trim()
        ? data.detectedIntent.trim()
        : "",
    suggestedTargetFiles: Array.from(new Set(suggestedTargetFiles)),
    questions: needsClarification ? questions : [],
  };
}

function isLLMProvider(value: unknown): value is LLMProvider {
  return (
    Boolean(value) &&
    typeof value === "object" &&
    typeof (value as LLMProvider).complete === "function" &&
    typeof (value as LLMProvider).completeJson === "function"
  );
}

function resolveOptions(
  providerOrOptions?: LLMProvider | EngineOptions,
  explicitMode?: PromptMode,
): EngineOptions {
  const base: EngineOptions = !providerOrOptions
    ? {}
    : isLLMProvider(providerOrOptions)
      ? { provider: providerOrOptions }
      : { ...providerOrOptions };
  if (explicitMode) {
    base.mode = explicitMode;
  }
  return base;
}

export class TersePromptEngine {
  private readonly provider: LLMProvider;
  private readonly defaultMode: PromptMode;
  private readonly temperature: number;
  private readonly autoRetryOnFluff: boolean;
  private readonly maxClarificationQuestions: number;
  private readonly clarificationThreshold: number;

  constructor(options: EngineOptions = {}) {
    this.provider = options.provider ?? createProviderFromEnv();
    this.defaultMode = options.mode ?? "coding";
    this.temperature = options.temperature ?? 0.2;
    this.autoRetryOnFluff = options.autoRetryOnFluff ?? true;
    this.maxClarificationQuestions = Math.min(
      3,
      Math.max(1, options.maxClarificationQuestions ?? 3),
    );
    this.clarificationThreshold = Math.min(
      1,
      Math.max(0, options.clarificationThreshold ?? DEFAULT_CLARIFICATION_THRESHOLD),
    );
  }

  async analyzePrompt(
    rawInput: string,
    projectContext?: ProjectContext | null,
    mode?: PromptMode,
  ): Promise<AnalyzeResult> {
    const normalizedInput = normalizeRawInput(rawInput);
    if (!normalizedInput) {
      throw new Error("rawInput must not be empty.");
    }

    const effectiveMode: PromptMode = mode ?? this.defaultMode;
    const effectiveContext = effectiveMode === "general" ? null : projectContext;

    const messages = buildAnalyzeMessages(
      normalizedInput,
      effectiveContext,
      this.maxClarificationQuestions,
      effectiveMode,
    );

    return this.provider.completeJson<AnalyzeResult>({
      messages,
      temperature: this.temperature,
      jsonSchema:
        effectiveMode === "general" ? GENERAL_ANALYZE_JSON_SCHEMA : ANALYZE_JSON_SCHEMA,
      validate: (data) =>
        validateAndNormalizeAnalyzeResult(
          data,
          effectiveContext,
          this.maxClarificationQuestions,
          this.clarificationThreshold,
          effectiveMode,
        ),
    });
  }

  async refinePrompt(
    rawInput: string,
    projectContext?: ProjectContext | null,
    answers?: ClarificationAnswers,
    mode?: PromptMode,
  ): Promise<RefineResult> {
    const normalizedInput = normalizeRawInput(rawInput);
    if (!normalizedInput) {
      throw new Error("rawInput must not be empty.");
    }

    const effectiveMode: PromptMode = mode ?? this.defaultMode;
    const effectiveContext = effectiveMode === "general" ? null : projectContext;

    const messages = buildRefineMessages(
      normalizedInput,
      effectiveContext,
      answers,
      effectiveMode,
    );
    const firstResponse = await this.provider.complete({
      messages,
      temperature: this.temperature,
    });

    let refinedPrompt = sanitizeRefinedPrompt(firstResponse.content);
    let validation = validateRefinedPrompt(refinedPrompt, effectiveMode);

    if (!validation.valid && this.autoRetryOnFluff) {
      const retryMessages = buildAntiFluffRetryMessages(
        messages,
        refinedPrompt,
        validation.violations,
        effectiveMode,
      );
      const retryResponse = await this.provider.complete({
        messages: retryMessages,
        temperature: 0.1,
      });
      refinedPrompt = sanitizeRefinedPrompt(retryResponse.content);
      validation = validateRefinedPrompt(refinedPrompt, effectiveMode);
    }

    const sections =
      effectiveMode === "general"
        ? { task: "", targetFiles: [], constraints: [], acceptanceCriteria: [] }
        : extractXmlSections(refinedPrompt);

    const contextSummary =
      effectiveMode === "general"
        ? GENERAL_MODE_CONTEXT_SUMMARY
        : effectiveContext
          ? buildContextSummary(effectiveContext)
          : "No workspace attached";

    return {
      mode: effectiveMode,
      refinedPrompt,
      sections,
      contextSummary,
      estimatedTokens: {
        rawInput: estimateTokens(normalizedInput),
        projectContext:
          effectiveMode === "general" ? 0 : effectiveContext?.estimatedTokens ?? 0,
        refinedPrompt: estimateTokens(refinedPrompt),
      },
      validation,
    };
  }
}

export async function analyzePrompt(
  rawInput: string,
  projectContext?: ProjectContext | null,
  providerOrOptions?: LLMProvider | EngineOptions,
  mode?: PromptMode,
): Promise<AnalyzeResult> {
  const opts = resolveOptions(providerOrOptions, mode);
  const engine = new TersePromptEngine(opts);
  return engine.analyzePrompt(rawInput, projectContext, opts.mode);
}

export async function refinePrompt(
  rawInput: string,
  projectContext?: ProjectContext | null,
  answers?: ClarificationAnswers,
  providerOrOptions?: LLMProvider | EngineOptions,
  mode?: PromptMode,
): Promise<RefineResult> {
  const opts = resolveOptions(providerOrOptions, mode);
  const engine = new TersePromptEngine(opts);
  return engine.refinePrompt(rawInput, projectContext, answers, opts.mode);
}
