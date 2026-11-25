import type {
  LLMCompletionRequest,
  LLMCompletionResponse,
  LLMJsonRequest,
  LLMProvider,
} from "../types.js";

export interface OpenAICompatibleConfig {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
  defaultHeaders?: Record<string, string>;
  fetchImpl?: typeof fetch;
}

export class LLMError extends Error {
  readonly status?: number;
  readonly responseBody?: string;

  constructor(message: string, options?: { status?: number; responseBody?: string; cause?: unknown }) {
    super(message, { cause: options?.cause });
    this.name = "LLMError";
    this.status = options?.status;
    this.responseBody = options?.responseBody;
  }
}

export class LLMParseError extends Error {
  readonly rawContent: string;

  constructor(message: string, rawContent: string, cause?: unknown) {
    super(message, { cause });
    this.name = "LLMParseError";
    this.rawContent = rawContent;
  }
}

const DEFAULT_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_MODEL = "gpt-4o-mini";
const DEFAULT_TIMEOUT_MS = 60_000;

export function isLocalBaseUrl(baseUrl: string): boolean {
  try {
    const parsed = new URL(baseUrl);
    const host = parsed.hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "0.0.0.0";
  } catch {
    return false;
  }
}

export function normalizeCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (trimmed.endsWith("/chat/completions")) {
    return trimmed;
  }
  return `${trimmed}/chat/completions`;
}

function getRuntimeEnv(): Record<string, string | undefined> {
  const proc = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process;
  return proc?.env ?? {};
}

export function resolveProviderConfigFromEnv(
  env: Record<string, string | undefined> = getRuntimeEnv(),
): OpenAICompatibleConfig {
  const timeoutRaw = env.TERSEPROMPT_TIMEOUT_MS;
  const parsedTimeout = timeoutRaw ? Number.parseInt(timeoutRaw, 10) : Number.NaN;

  return {
    apiKey: env.TERSEPROMPT_API_KEY?.trim() || undefined,
    baseUrl: env.TERSEPROMPT_BASE_URL?.trim() || DEFAULT_BASE_URL,
    model: env.TERSEPROMPT_MODEL?.trim() || DEFAULT_MODEL,
    timeoutMs: Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : DEFAULT_TIMEOUT_MS,
  };
}

/**
 * Strips `<think>...</think>` blocks produced by reasoning models (e.g., DeepSeek R1 / QwQ).
 */
export function stripReasoningBlocks(text: string): string {
  return text.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

function removeTrailingCommas(jsonLike: string): string {
  // Replace trailing commas before } or ] outside strings
  let out = "";
  let inString = false;
  let escaped = false;

  for (let i = 0; i < jsonLike.length; i += 1) {
    const ch = jsonLike[i]!;
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }

    if (ch === ",") {
      let j = i + 1;
      while (j < jsonLike.length && /\s/.test(jsonLike[j]!)) {
        j += 1;
      }
      const next = jsonLike[j];
      if (next === "}" || next === "]") {
        continue;
      }
    }

    out += ch;
  }

  return out;
}

function tryJsonParse(candidate: string): { ok: true; value: unknown } | { ok: false } {
  const trimmed = candidate.trim();
  if (!trimmed) return { ok: false };

  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch {
    try {
      const cleaned = removeTrailingCommas(trimmed);
      return { ok: true, value: JSON.parse(cleaned) };
    } catch {
      return { ok: false };
    }
  }
}

function extractBalancedJsonCandidates(text: string): string[] {
  const candidates: string[] = [];

  for (let start = 0; start < text.length; start += 1) {
    const open = text[start];
    if (open !== "{" && open !== "[") continue;
    const close = open === "{" ? "}" : "]";

    let depth = 0;
    let inString = false;
    let escaped = false;

    for (let i = start; i < text.length; i += 1) {
      const ch = text[i]!;
      if (inString) {
        if (escaped) {
          escaped = false;
        } else if (ch === "\\") {
          escaped = true;
        } else if (ch === '"') {
          inString = false;
        }
        continue;
      }

      if (ch === '"') {
        inString = true;
      } else if (ch === open) {
        depth += 1;
      } else if (ch === close) {
        depth -= 1;
        if (depth === 0) {
          candidates.push(text.slice(start, i + 1));
          break;
        }
      }
    }
  }

  return candidates;
}

/**
 * Fault-tolerant JSON parser for LLM responses.
 * Handles raw JSON, `<think>` reasoning tags, markdown code fences,
 * surrounding prose, and trailing commas.
 */
export function parseJsonResponse<T>(
  rawContent: string,
  validate?: (data: unknown) => T,
): T {
  const stripped = stripReasoningBlocks(rawContent);
  const attempts: string[] = [stripped];

  // Extract fenced blocks (prefer ```json blocks first)
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  for (const match of stripped.matchAll(fenceRegex)) {
    if (match[1]) {
      attempts.push(match[1]);
    }
  }

  // Extract balanced JSON object/array slices from mixed prose
  attempts.push(...extractBalancedJsonCandidates(stripped));

  let parsedValue: unknown;
  let parsedOk = false;

  for (const candidate of attempts) {
    const result = tryJsonParse(candidate);
    if (result.ok) {
      parsedValue = result.value;
      parsedOk = true;
      break;
    }
  }

  if (!parsedOk) {
    const snippet = stripped.slice(0, 240);
    throw new LLMParseError(
      `Failed to parse JSON from LLM response. Snippet: ${JSON.stringify(snippet)}`,
      rawContent,
    );
  }

  if (validate) {
    try {
      return validate(parsedValue);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      throw new LLMParseError(
        `LLM JSON failed schema validation: ${reason}`,
        rawContent,
        err,
      );
    }
  }

  return parsedValue as T;
}

