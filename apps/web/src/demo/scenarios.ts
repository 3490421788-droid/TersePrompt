import {
  buildContextSummary,
  estimateTokens,
  extractXmlSections,
  validateRefinedPrompt,
  type AnalyzeResult,
  type ClarificationAnswers,
  type ProjectContext,
  type RefineResult,
} from "@terseprompt/core/browser";

export interface DemoScenario {
  id: string;
  tag: string;
  title: string;
  rawPrompt: string;
  analysis: AnalyzeResult;
  buildRefinedPrompt: (answers?: ClarificationAnswers) => string;
}

export const DEMO_PROJECT_CONTEXT: ProjectContext = {
  rootName: "TersePrompt",
  rootPath: "TersePrompt",
  files: [
    "package.json",
    "pnpm-workspace.yaml",
    "packages/core/package.json",
    "packages/core/src/types.ts",
    "packages/core/src/context/scanner.ts",
    "packages/core/src/context/security.ts",
    "packages/core/src/engine/refiner.ts",
    "packages/core/tests/scanner.test.ts",
    "packages/cli/package.json",
    "packages/cli/src/args.ts",
    "packages/cli/src/env.ts",
    "packages/cli/src/index.ts",
    "packages/cli/tests/args.test.ts",
    "packages/mcp/package.json",
    "packages/mcp/src/cache.ts",
    "packages/mcp/src/server.ts",
  ],
  directoryTree: [
    "packages/",
    "  cli/",
    "    src/",
    "      args.ts",
    "      env.ts",
    "      index.ts",
    "    tests/",
    "      args.test.ts",
    "    package.json",
    "  core/",
    "    src/",
    "      context/",
    "        scanner.ts",
    "        security.ts",
    "      engine/",
    "        refiner.ts",
    "      types.ts",
    "    tests/",
    "      scanner.test.ts",
    "    package.json",
    "  mcp/",
    "    src/",
    "      cache.ts",
    "      server.ts",
    "    package.json",
    "package.json",
    "pnpm-workspace.yaml",
  ].join("\n"),
  truncated: false,
  totalFilesScanned: 16,
  excludedSummary: {
    ignoredByGitignore: 0,
    excludedByDefault: 8,
    excludedSensitive: 2,
  },
  techStack: {
    languages: ["TypeScript"],
    moduleType: "module",
    frameworks: ["Vitest", "MCP SDK", "Zod"],
    packageManagers: ["pnpm"],
    workspacePackages: [
      { name: "@terseprompt/core", path: "packages/core", moduleType: "module" },
      { name: "@terseprompt/cli", path: "packages/cli", moduleType: "module" },
      { name: "@terseprompt/mcp", path: "packages/mcp", moduleType: "module" },
    ],
    dependencies: ["ignore", "@modelcontextprotocol/sdk", "zod"],
    devDependencies: ["@types/node", "typescript", "vitest"],
    scripts: {
      build: "pnpm -r build",
      typecheck: "pnpm -r typecheck",
      test: "vitest run",
    },
    testCommand: "pnpm test",
    buildCommand: "pnpm build",
    manifestsFound: ["package.json"],
  },
  scannedAt: "2026-11-26T00:00:00.000Z",
  estimatedTokens: 320,
};

function pickAnswer(
  answers: ClarificationAnswers | undefined,
  questionId: string,
  questionText: string,
  fallback: string,
): string {
  if (!answers) return fallback;
  return answers[questionId]?.trim() || answers[questionText]?.trim() || fallback;
}

