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

export type LLMErrorCode =
  | "CONFIG"
  | "HTTP"
  | "TIMEOUT"
  | "CORS_OR_NETWORK"
  | "INVALID_RESPONSE";

export class LLMError extends Error {
  readonly code: LLMErrorCode;
  readonly status?: number;
  readonly responseBody?: string;

  constructor(
    message: string,
    options?: {
      code?: LLMErrorCode;
      status?: number;
      responseBody?: string;
      cause?: unknown;
    },
  ) {
    super(message, { cause: options?.cause });
    this.name = "LLMError";
    this.code = options?.code ?? (options?.status !== undefined ? "HTTP" : "CONFIG");
    this.status = options?.status;
    this.responseBody = options?.responseBody;
  }
}

export interface ConnectionTestResult {
  ok: true;
  latencyMs: number;
  model: string;
  checkedVia: "models" | "completion";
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

export function normalizeModelsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (trimmed.endsWith("/chat/completions")) {
    return `${trimmed.slice(0, -"/chat/completions".length)}/models`;
  }
  if (trimmed.endsWith("/models")) {
    return trimmed;
  }
  return `${trimmed}/models`;
}

function isBrowserRuntime(): boolean {
  return (
    typeof globalThis !== "undefined" &&
    typeof (globalThis as { window?: unknown }).window !== "undefined" &&
    typeof (globalThis as { document?: unknown }).document !== "undefined"
  );
}

function formatNetworkOrCorsMessage(url: string, baseUrl: string, rawMessage: string): string {
  const looksLikeCorsOrFetchFailure =
    /failed to fetch|networkerror|load failed|cors|fetch failed|econnrefused/i.test(rawMessage);

  if (looksLikeCorsOrFetchFailure) {
    if (isLocalBaseUrl(baseUrl)) {
      return (
        `无法连接到本地模型接口 "${url}"（网络拒绝或浏览器 CORS 拦截）。` +
        `请确认本地服务已启动，且允许浏览器跨域访问（例如 Ollama 需设置 OLLAMA_ORIGINS=*）。`
      );
    }
    return (
      `请求 "${url}" 失败，可能由网络连接异常或浏览器 CORS 策略拦截导致（${rawMessage}）。` +
      `请检查 Base URL 是否正确、网络是否通畅，或确认该服务商支持浏览器直接调用（如 DeepSeek / OpenRouter / Gemini OpenAI 兼容接口）。`
    );
  }

  return `LLM API network error (${url}): ${rawMessage}`;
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
    this.apiKey = config.apiKey !== undefined ? config.apiKey.trim() || undefined : envDefaults.apiKey;
    this.baseUrl =
      (config.baseUrl !== undefined ? config.baseUrl.trim() : undefined) ||
      envDefaults.baseUrl ||
      DEFAULT_BASE_URL;
    this.model =
      (config.model !== undefined ? config.model.trim() : undefined) ||
      envDefaults.model ||
      DEFAULT_MODEL;
    this.timeoutMs = config.timeoutMs ?? envDefaults.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.defaultHeaders = config.defaultHeaders ?? {};
    this.fetchImpl =
      config.fetchImpl ??
      (typeof globalThis.fetch === "function"
        ? globalThis.fetch.bind(globalThis)
        : globalThis.fetch);
  }

  private assertConfigured(): void {
    if (!this.fetchImpl) {
      throw new LLMError("Global fetch is unavailable in this runtime.", { code: "CONFIG" });
    }
    if (!this.apiKey && !isLocalBaseUrl(this.baseUrl)) {
      const guidance = isBrowserRuntime()
        ? `请在右上角“设置”中填写 API Key（或将 Base URL 指向本地 Ollama，如 http://localhost:11434/v1）。`
        : `Set TERSEPROMPT_API_KEY (or point TERSEPROMPT_BASE_URL to a local Ollama endpoint like http://localhost:11434/v1).`;
      throw new LLMError(
        `Missing TERSEPROMPT_API_KEY for remote endpoint "${this.baseUrl}". ${guidance}`,
        { code: "CONFIG" },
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
      const fetchFn = this.fetchImpl;
      const response = await fetchFn(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal: controller.signal,
      });

      const responseText = await response.text();
      if (!response.ok) {
        throw new LLMError(
          `LLM API request failed (${response.status} ${response.statusText}): ${responseText.slice(0, 300)}`,
          { code: "HTTP", status: response.status, responseBody: responseText },
        );
      }

      let parsed: ChatCompletionPayload;
      try {
        parsed = JSON.parse(responseText) as ChatCompletionPayload;
      } catch (err) {
        throw new LLMError(
          `LLM API returned non-JSON HTTP body: ${responseText.slice(0, 200)}`,
          {
            code: "INVALID_RESPONSE",
            status: response.status,
            responseBody: responseText,
            cause: err,
          },
        );
      }

      const content = extractMessageText(parsed);
      if (!content) {
        throw new LLMError("LLM API returned an empty completion content.", {
          code: "INVALID_RESPONSE",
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
      if (isAbort) {
        throw new LLMError(`LLM API request timed out after ${this.timeoutMs}ms`, {
          code: "TIMEOUT",
          cause: err,
        });
      }
      const rawMessage = err instanceof Error ? err.message : String(err);
      throw new LLMError(formatNetworkOrCorsMessage(url, this.baseUrl, rawMessage), {
        code: "CORS_OR_NETWORK",
        cause: err,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  /**
   * Verifies endpoint connectivity and credentials using a lightweight `/models`
   * probe first, falling back to a minimal 4-token chat completion when `/models`
   * is unsupported by a proxy.
   */
  async testConnection(): Promise<ConnectionTestResult> {
    this.assertConfigured();
    const startedAt = Date.now();
    const modelsUrl = normalizeModelsUrl(this.baseUrl);
    const headers: Record<string, string> = { ...this.defaultHeaders };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const controller = new AbortController();
    const probeTimeout = Math.min(this.timeoutMs, 15_000);
    const timer = setTimeout(() => controller.abort(), probeTimeout);

    try {
      const fetchFn = this.fetchImpl;
      const res = await fetchFn(modelsUrl, {
        method: "GET",
        headers,
        signal: controller.signal,
      });

      if (res.ok) {
        return {
          ok: true,
          latencyMs: Date.now() - startedAt,
          model: this.model,
          checkedVia: "models",
        };
      }

      // Some custom OpenAI-compatible gateways only expose /chat/completions
      if (res.status !== 404 && res.status !== 405) {
        const body = await res.text();
        throw new LLMError(
          `Connection test failed (${res.status} ${res.statusText}): ${body.slice(0, 240)}`,
          { code: "HTTP", status: res.status, responseBody: body },
        );
      }
    } catch (err) {
      if (err instanceof LLMError) {
        throw err;
      }
      const isAbort = err instanceof Error && err.name === "AbortError";
      if (isAbort) {
        throw new LLMError(`Connection test timed out after ${probeTimeout}ms`, {
          code: "TIMEOUT",
          cause: err,
        });
      }
      const rawMessage = err instanceof Error ? err.message : String(err);
      throw new LLMError(formatNetworkOrCorsMessage(modelsUrl, this.baseUrl, rawMessage), {
        code: "CORS_OR_NETWORK",
        cause: err,
      });
    } finally {
      clearTimeout(timer);
    }

    await this.complete({
      messages: [{ role: "user", content: "ping" }],
      maxTokens: 4,
      temperature: 0,
    });

    return {
      ok: true,
      latencyMs: Date.now() - startedAt,
      model: this.model,
      checkedVia: "completion",
    };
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
