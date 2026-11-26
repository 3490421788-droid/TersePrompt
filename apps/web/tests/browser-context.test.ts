import { describe, expect, it } from "vitest";
import {
  buildContextFromDirectoryEntries,
  buildContextFromManualText,
  compileSimpleGitignore,
} from "../src/context/browser-context.js";
import type { SelectedDirectoryFile } from "../src/platform/adapter.js";

function makeEntry(relativePath: string, content = ""): SelectedDirectoryFile {
  return {
    relativePath,
    readText: async () => content,
  };
}

describe("apps/web browser-context builder", () => {
  it("filters node_modules, .git, dist, lockfiles, .env*, *.pem, *.key, and root .gitignore rules in memory", async () => {
    let secretReadCalled = false;
    const entries: SelectedDirectoryFile[] = [
      makeEntry("demo-repo/.gitignore", "*.log\ncache/\n!keep.log\n!.env\n"),
      makeEntry(
        "demo-repo/package.json",
        JSON.stringify({
          name: "demo-repo",
          type: "module",
          packageManager: "pnpm@11.20.0",
          scripts: { test: "vitest run", build: "pnpm -r build" },
          devDependencies: { typescript: "^5.9.0", vitest: "^4.1.0" },
        }),
      ),
      makeEntry("demo-repo/pnpm-workspace.yaml", "packages:\n  - packages/*\n"),
      makeEntry(
        "demo-repo/packages/cli/package.json",
        JSON.stringify({
          name: "@demo/cli",
          type: "module",
          dependencies: { zod: "^3.25.0" },
        }),
      ),
      makeEntry("demo-repo/packages/cli/src/index.ts", "export {};"),
      makeEntry("demo-repo/keep.log", "keep"),
      makeEntry("demo-repo/debug.log", "ignore"),
      makeEntry("demo-repo/cache/tmp.json", "{}"),
      makeEntry("demo-repo/node_modules/pkg/index.js", ""),
      makeEntry("demo-repo/.git/HEAD", "ref: refs/heads/main"),
      makeEntry("demo-repo/dist/index.js", ""),
      makeEntry("demo-repo/pnpm-lock.yaml", ""),
      {
        relativePath: "demo-repo/.env",
        readText: async () => {
          secretReadCalled = true;
          return "SECRET=123";
        },
      },
      makeEntry("demo-repo/.env.local", "SECRET=456"),
      makeEntry("demo-repo/certs/server.pem", "PEM"),
      makeEntry("demo-repo/certs/private.key", "KEY"),
    ];

    const ctx = await buildContextFromDirectoryEntries(entries);

    expect(secretReadCalled).toBe(false);
    expect(ctx.rootName).toBe("demo-repo");
    expect(ctx.files).toEqual([
      ".gitignore",
      "keep.log",
      "package.json",
      "packages/cli/package.json",
      "packages/cli/src/index.ts",
      "pnpm-workspace.yaml",
    ]);
    expect(ctx.excludedSummary.excludedSensitive).toBe(4);
    expect(ctx.excludedSummary.excludedByDefault).toBe(4);
    expect(ctx.excludedSummary.ignoredByGitignore).toBe(2);
    expect(ctx.techStack.languages).toEqual(["TypeScript"]);
    expect(ctx.techStack.moduleType).toBe("module");
    expect(ctx.techStack.workspacePackages).toEqual([
      { name: "@demo/cli", path: "packages/cli", moduleType: "module" },
    ]);
    expect(ctx.techStack.testCommand).toBe("pnpm test");
    expect(ctx.estimatedTokens).toBeGreaterThan(0);
  });

  it("parses pasted tprompt --dry-run XML context snapshots accurately", () => {
    const dryRunSnippet = `
<project_context name="TersePrompt">
  <tech_stack>
    languages: TypeScript
    module_type: ESM ("type": "module")
    frameworks: Vitest, MCP SDK, Zod
    package_managers: pnpm
    workspace_packages: @terseprompt/cli (packages/cli), @terseprompt/core (packages/core)
    test_command: pnpm test
    build_command: pnpm build
  </tech_stack>
  <directory_tree files="3" truncated="false">
    packages/
      cli/
        src/
          args.ts
          index.ts
      core/
        src/
          browser.ts
  </directory_tree>
</project_context>
`;

    const ctx = buildContextFromManualText(dryRunSnippet);
    expect(ctx.rootName).toBe("TersePrompt");
    expect(ctx.techStack.languages).toEqual(["TypeScript"]);
    expect(ctx.techStack.moduleType).toBe("module");
    expect(ctx.techStack.workspacePackages).toEqual([
      { name: "@terseprompt/cli", path: "packages/cli" },
      { name: "@terseprompt/core", path: "packages/core" },
    ]);
    expect(ctx.techStack.testCommand).toBe("pnpm test");
    expect(ctx.files).toEqual([
      "packages/cli/src/args.ts",
      "packages/cli/src/index.ts",
      "packages/core/src/browser.ts",
    ]);
  });

  it("compiles simple .gitignore patterns including negation and directories", () => {
    const isIgnored = compileSimpleGitignore("*.tmp\nbuild_out/\n!important.tmp\n");
    expect(isIgnored("a.tmp")).toBe(true);
    expect(isIgnored("important.tmp")).toBe(false);
    expect(isIgnored("build_out/app.js")).toBe(true);
    expect(isIgnored("src/index.ts")).toBe(false);
  });
});