export const DEMO_SCENARIOS: DemoScenario[] = [
  {
    id: "vague-scanner",
    tag: "模糊优化",
    title: "帮我优化一下扫描器，感觉现在不够稳",
    rawPrompt: "帮我优化一下扫描器，感觉现在不够稳",
    analysis: {
      needsClarification: true,
      ambiguityScore: 0.72,
      reasoning:
        "请求只说明“扫描器不够稳”，但失效模式（权限/符号链接容错、输出确定性、大仓库性能）与错误暴露策略属于高影响行为分叉，无法仅靠读源码安全推断。",
      detectedIntent: "增强 @terseprompt/core 本地目录扫描器的稳定性",
      suggestedTargetFiles: [
        "packages/core/src/context/scanner.ts",
        "packages/core/tests/scanner.test.ts",
      ],
      questions: [
        {
          id: "q1",
          dimension: "scope",
          question: "这次“不够稳”主要想解决扫描器的哪一类问题？",
          options: [
            {
              id: "A",
              label: "健壮性：权限拒绝、符号链接循环、超大/二进制文件等边界不崩溃",
              recommended: true,
            },
            {
              id: "B",
              label: "确定性：跨平台路径归一化与排序确保扫描结果稳定一致",
              recommended: false,
            },
            {
              id: "C",
              label: "性能：大仓库扫描速度与目录遍历上限优化",
              recommended: false,
            },
          ],
          defaultOption: "A",
        },
        {
          id: "q2",
          dimension: "error_handling",
          question: "遇到无法读取的目录或文件（EACCES / ELOOP / ENOENT）时如何表现？",
          options: [
            {
              id: "A",
              label: "跳过该项并收集 warnings 随结果返回，不中断整体扫描",
              recommended: true,
            },
            {
              id: "B",
              label: "静默跳过并保持既有返回字段完全不变",
              recommended: false,
            },
            {
              id: "C",
              label: "立即抛出带路径上下文的错误中止扫描",
              recommended: false,
            },
          ],
          defaultOption: "A",
        },
        {
          id: "q3",
          dimension: "acceptance",
          question: "希望怎样验证这次稳定性改动？",
          options: [
            {
              id: "A",
              label: "在 packages/core/tests/scanner.test.ts 补齐边界场景 Vitest 回归单测",
              recommended: true,
            },
            {
              id: "B",
              label: "仅修改实现并确保现有单测不退化",
              recommended: false,
            },
          ],
          defaultOption: "A",
        },
      ],
    },
    buildRefinedPrompt(answers) {
      const q1 = pickAnswer(
        answers,
        "q1",
        "这次“不够稳”主要想解决扫描器的哪一类问题？",
        "A: 健壮性：权限拒绝、符号链接循环、超大/二进制文件等边界不崩溃",
      );
      const q2 = pickAnswer(
        answers,
        "q2",
        "遇到无法读取的目录或文件（EACCES / ELOOP / ENOENT）时如何表现？",
        "A: 跳过该项并收集 warnings 随结果返回，不中断整体扫描",
      );
      const q3 = pickAnswer(
        answers,
        "q3",
        "希望怎样验证这次稳定性改动？",
        "A: 在 packages/core/tests/scanner.test.ts 补齐边界场景 Vitest 回归单测",
      );
      const addsWarnings = q2.startsWith("A") || q2.includes("warnings");

      return `<task>优化 packages/core/src/context/scanner.ts 的稳定性：聚焦「${q1.replace(/^[A-C]:\s*/, "")}」，并按「${q2.replace(/^[A-C]:\s*/, "")}」处理不可读条目。</task>

<target_files>
- packages/core/src/context/scanner.ts (扫描容错)${addsWarnings ? "\n- packages/core/src/types.ts (warnings 类型)" : ""}
- packages/core/tests/scanner.test.ts (回归用例)
</target_files>

<constraints>
- 仅在 \`@terseprompt/core\` 内改动，不修改 CLI/MCP 外部契约。
- 既有扫描输出字段保持向后兼容，不引入新第三方依赖。
- 不编造任意文件大小阈值或内部算法细节，按源码现有结构实现即可。
</constraints>

<acceptance_criteria>
- ${q3.replace(/^[A-C]:\s*/, "")}。
- 异常条目按约定策略处理，其余可读文件与目录树不受污染。
- \`pnpm test\`、\`pnpm typecheck\`、\`pnpm build\` 全部通过。
</acceptance_criteria>`;
    },
  },
  {
    id: "explicit-test",
    tag: "明确指令（跳过反问）",
    title: "给 scanner 的 .gitignore 过滤补嵌套目录单测",
    rawPrompt:
      "在 packages/core 的 scanner 里给 .gitignore 过滤加一个单元测试，覆盖嵌套目录，跑 pnpm test 验证",
    analysis: {
      needsClarification: false,
      ambiguityScore: 0.12,
      reasoning:
        "目标文件（packages/core/tests/scanner.test.ts）、覆盖场景（嵌套目录 .gitignore 过滤）及验证命令（pnpm test）均已明确；测试目录构造方式可由 Coding Agent 读取现有单测直接沿用，无需反问。",
      detectedIntent:
        "为 packages/core/src/context/scanner.ts 的 .gitignore 过滤逻辑补充嵌套目录单元测试并验证通过",
      suggestedTargetFiles: [
        "packages/core/tests/scanner.test.ts",
        "packages/core/src/context/scanner.ts",
      ],
      questions: [],
    },
    buildRefinedPrompt() {
      return `<task>在 packages/core/tests/scanner.test.ts 补充 .gitignore 过滤单元测试，覆盖嵌套目录中被忽略与保留的文件路径，随后运行 pnpm test 验证。</task>

<target_files>
- packages/core/tests/scanner.test.ts
</target_files>

<constraints>
- 仅新增测试用例，不修改 packages/core/src/context/scanner.ts 实现；若暴露缺陷先报告不擅自修改。
- 沿用现有测试临时目录创建与清理模式，不新增依赖。
</constraints>

<acceptance_criteria>
- 新增用例同时断言嵌套目录内命中规则的文件被排除、未命中文件被保留。
- 测试结束后临时目录清理干净无残留。
- \`pnpm test\` 全量通过。
</acceptance_criteria>`;
    },
  },
  {
    id: "implicit-cli-copy",
    tag: "隐含路径",
    title: "给 CLI 加一个自动复制到剪贴板的开关",
    rawPrompt: "给 CLI 加一个把最终结果自动复制到剪贴板的开关",
    analysis: {
      needsClarification: true,
      ambiguityScore: 0.62,
      reasoning:
        "需求定位清晰（@terseprompt/cli），但涉及三个调用方可见的高影响分叉：依赖选型（引入 clipboardy vs 零依赖调用系统命令）、参数默认值（--copy 默认关 vs 默认开）以及无剪贴板环境下的失败降级策略。",
      detectedIntent: "为 @terseprompt/cli 增加将最终输出复制到系统剪贴板的开关",
      suggestedTargetFiles: [
        "packages/cli/src/args.ts",
        "packages/cli/src/index.ts",
        "packages/cli/package.json",
        "packages/cli/tests/args.test.ts",
      ],
      questions: [
        {
          id: "q1",
          dimension: "tech_choice",
          question: "剪贴板写入采用哪种实现方案？",
          options: [
            {
              id: "A",
              label: "在 @terseprompt/cli 新增 clipboardy 依赖，跨平台开箱即用",
              recommended: true,
            },
            {
              id: "B",
              label: "零依赖：按平台调用 pbcopy / clip / xclip(wl-copy)",
              recommended: false,
            },
          ],
          defaultOption: "A",
        },
        {
          id: "q2",
          dimension: "compatibility",
          question: "参数命名与默认行为如何定义？",
          options: [
            {
              id: "A",
              label: "默认关闭，显式传入 --copy 时复制（不破坏现有默认行为）",
              recommended: true,
            },
            {
              id: "B",
              label: "默认开启复制，提供 --no-copy 关闭",
              recommended: false,
            },
          ],
          defaultOption: "A",
        },
        {
          id: "q3",
          dimension: "error_handling",
          question: "在无剪贴板环境（CI / SSH / 缺 xclip）复制失败时如何处理？",
          options: [
            {
              id: "A",
              label: "静默降级：stderr 输出单行警告，stdout 照常输出，退出码保持 0",
              recommended: true,
            },
            {
              id: "B",
              label: "严格失败：向 stderr 报错并以非零状态码退出",
              recommended: false,
            },
          ],
          defaultOption: "A",
        },
      ],
    },
    buildRefinedPrompt(answers) {
      const q1 = pickAnswer(
        answers,
        "q1",
        "剪贴板写入采用哪种实现方案？",
        "A: 在 @terseprompt/cli 新增 clipboardy 依赖，跨平台开箱即用",
      );
      const q2 = pickAnswer(
        answers,
        "q2",
        "参数命名与默认行为如何定义？",
        "A: 默认关闭，显式传入 --copy 时复制（不破坏现有默认行为）",
      );
      const q3 = pickAnswer(
        answers,
        "q3",
        "在无剪贴板环境（CI / SSH / 缺 xclip）复制失败时如何处理？",
        "A: 静默降级：stderr 输出单行警告，stdout 照常输出，退出码保持 0",
      );
      const useClipboardy = q1.startsWith("A") || /clipboardy/i.test(q1);
      const flagOptIn = q2.startsWith("A") || !/--no-copy/i.test(q2);
      const strictFail = q3.startsWith("B") || /非零|严格/.test(q3);

      return `<task>为 @terseprompt/cli 增加剪贴板复制开关（${flagOptIn ? "默认关闭，传 `--copy` 开启" : "默认开启，传 `--no-copy` 关闭"}），将最终输出结果写入系统剪贴板；复制不可用时${strictFail ? "向 stderr 报错并以非零退出码终止" : "向 stderr 输出单行警告并静默降级，stdout 与退出码 0 不变"}。</task>

<target_files>
- packages/cli/src/args.ts (参数解析)
- packages/cli/src/index.ts (复制与降级)${useClipboardy ? "\n- packages/cli/package.json (新增 clipboardy)" : ""}
- packages/cli/tests/args.test.ts (参数单测)
</target_files>

<constraints>
- ${useClipboardy ? "仅在 `@terseprompt/cli` 添加 `clipboardy` 依赖，直接使用其 ESM 入口（仓库为纯 ESM），不改 core/mcp。" : "保持零新增依赖，按平台调用原生剪贴板命令，不改 core/mcp。"}
- 仅复制最终结果主体，不复制进度日志与 stderr 输出。
- 同步更新 CLI help 文本说明新参数。
</constraints>

<acceptance_criteria>
- \`packages/cli/tests/args.test.ts\` 覆盖默认关闭与显式开关解析分支。
- 剪贴板可用时最终结果正确写入；异常时${strictFail ? "返回非零退出码并输出错误" : "仅输出单行 stderr 警告且退出码为 0"}。
- \`pnpm test\`、\`pnpm typecheck\`、\`pnpm build\` 全部通过。
</acceptance_criteria>`;
    },
  },
];

export function findMatchingDemoScenario(rawInput: string): DemoScenario | undefined {
  const normalized = rawInput.trim();
  return DEMO_SCENARIOS.find((s) => s.rawPrompt === normalized);
}

export function buildDemoRefineResult(
  scenario: DemoScenario,
  projectContext: ProjectContext,
  answers?: ClarificationAnswers,
): RefineResult {
  const refinedPrompt = scenario.buildRefinedPrompt(answers);
  const validation = validateRefinedPrompt(refinedPrompt);
  const sections = extractXmlSections(refinedPrompt);
  const contextSummary = buildContextSummary(projectContext);

  return {
    refinedPrompt,
    sections,
    contextSummary,
    estimatedTokens: {
      rawInput: estimateTokens(scenario.rawPrompt),
      projectContext: projectContext.estimatedTokens,
      refinedPrompt: estimateTokens(refinedPrompt),
    },
    validation,
  };
}
