import { describe, expect, it } from "vitest";
import {
  LLMError,
  LLMParseError,
  OpenAICompatibleProvider,
  parseJsonResponse,
} from "../src/llm/provider.js";

describe("LLM JSON response parsing and fault tolerance", () => {
  it("parses clean JSON directly", () => {
    const result = parseJsonResponse<{ ok: boolean; count: number }>(
      '{"ok": true, "count": 2}',
    );
    expect(result).toEqual({ ok: true, count: 2 });
  });

  it("extracts JSON wrapped in markdown code fences", () => {
    const raw = "Here is the analysis:\n```json\n{\n  \"needsClarification\": false,\n  \"questions\": []\n}\n```";
    const result = parseJsonResponse<{ needsClarification: boolean; questions: unknown[] }>(raw);
    expect(result).toEqual({ needsClarification: false, questions: [] });
  });

  it("strips <think> reasoning tags and tolerates trailing commas", () => {
    const raw = `<think>
Let me reason about the user's request carefully.
Maybe they want rate limiting {not json}.
</think>
Sure, returning JSON:
{
  "needsClarification": true,
  "items": ["A", "B",],
}
Done.`;
    const result = parseJsonResponse<{ needsClarification: boolean; items: string[] }>(raw);
    expect(result).toEqual({ needsClarification: true, items: ["A", "B"] });
  });

  it("throws LLMParseError on unparseable content or schema validation failures", () => {
    expect(() => parseJsonResponse("No structured output here at all")).toThrow(LLMParseError);

    expect(() =>
      parseJsonResponse('{"needsClarification": "yes"}', (data) => {
        const obj = data as Record<string, unknown>;
        if (typeof obj.needsClarification !== "boolean") {
          throw new Error("needsClarification must be boolean");
        }
        return obj;
      }),
    ).toThrow(LLMParseError);
  });
});

describe("OpenAICompatibleProvider", () => {
  it("falls back from json_schema to json_object on HTTP 400", async () => {
    const seenResponseFormats: unknown[] = [];

    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      seenResponseFormats.push(body.response_format);

      if (seenResponseFormats.length === 1) {
        return new Response(
          JSON.stringify({ error: { message: "response_format json_schema is not supported" } }),
          { status: 400, statusText: "Bad Request" },
        );
      }

      return new Response(
        JSON.stringify({
          model: "mock-model",
          choices: [
            {
              message: {
                content: '{"status":"ok"}',
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const provider = new OpenAICompatibleProvider({
      apiKey: "test-key",
      baseUrl: "https://api.example.com/v1",
      model: "mock-model",
      fetchImpl: mockFetch,
    });

    const data = await provider.completeJson<{ status: string }>({
      messages: [{ role: "user", content: "Return JSON" }],
      jsonSchema: {
        name: "test_schema",
        schema: { type: "object", properties: { status: { type: "string" } } },
      },
    });

    expect(data).toEqual({ status: "ok" });
    expect(seenResponseFormats).toHaveLength(2);
    expect((seenResponseFormats[0] as { type: string }).type).toBe("json_schema");
    expect((seenResponseFormats[1] as { type: string }).type).toBe("json_object");
  });

  it("allows local Ollama endpoint without an API key and rejects missing key on remote URLs", async () => {
    const localFetch: typeof fetch = async (_input, init) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      expect(headers.Authorization).toBeUndefined();
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "local ok" } }],
        }),
        { status: 200 },
      );
    };

    const localProvider = new OpenAICompatibleProvider({
      apiKey: "",
      baseUrl: "http://localhost:11434/v1",
      model: "qwen2.5-coder:7b",
      fetchImpl: localFetch,
    });

    const localRes = await localProvider.complete({
      messages: [{ role: "user", content: "hi" }],
    });
    expect(localRes.content).toBe("local ok");

    const remoteProvider = new OpenAICompatibleProvider({
      apiKey: "",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4o-mini",
      fetchImpl: localFetch,
    });

    await expect(
      remoteProvider.complete({ messages: [{ role: "user", content: "hi" }] }),
    ).rejects.toThrow(LLMError);
  });

  it("produces clear CORS_OR_NETWORK errors on browser TypeError fetch failures", async () => {
    const corsFailFetch: typeof fetch = async () => {
      throw new TypeError("Failed to fetch");
    };

    const remoteProvider = new OpenAICompatibleProvider({
      apiKey: "test-key",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-flash",
      fetchImpl: corsFailFetch,
    });

    await expect(
      remoteProvider.complete({ messages: [{ role: "user", content: "hi" }] }),
    ).rejects.toMatchObject({
      name: "LLMError",
      code: "CORS_OR_NETWORK",
      message: expect.stringContaining("CORS"),
    });

    const ollamaProvider = new OpenAICompatibleProvider({
      baseUrl: "http://localhost:11434/v1",
      model: "qwen2.5-coder:7b",
      fetchImpl: corsFailFetch,
    });

    await expect(
      ollamaProvider.testConnection(),
    ).rejects.toMatchObject({
      name: "LLMError",
      code: "CORS_OR_NETWORK",
      message: expect.stringContaining("OLLAMA_ORIGINS"),
    });
  });

  it("verifies connection via /models and falls back to minimal completion on 404", async () => {
    const modelsOkFetch: typeof fetch = async (input) => {
      expect(String(input)).toBe("https://api.deepseek.com/v1/models");
      return new Response(JSON.stringify({ data: [{ id: "deepseek-flash" }] }), { status: 200 });
    };

    const p1 = new OpenAICompatibleProvider({
      apiKey: "sk-test",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-flash",
      fetchImpl: modelsOkFetch,
    });
    const res1 = await p1.testConnection();
    expect(res1.ok).toBe(true);
    expect(res1.checkedVia).toBe("models");

    let calls = 0;
    const fallbackFetch: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) {
        return new Response("not found", { status: 404, statusText: "Not Found" });
      }
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "OK" } }] }),
        { status: 200 },
      );
    };

    const p2 = new OpenAICompatibleProvider({
      apiKey: "sk-test",
      baseUrl: "https://custom-proxy.example.com/v1",
      model: "custom-model",
      fetchImpl: fallbackFetch,
    });
    const res2 = await p2.testConnection();
    expect(res2.ok).toBe(true);
    expect(res2.checkedVia).toBe("completion");
  });
});
