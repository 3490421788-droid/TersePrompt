import { describe, expect, it } from "vitest";
import { buildAnalyzeMessages, buildRefineMessages } from "../src/engine/prompts.js";
import { analyzePrompt, refinePrompt } from "../src/engine/refiner.js";
import type {
  LLMCompletionRequest,
  LLMCompletionResponse,
  LLMJsonRequest,
  LLMProvider,
  ProjectContext,
} from "../src/types.js";
import { parseJsonResponse } from "../src/llm/provider.js";

const MOCK_CONTEXT: ProjectContext = {
  rootName: "demo-api",
  rootPath: "/repo/demo-api",
  files: ["package.json", "src/routes/login.ts", "src/server.ts", "tests/login.test.ts"],
  directoryTree: [
    "src/",
    "  routes/",
    "    login.ts",
    "  server.ts",
    "tests/",
    "  login.test.ts",
    "package.json",
  ].join("\n"),
  truncated: false,
  totalFilesScanned: 4,
  excludedSummary: {
    ignoredByGitignore: 0,
    excludedByDefault: 2,
    excludedSensitive: 1,
  },
  techStack: {
    languages: ["TypeScript"],
    frameworks: ["Express", "Vitest"],
    packageManagers: ["pnpm"],
    dependencies: ["express"],
    devDependencies: ["typescript", "vitest"],
    scripts: { build: "tsc", test: "vitest run" },
    testCommand: "pnpm test",
    buildCommand: "pnpm build",
    manifestsFound: ["package.json"],
  },
  scannedAt: "2026-11-25T00:00:00.000Z",
  estimatedTokens: 120,
};

function createMockProvider(responses: string[]): LLMProvider {
  let cursor = 0;
  return {
    async complete(_request: LLMCompletionRequest): Promise<LLMCompletionResponse> {
      const content = responses[cursor] ?? responses[responses.length - 1] ?? "";
      cursor += 1;
      return { content, model: "mock" };
    },
    async completeJson<T>(request: LLMJsonRequest<T>): Promise<T> {
      const res = await this.complete(request);
      return parseJsonResponse<T>(res.content, request.validate);
    },
  };
}

