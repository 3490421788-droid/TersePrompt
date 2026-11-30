export interface WorkspacePackageInfo {
  name: string;
  path: string;
  moduleType?: "module" | "commonjs";
}

export interface TechStackInfo {
  languages: string[];
  frameworks: string[];
  packageManagers: string[];
  moduleType?: "module" | "commonjs";
  workspacePackages?: WorkspacePackageInfo[];
  dependencies: string[];
  devDependencies: string[];
  scripts: Record<string, string>;
  testCommand?: string;
  buildCommand?: string;
  manifestsFound: string[];
}

export interface GitContext {
  isGitRepo: boolean;
  branch?: string;
  statusShort: string;
  diffStat: string;
}

export interface ExcludedSummary {
  ignoredByGitignore: number;
  excludedByDefault: number;
  excludedSensitive: number;
}

export interface ProjectContext {
  rootName: string;
  rootPath: string;
  directoryTree: string;
  files: string[];
  truncated: boolean;
  totalFilesScanned: number;
  excludedSummary: ExcludedSummary;
  techStack: TechStackInfo;
  git?: GitContext;
  scannedAt: string;
  estimatedTokens: number;
}

export interface ScanOptions {
  maxDepth?: number;
  maxFiles?: number;
  maxDependencies?: number;
  includeGit?: boolean;
  extraIgnorePatterns?: string[];
}

export type PromptMode = "coding" | "general";

export type ClarificationDimension =
  | "scope"
  | "compatibility"
  | "error_handling"
  | "tech_choice"
  | "acceptance"
  | "security"
  | "goal"
  | "audience"
  | "format"
  | "safety"
  | "tone"
  | "other";

export interface ClarificationOption {
  id: string;
  label: string;
  description?: string;
  recommended?: boolean;
}

export interface ClarificationQuestion {
  id: string;
  dimension: ClarificationDimension;
  question: string;
  options: ClarificationOption[];
  defaultOption: string;
}

export interface AnalyzeResult {
  needsClarification: boolean;
  ambiguityScore: number;
  reasoning: string;
  detectedIntent: string;
  suggestedTargetFiles: string[];
  questions: ClarificationQuestion[];
}

export type ClarificationAnswers = Record<string, string>;

export type AntiFluffViolationCode =
  | "PERSONA_FLUFF"
  | "BRACKET_PLACEHOLDER"
  | "MISSING_XML_TAG"
  | "EMPTY_XML_SECTION"
  | "UNEXPECTED_XML_TAG"
  | "PREAMBLE_OR_SIGNOFF";

export interface AntiFluffViolation {
  code: AntiFluffViolationCode;
  message: string;
  match?: string;
}

export interface AntiFluffValidationResult {
  valid: boolean;
  violations: AntiFluffViolation[];
}

export interface RefinedPromptSections {
  task: string;
  targetFiles: string[];
  constraints: string[];
  acceptanceCriteria: string[];
}

export interface TokenBreakdown {
  rawInput: number;
  projectContext: number;
  refinedPrompt: number;
}

export interface RefineResult {
  mode?: PromptMode;
  refinedPrompt: string;
  sections: RefinedPromptSections;
  contextSummary: string;
  estimatedTokens: TokenBreakdown;
  validation: AntiFluffValidationResult;
}

export interface LLMMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface LLMJsonSchemaSpec {
  name: string;
  description?: string;
  schema: Record<string, unknown>;
  strict?: boolean;
}

export interface LLMCompletionRequest {
  messages: LLMMessage[];
  temperature?: number;
  maxTokens?: number;
  jsonSchema?: LLMJsonSchemaSpec;
  expectJson?: boolean;
}

export interface LLMUsage {
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

export interface LLMCompletionResponse {
  content: string;
  model?: string;
  usage?: LLMUsage;
}

export interface LLMJsonRequest<T> extends LLMCompletionRequest {
  validate?: (data: unknown) => T;
}

export interface LLMProvider {
  complete(request: LLMCompletionRequest): Promise<LLMCompletionResponse>;
  completeJson<T>(request: LLMJsonRequest<T>): Promise<T>;
}

export interface EngineOptions {
  provider?: LLMProvider;
  mode?: PromptMode;
  temperature?: number;
  autoRetryOnFluff?: boolean;
  maxClarificationQuestions?: number;
  clarificationThreshold?: number;
}