interface ChatCompletionPayload {
  choices?: Array<{
    message?: {
      content?: string | Array<{ type?: string; text?: string }>;
    };
  }>;
  model?: string;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}

function extractMessageText(payload: ChatCompletionPayload): string {
  const content = payload.choices?.[0]?.message?.content;
  if (typeof content === "string") {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part.text === "string" ? part.text : ""))
      .join("");
  }
  return "";
}

type ResponseFormatMode = "json_schema" | "json_object" | "none";

export class OpenAICompatibleProvider implements LLMProvider {
  private readonly apiKey?: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly timeoutMs: number;
  private readonly defaultHeaders: Record<string, string>;
  private readonly fetchImpl: typeof fetch;

  constructor(config: OpenAICompatibleConfig = {}) {
    const envDefaults = resolveProviderConfigFromEnv();
    this.apiKey = config.apiKey ?? envDefaults.apiKey;
    this.baseUrl = config.baseUrl ?? envDefaults.baseUrl ?? DEFAULT_BASE_URL;
    this.model = config.model ?? envDefaults.model ?? DEFAULT_MODEL;
    this.timeoutMs = config.timeoutMs ?? envDefaults.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.defaultHeaders = config.defaultHeaders ?? {};
    this.fetchImpl = config.fetchImpl ?? globalThis.fetch;
  }

  private assertConfigured(): void {
    if (!this.fetchImpl) {
      throw new LLMError("Global fetch is unavailable in this runtime.");
    }
    if (!this.apiKey && !isLocalBaseUrl(this.baseUrl)) {
      throw new LLMError(
        `Missing TERSEPROMPT_API_KEY for remote endpoint "${this.baseUrl}". ` +
          `Set TERSEPROMPT_API_KEY (or point TERSEPROMPT_BASE_URL to a local Ollama endpoint like http://localhost:11434/v1).`,
      );
    }
  }

  private async sendRequest(
    request: LLMCompletionRequest,
    formatMode: ResponseFormatMode,
  ): Promise<LLMCompletionResponse> {
    this.assertConfigured();

    const url = normalizeCompletionsUrl(this.baseUrl);
    const body: Record<string, unknown> = {
      model: this.model,
      messages: request.messages,
      temperature: request.temperature ?? 0.2,
    };

    if (request.maxTokens !== undefined) {
      body.max_tokens = request.maxTokens;
    }

    if (formatMode === "json_schema" && request.jsonSchema) {
      body.response_format = {
        type: "json_schema",
        json_schema: {
          name: request.jsonSchema.name,
          description: request.jsonSchema.description,
          schema: request.jsonSchema.schema,
          strict: request.jsonSchema.strict ?? true,
        },
      };
    } else if (formatMode === "json_object") {
      body.response_format = { type: "json_object" };
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...this.defaultHeaders,
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await this.fetchImpl(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const responseText = await response.text();
      if (!response.ok) {
        throw new LLMError(
          `LLM API request failed (${response.status} ${response.statusText}): ${responseText.slice(0, 300)}`,
          { status: response.status, responseBody: responseText },
        );
      }

      let parsed: ChatCompletionPayload;
      try {
        parsed = JSON.parse(responseText) as ChatCompletionPayload;
      } catch (err) {
        throw new LLMError(
          `LLM API returned non-JSON HTTP body: ${responseText.slice(0, 200)}`,
          { status: response.status, responseBody: responseText, cause: err },
        );
      }

      const content = extractMessageText(parsed);
      if (!content) {
        throw new LLMError("LLM API returned an empty completion content.", {
          status: response.status,
          responseBody: responseText,
        });
      }

      return {
        content,
        model: parsed.model ?? this.model,
        usage: parsed.usage
          ? {
              promptTokens: parsed.usage.prompt_tokens,
              completionTokens: parsed.usage.completion_tokens,
              totalTokens: parsed.usage.total_tokens,
            }
          : undefined,
      };
    } catch (err) {
      if (err instanceof LLMError) {
        throw err;
      }
      const isAbort = err instanceof Error && err.name === "AbortError";
      throw new LLMError(
        isAbort
          ? `LLM API request timed out after ${this.timeoutMs}ms`
          : `LLM API network error: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    } finally {
      clearTimeout(timer);
    }
  }

  async complete(request: LLMCompletionRequest): Promise<LLMCompletionResponse> {
    const fallbackChain: ResponseFormatMode[] = request.jsonSchema
      ? ["json_schema", "json_object", "none"]
      : request.expectJson
        ? ["json_object", "none"]
        : ["none"];

    let lastError: unknown;
    for (let i = 0; i < fallbackChain.length; i += 1) {
      const mode = fallbackChain[i]!;
      try {
        return await this.sendRequest(request, mode);
      } catch (err) {
        lastError = err;
        const canFallback =
          i < fallbackChain.length - 1 &&
          err instanceof LLMError &&
          (err.status === 400 || err.status === 422);
        if (!canFallback) {
          throw err;
        }
      }
    }

    throw lastError;
  }

  async completeJson<T>(request: LLMJsonRequest<T>): Promise<T> {
    const response = await this.complete({
      ...request,
      expectJson: true,
    });
    return parseJsonResponse<T>(response.content, request.validate);
  }
}

export function createProviderFromEnv(
  overrides: OpenAICompatibleConfig = {},
): OpenAICompatibleProvider {
  return new OpenAICompatibleProvider({
    ...resolveProviderConfigFromEnv(),
    ...overrides,
  });
}