describe("two-stage refinement engine (analyzePrompt & refinePrompt)", () => {
  it("clamps questions to at most 3, guarantees valid defaultOption, and drops hallucinated files", async () => {
    const provider = createMockProvider([
      JSON.stringify({
        needsClarification: true,
        ambiguityScore: 0.82,
        reasoning: "未指定限流存储介质、维度及超限响应策略。",
        detectedIntent: "为登录接口添加限流",
        suggestedTargetFiles: ["src/routes/login.ts", "src/does/not/exist.ts"],
        questions: [
          {
            id: "q1",
            dimension: "tech_choice",
            question: "限流计数存储方式？",
            options: [
              { id: "A", label: "进程内内存（零依赖）", recommended: true },
              { id: "B", label: "Redis 分布式存储", recommended: false },
            ],
            defaultOption: "A",
          },
          {
            id: "q2",
            dimension: "scope",
            question: "限流维度？",
            options: [
              { id: "A", label: "按 IP + 用户名组合" },
              { id: "B", label: "仅按 IP" },
              { id: "C", label: "仅按用户名" },
              { id: "D", label: "多余第四选项应被截断" },
            ],
            defaultOption: "A",
          },
          {
            id: "q3",
            dimension: "error_handling",
            question: "触发限流后的响应？",
            options: [
              { id: "A", label: "返回 429 + Retry-After", recommended: true },
              { id: "B", label: "返回 403 通用拒绝" },
            ],
            defaultOption: "A",
          },
          {
            id: "q4",
            dimension: "other",
            question: "第 4 个问题应被截断",
            options: [
              { id: "A", label: "是" },
              { id: "B", label: "否" },
            ],
            defaultOption: "A",
          },
        ],
      }),
    ]);

    const result = await analyzePrompt("给登录加个限流", MOCK_CONTEXT, provider);

    expect(result.needsClarification).toBe(true);
    expect(result.questions).toHaveLength(3);
    expect(result.questions[1]?.options).toHaveLength(3);
    expect(result.suggestedTargetFiles).toEqual(["src/routes/login.ts"]);
    for (const q of result.questions) {
      expect(q.options.some((o) => o.id === q.defaultOption && o.recommended)).toBe(true);
    }
  });

  it("marks needsClarification=false and returns empty questions when prompt is clear", async () => {
    const provider = createMockProvider([
      JSON.stringify({
        needsClarification: false,
        ambiguityScore: 0.1,
        reasoning: "目标文件、行为和验证命令均已明确。",
        detectedIntent: "修正 login.ts 的密码长度校验",
        suggestedTargetFiles: ["src/routes/login.ts"],
        questions: [],
      }),
    ]);

    const result = await analyzePrompt(
      "把 src/routes/login.ts 里密码最小长度从 6 改成 8 并补单测",
      MOCK_CONTEXT,
      provider,
    );

    expect(result.needsClarification).toBe(false);
    expect(result.questions).toEqual([]);
  });

  it("forces needsClarification=false and clears questions when ambiguityScore < 0.55", async () => {
    const provider = createMockProvider([
      JSON.stringify({
        needsClarification: true,
        ambiguityScore: 0.42,
        reasoning: "Minor fixture preference.",
        detectedIntent: "为 login.ts 补充单元测试",
        suggestedTargetFiles: ["tests/login.test.ts"],
        questions: [
          {
            id: "q1",
            dimension: "Tech-Choice",
            question: "测试数据如何搭建？",
            options: [
              { id: "A", label: "tmpdir", recommended: true },
              { id: "B", label: "fixtures", recommended: false },
            ],
            defaultOption: "A",
          },
        ],
      }),
    ]);

    const result = await analyzePrompt(
      "给 tests/login.test.ts 补一个密码错误测试并跑 pnpm test",
      MOCK_CONTEXT,
      provider,
    );

    expect(result.ambiguityScore).toBe(0.42);
    expect(result.needsClarification).toBe(false);
    expect(result.questions).toEqual([]);
  });

  it("normalizes formatted dimension strings into valid enum values", async () => {
    const provider = createMockProvider([
      JSON.stringify({
        needsClarification: true,
        ambiguityScore: 0.72,
        reasoning: "Need failure strategy decision.",
        detectedIntent: "限流失败处理",
        suggestedTargetFiles: ["src/routes/login.ts"],
        questions: [
          {
            id: "q1",
            dimension: "Error-Handling",
            question: "超限后返回什么状态码？",
            options: [
              { id: "A", label: "429", recommended: true },
              { id: "B", label: "403", recommended: false },
            ],
            defaultOption: "A",
          },
        ],
      }),
    ]);

    const result = await analyzePrompt("给登录加限流", MOCK_CONTEXT, provider);
    expect(result.needsClarification).toBe(true);
    expect(result.questions[0]?.dimension).toBe("error_handling");
  });

  it("auto-retries once when Stage-2 output violates Anti-Fluff rules", async () => {
    const badDraft = `你是一位拥有20年经验的资深架构师。
<task>为登录接口加限流，阈值 [请在此填写]</task>
<target_files>- src/routes/login.ts</target_files>
<constraints>- 不破坏现有接口</constraints>
<acceptance_criteria>- pnpm test 通过</acceptance_criteria>`;

    const cleanDraft = `<task>
在 src/routes/login.ts 中为 POST /login 添加进程内滑动窗口限流，防止暴力破解。
</task>

<target_files>
- src/routes/login.ts
- src/middleware/rateLimit.ts (new)
- tests/login.test.ts
</target_files>

<constraints>
- 采用内存存储（不引入 Redis），按 IP + 用户名限流，每分钟最多 5 次失败请求。
- 超限时返回 HTTP 429 与 Retry-After 响应头，不改变正常登录返回结构。
</constraints>

<acceptance_criteria>
- 新增单元测试覆盖正常放行、超限 429 及窗口恢复。
- 执行 \`pnpm test\` 与 \`pnpm build\` 全部通过。
</acceptance_criteria>`;

    let callCount = 0;
    const provider: LLMProvider = {
      async complete(req: LLMCompletionRequest): Promise<LLMCompletionResponse> {
        callCount += 1;
        if (callCount === 1) {
          return { content: badDraft };
        }
        // Retry prompt should contain the detected violations
        const lastMsg = req.messages[req.messages.length - 1]?.content ?? "";
        expect(lastMsg).toContain("PERSONA_FLUFF");
        expect(lastMsg).toContain("BRACKET_PLACEHOLDER");
        return { content: cleanDraft };
      },
      async completeJson<T>(req: LLMJsonRequest<T>): Promise<T> {
        const res = await this.complete(req);
        return parseJsonResponse<T>(res.content, req.validate);
      },
    };

    const refined = await refinePrompt(
      "给登录加个限流",
      MOCK_CONTEXT,
      { "限流存储方式？": "A: 进程内内存" },
      provider,
    );

    expect(callCount).toBe(2);
    expect(refined.validation.valid).toBe(true);
    expect(refined.sections.targetFiles).toContain("src/routes/login.ts");
    expect(refined.estimatedTokens.refinedPrompt).toBeGreaterThan(0);
  });

  it("includes context relevance guardrails in both Stage-1 and Stage-2 system prompts", () => {
    const analyzeMsgs = buildAnalyzeMessages("帮我清理 C 盘", MOCK_CONTEXT);
    const refineMsgs = buildRefineMessages("帮我清理 C 盘", MOCK_CONTEXT);

    expect(analyzeMsgs[0]?.content).toContain("CONTEXT RELEVANCE GUARD");
    expect(analyzeMsgs[0]?.content).toContain("当前需求与挂载的项目上下文不匹配");
    expect(refineMsgs[0]?.content).toContain("CONTEXT RELEVANCE GUARD");
  });

  it("ignores projectContext in general mode, supports everyday dimensions, and auto-retries leaked XML", async () => {
    const analyzeMsgs = buildAnalyzeMessages("我想清理一下C盘，但是不想做高危操作", MOCK_CONTEXT, 3, "general");
    const refineMsgs = buildRefineMessages("我想清理一下C盘，但是不想做高危操作", MOCK_CONTEXT, undefined, "general");

    // Project context & directory tree must NOT be injected in general mode
    expect(analyzeMsgs[1]?.content).not.toContain("<project_context>");
    expect(analyzeMsgs[1]?.content).not.toContain("src/routes/login.ts");
    expect(refineMsgs[1]?.content).not.toContain("<project_context>");
    expect(refineMsgs[1]?.content).not.toContain("src/routes/login.ts");

    const stage1Provider = createMockProvider([
      JSON.stringify({
        needsClarification: true,
        ambiguityScore: 0.76,
        reasoning: "需要明确不可删数据红线与输出形式。",
        detectedIntent: "安全清理 Windows C 盘空间",
        suggestedTargetFiles: ["src/routes/login.ts"], // should be stripped in general mode
        questions: [
          {
            id: "q1",
            dimension: "safety",
            question: "哪些文件绝对不能动？",
            options: [
              { id: "A", label: "个人文档与聊天记录一律不碰", recommended: true },
              { id: "B", label: "仅清理系统临时文件", recommended: false },
            ],
            defaultOption: "A",
          },
          {
            id: "q2",
            dimension: "format",
            question: "希望怎么呈现步骤？",
            options: [
              { id: "A", label: "按风险从低到高的分步清单", recommended: true },
              { id: "B", label: "精简 5 条快捷清单", recommended: false },
            ],
            defaultOption: "A",
          },
        ],
      }),
    ]);

    const analysis = await analyzePrompt(
      "我想清理一下C盘，但是不想做高危操作",
      MOCK_CONTEXT,
      stage1Provider,
      "general",
    );
    expect(analysis.needsClarification).toBe(true);
    expect(analysis.suggestedTargetFiles).toEqual([]);
    expect(analysis.questions.map((q) => q.dimension)).toEqual(["safety", "format"]);

    // Stage 2: first draft leaks XML & persona fluff, retry fixes into clean natural Markdown
    let calls = 0;
    const stage2Provider: LLMProvider = {
      async complete(req: LLMCompletionRequest): Promise<LLMCompletionResponse> {
        calls += 1;
        if (calls === 1) {
          expect(req.messages[1]?.content).not.toContain("<project_context>");
          return {
            content:
              "你是一位拥有20年经验的资深专家。\n<task>清理 C 盘空间</task>\n<constraints>不做高危操作</constraints>",
          };
        }
        const retryMsg = req.messages[req.messages.length - 1]?.content ?? "";
        expect(retryMsg).toContain("UNEXPECTED_XML_TAG");
        expect(retryMsg).toContain("PERSONA_FLUFF");
        return {
          content: `**目标**\n提供一份低风险、可逆的 Windows C 盘空间清理步骤。\n\n**要求与边界**\n- 个人文档、桌面与聊天记录一律不碰，仅清理系统临时文件与更新缓存。\n- 禁止修改注册表、强删系统目录或运行高危脚本。\n\n**输出格式**\n- 按风险从低到高分步列出操作路径与注意事项。`,
        };
      },
      async completeJson<T>(req: LLMJsonRequest<T>): Promise<T> {
        const res = await this.complete(req);
        return parseJsonResponse<T>(res.content, req.validate);
      },
    };

    const refined = await refinePrompt(
      "我想清理一下C盘，但是不想做高危操作",
      MOCK_CONTEXT,
      { q1: "A: 个人文档与聊天记录一律不碰" },
      stage2Provider,
      "general",
    );

    expect(calls).toBe(2);
    expect(refined.mode).toBe("general");
    expect(refined.validation.valid).toBe(true);
    expect(refined.estimatedTokens.projectContext).toBe(0);
    expect(refined.refinedPrompt).not.toContain("<task>");
    expect(refined.refinedPrompt).not.toContain("资深专家");
  });
});
