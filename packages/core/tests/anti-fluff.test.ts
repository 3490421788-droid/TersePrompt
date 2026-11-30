import { describe, expect, it } from "vitest";
import {
  extractXmlSections,
  sanitizeRefinedPrompt,
  validateRefinedPrompt,
} from "../src/engine/anti-fluff.js";

const CLEAN_REFINED_PROMPT = `<task>
为登录接口添加基于 IP + 账号维度的滑动窗口限流，防止暴力破解密码。
</task>

<target_files>
- src/routes/auth.ts
- src/middleware/rateLimit.ts (new)
- tests/auth.test.ts
</target_files>

<constraints>
- 使用内存滑动窗口实现（无需引入 Redis），阈值默认每分钟 5 次失败请求。
- 超限时返回 HTTP 429 与 Retry-After 响应头，保持既有正常登录响应结构不变。
- 代码中使用 TypeScript strict 类型，例如 Record<string, number[]>，勿修改无关路由。
</constraints>

<acceptance_criteria>
- 连续 6 次错误密码登录返回 429，并在窗口过期后恢复正常。
- 运行 \`pnpm test\` 全部通过且新增限流单测覆盖正常/超限/窗口重置分支。
</acceptance_criteria>`;

describe("Anti-Fluff output validation and sanitization", () => {
  it("passes a clean structured XML prompt and does not false-positive on code brackets", () => {
    const result = validateRefinedPrompt(CLEAN_REFINED_PROMPT);
    expect(result.valid).toBe(true);
    expect(result.violations).toEqual([]);

    const sections = extractXmlSections(CLEAN_REFINED_PROMPT);
    expect(sections.task).toContain("滑动窗口限流");
    expect(sections.targetFiles).toEqual([
      "src/routes/auth.ts",
      "src/middleware/rateLimit.ts (new)",
      "tests/auth.test.ts",
    ]);
    expect(sections.constraints).toHaveLength(3);
    expect(sections.acceptanceCriteria).toHaveLength(2);
  });

  it("flags Chinese and English persona/roleplay fluff", () => {
    const cnFluff = `你是一位拥有20年经验的资深架构师，请完成以下任务：\n${CLEAN_REFINED_PROMPT}`;
    const cnResult = validateRefinedPrompt(cnFluff);
    expect(cnResult.valid).toBe(false);
    expect(cnResult.violations.some((v) => v.code === "PERSONA_FLUFF")).toBe(true);

    const enFluff = `You are a senior software architect with 15+ years of experience.\n${CLEAN_REFINED_PROMPT}`;
    const enResult = validateRefinedPrompt(enFluff);
    expect(enResult.valid).toBe(false);
    expect(enResult.violations.some((v) => v.code === "PERSONA_FLUFF")).toBe(true);
  });

  it("flags unfilled bracket placeholders in Chinese and English", () => {
    const withPlaceholders = CLEAN_REFINED_PROMPT.replace(
      "阈值默认每分钟 5 次失败请求。",
      "阈值为 [请在此填写限流阈值]，密钥来自 [YOUR_SECRET_KEY] 且 [TODO: confirm header]。",
    );

    const result = validateRefinedPrompt(withPlaceholders);
    expect(result.valid).toBe(false);
    const placeholderViolations = result.violations.filter(
      (v) => v.code === "BRACKET_PLACEHOLDER",
    );
    expect(placeholderViolations.length).toBeGreaterThanOrEqual(3);
  });

  it("flags missing required XML tags and conversational preamble/sign-off", () => {
    const badPrompt = `好的，以下是为您优化的提示词：
<task>修复登录超时</task>
<constraints>不要改动返回值</constraints>
希望这对你有帮助！`;

    const result = validateRefinedPrompt(badPrompt);
    expect(result.valid).toBe(false);
    const codes = result.violations.map((v) => v.code);
    expect(codes).toContain("MISSING_XML_TAG");
    expect(codes).toContain("PREAMBLE_OR_SIGNOFF");
  });

  it("sanitizes <think> blocks and outer markdown xml fences", () => {
    const wrapped = `<think>internal reasoning</think>\n\`\`\`xml\n${CLEAN_REFINED_PROMPT}\n\`\`\``;
    const sanitized = sanitizeRefinedPrompt(wrapped);
    expect(sanitized).toBe(CLEAN_REFINED_PROMPT);
    expect(validateRefinedPrompt(sanitized).valid).toBe(true);
  });

  it("validates general mode prompts: accepts clean Markdown and rejects leaked XML or roleplay fluff", () => {
    const cleanGeneral = `**目标**
提供一份安全、可逆的 Windows C 盘空间清理指南。

**要求与边界**
- 个人文档、桌面与聊天记录一律不碰，仅清理系统临时文件与更新缓存。
- 禁止修改注册表或删除系统核心目录。

**输出格式**
- 按风险从低到高列出分步清单，每步注明预计释放空间与注意事项。`;

    expect(validateRefinedPrompt(cleanGeneral, "general")).toEqual({
      valid: true,
      violations: [],
    });

    const leakedXml = `<task>清理 C 盘</task>\n<constraints>不要删系统文件</constraints>`;
    const xmlCheck = validateRefinedPrompt(leakedXml, "general");
    expect(xmlCheck.valid).toBe(false);
    expect(xmlCheck.violations.some((v) => v.code === "UNEXPECTED_XML_TAG")).toBe(true);

    const fluffyGeneral = `好的，以下是为您优化的提示词：
你是一位拥有20年经验的资深顾问，请帮我整理 [请填写主题]。
希望这对你有帮助！`;
    const fluffCheck = validateRefinedPrompt(fluffyGeneral, "general");
    expect(fluffCheck.valid).toBe(false);
    const codes = fluffCheck.violations.map((v) => v.code);
    expect(codes).toContain("PERSONA_FLUFF");
    expect(codes).toContain("BRACKET_PLACEHOLDER");
    expect(codes).toContain("PREAMBLE_OR_SIGNOFF");
  });
});
