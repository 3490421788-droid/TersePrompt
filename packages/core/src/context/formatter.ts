import type { ProjectContext } from "../types.js";

/**
 * Lightweight, deterministic token estimator supporting both English/code and CJK text.
 * - ASCII / Latin / code: ~4 chars per token
 * - CJK / non-ASCII ideographs: ~1.5 chars per token
 */
export function estimateTokens(text: string): number {
  if (!text) return 0;

  let cjkCount = 0;
  let otherCount = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    const isCjk =
      (code >= 0x4e00 && code <= 0x9fff) ||
      (code >= 0x3400 && code <= 0x4dbf) ||
      (code >= 0x3000 && code <= 0x303f) ||
      (code >= 0xff00 && code <= 0xffef);
    if (isCjk) {
      cjkCount += 1;
    } else {
      otherCount += 1;
    }
  }

  return Math.max(1, Math.ceil(cjkCount / 1.5 + otherCount / 4));
}

interface TreeNode {
  name: string;
  isDir: boolean;
  children: Map<string, TreeNode>;
}

function insertPath(root: TreeNode, posixPath: string): void {
  const parts = posixPath.split("/").filter(Boolean);
  let current = root;
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i]!;
    const isDir = i < parts.length - 1;
    let child = current.children.get(part);
    if (!child) {
      child = { name: part, isDir, children: new Map() };
      current.children.set(part, child);
    } else if (isDir) {
      child.isDir = true;
    }
    current = child;
  }
}

function renderTreeNode(node: TreeNode, depth: number, lines: string[]): void {
  const entries = Array.from(node.children.values()).sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  const indent = "  ".repeat(depth);
  for (const entry of entries) {
    if (entry.isDir) {
      lines.push(`${indent}${entry.name}/`);
      renderTreeNode(entry, depth + 1, lines);
    } else {
      lines.push(`${indent}${entry.name}`);
    }
  }
}

/**
 * Renders a compact, low-token 2-space indented directory tree from relative POSIX paths.
 */
export function buildCompactTree(relativePaths: string[]): string {
  if (relativePaths.length === 0) {
    return "(empty)";
  }

  const root: TreeNode = { name: "", isDir: true, children: new Map() };
  for (const p of relativePaths) {
    insertPath(root, p);
  }

  const lines: string[] = [];
  renderTreeNode(root, 0, lines);
  return lines.join("\n");
}

/**
 * Formats a ProjectContext into a compact XML block suitable for LLM prompts.
 */
export function formatProjectContextForPrompt(ctx: ProjectContext): string {
  const parts: string[] = [];
  parts.push(`<project_context name="${ctx.rootName}">`);

  const ts = ctx.techStack;
  const stackLines: string[] = [];
  if (ts.languages.length > 0) stackLines.push(`languages: ${ts.languages.join(", ")}`);
  if (ts.moduleType) {
    stackLines.push(
      `module_type: ${ts.moduleType === "module" ? 'ESM ("type": "module")' : 'CommonJS ("type": "commonjs")'}`,
    );
  }
  if (ts.frameworks.length > 0) stackLines.push(`frameworks: ${ts.frameworks.join(", ")}`);
  if (ts.packageManagers.length > 0) {
    stackLines.push(`package_managers: ${ts.packageManagers.join(", ")}`);
  }
  if (ts.workspacePackages && ts.workspacePackages.length > 0) {
    stackLines.push(
      `workspace_packages: ${ts.workspacePackages.map((pkg) => `${pkg.name} (${pkg.path})`).join(", ")}`,
    );
  }
  if (ts.dependencies.length > 0) {
    stackLines.push(`dependencies: ${ts.dependencies.join(", ")}`);
  }
  if (ts.devDependencies.length > 0) {
    stackLines.push(`dev_dependencies: ${ts.devDependencies.join(", ")}`);
  }
  if (ts.testCommand) stackLines.push(`test_command: ${ts.testCommand}`);
  if (ts.buildCommand) stackLines.push(`build_command: ${ts.buildCommand}`);

  const scriptEntries = Object.entries(ts.scripts).slice(0, 10);
  if (scriptEntries.length > 0) {
    stackLines.push(
      `scripts: ${scriptEntries.map(([k, v]) => `${k}="${v}"`).join("; ")}`,
    );
  }

  if (stackLines.length > 0) {
    parts.push("  <tech_stack>");
    for (const line of stackLines) {
      parts.push(`    ${line}`);
    }
    parts.push("  </tech_stack>");
  }

  parts.push(
    `  <directory_tree files="${ctx.files.length}" truncated="${ctx.truncated}">`,
  );
  for (const line of ctx.directoryTree.split("\n")) {
    parts.push(`    ${line}`);
  }
  parts.push("  </directory_tree>");

  if (ctx.git?.isGitRepo && (ctx.git.statusShort || ctx.git.diffStat || ctx.git.branch)) {
    parts.push(`  <git branch="${ctx.git.branch ?? "unknown"}">`);
    if (ctx.git.statusShort) {
      parts.push("    <status_short>");
      for (const line of ctx.git.statusShort.split("\n")) {
        parts.push(`      ${line}`);
      }
      parts.push("    </status_short>");
    }
    if (ctx.git.diffStat) {
      parts.push("    <diff_stat>");
      for (const line of ctx.git.diffStat.split("\n")) {
        parts.push(`      ${line}`);
      }
      parts.push("    </diff_stat>");
    }
    parts.push("  </git>");
  }

  parts.push("</project_context>");
  return parts.join("\n");
}

/**
 * Generates a concise human-readable summary of the scanned project context.
 */
export function buildContextSummary(ctx: ProjectContext): string {
  const lang = ctx.techStack.languages.join("/") || "Unknown";
  const fw =
    ctx.techStack.frameworks.length > 0
      ? ` (${ctx.techStack.frameworks.join(", ")})`
      : "";
  const gitInfo = ctx.git?.isGitRepo
    ? `, git:${ctx.git.branch ?? "detached"}${ctx.git.statusShort ? " (dirty)" : " (clean)"}`
    : "";
  const testInfo = ctx.techStack.testCommand ? `, test: \`${ctx.techStack.testCommand}\`` : "";
  const truncInfo = ctx.truncated ? " [truncated]" : "";

  return `Project "${ctx.rootName}" | Stack: ${lang}${fw} | Files: ${ctx.files.length}${truncInfo}${testInfo}${gitInfo} | ~${ctx.estimatedTokens} tokens`;
}
