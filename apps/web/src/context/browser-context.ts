import {
  buildCompactTree,
  detectTechStackFromManifests,
  estimateTokens,
  formatProjectContextForPrompt,
  isDefaultExcludedPath,
  isSensitivePath,
  type ExcludedSummary,
  type ManifestInput,
  type ManifestKind,
  type ProjectContext,
  type TechStackInfo,
  type WorkspacePackageInfo,
} from "@terseprompt/core/browser";
import type { SelectedDirectoryFile } from "../platform/adapter";

export interface BrowserScanOptions {
  maxDepth?: number;
  maxFiles?: number;
  maxDependencies?: number;
}

const DEFAULT_MAX_DEPTH = 5;
const DEFAULT_MAX_FILES = 120;

const ROOT_MANIFESTS: ManifestKind[] = [
  "package.json",
  "pyproject.toml",
  "Cargo.toml",
  "go.mod",
];

interface SimpleIgnoreRule {
  negated: boolean;
  dirOnly: boolean;
  regex: RegExp;
}

function escapeRegexChar(ch: string): string {
  return ch.replace(/[.+^${}()|[\]\\]/g, "\\$&");
}

function globToRegexSource(pattern: string): string {
  let out = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i]!;
    if (ch === "*") {
      if (pattern[i + 1] === "*") {
        if (pattern[i + 2] === "/") {
          out += "(?:.*/)?";
          i += 2;
        } else {
          out += ".*";
          i += 1;
        }
      } else {
        out += "[^/]*";
      }
    } else if (ch === "?") {
      out += "[^/]";
    } else {
      out += escapeRegexChar(ch);
    }
  }
  return out;
}

/**
 * Lightweight, zero-dependency pure-JS root .gitignore matcher for browser memory scans.
 */
export function compileSimpleGitignore(content: string): (relPosixPath: string) => boolean {
  const rules: SimpleIgnoreRule[] = [];

  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;

    let pattern = trimmed;
    let negated = false;
    if (pattern.startsWith("!")) {
      negated = true;
      pattern = pattern.slice(1);
    }
    if (!pattern) continue;

    const dirOnly = pattern.endsWith("/");
    if (dirOnly) {
      pattern = pattern.replace(/\/+$/, "");
    }

    const anchored = pattern.startsWith("/") || pattern.includes("/");
    if (pattern.startsWith("/")) {
      pattern = pattern.slice(1);
    }

    const body = globToRegexSource(pattern);
    const source = dirOnly
      ? anchored
        ? `^${body}(?:/.*)?$`
        : `(?:^|/)${body}(?:/.*)?$`
      : anchored
        ? `^${body}(?:/.*)?$`
        : `(?:^|/)${body}(?:/.*)?$`;

    try {
      rules.push({ negated, dirOnly, regex: new RegExp(source) });
    } catch {
      continue;
    }
  }

  return (relPosixPath: string) => {
    let ignored = false;
    for (const rule of rules) {
      if (rule.regex.test(relPosixPath)) {
        ignored = !rule.negated;
      }
    }
    return ignored;
  };
}

function normalizePosix(rawPath: string): string {
  return rawPath
    .replace(/\\/g, "/")
    .replace(/^\/+/, "")
    .replace(/^\.\//, "");
}

function detectSharedRootFolder(paths: string[]): string | null {
  if (paths.length === 0) return null;
  let shared: string | null = null;
  for (const p of paths) {
    const slashIdx = p.indexOf("/");
    if (slashIdx <= 0) return null;
    const first = p.slice(0, slashIdx);
    if (shared === null) {
      shared = first;
    } else if (shared !== first) {
      return null;
    }
  }
  return shared;
}

function emptyTechStack(): TechStackInfo {
  return {
    languages: [],
    frameworks: [],
    packageManagers: [],
    dependencies: [],
    devDependencies: [],
    scripts: {},
    manifestsFound: [],
  };
}

export function createEmptyProjectContext(rootName = "workspace"): ProjectContext {
  const base: ProjectContext = {
    rootName,
    rootPath: rootName,
    directoryTree: "(未提供本地目录结构)",
    files: [],
    truncated: false,
    totalFilesScanned: 0,
    excludedSummary: {
      ignoredByGitignore: 0,
      excludedByDefault: 0,
      excludedSensitive: 0,
    },
    techStack: emptyTechStack(),
    scannedAt: new Date().toISOString(),
    estimatedTokens: 0,
  };
  base.estimatedTokens = estimateTokens(formatProjectContextForPrompt(base));
  return base;
}

/**
 * Pure browser-memory project context builder from webkitdirectory File entries.
 * Never uploads files anywhere; strictly filters sensitive secrets (.env*, *.pem, *.key),
 * default noise (node_modules, .git, dist, lockfiles), and root .gitignore patterns.
 */
export async function buildContextFromDirectoryEntries(
  entries: SelectedDirectoryFile[],
  options: BrowserScanOptions = {},
): Promise<ProjectContext> {
  const maxDepth = Math.max(0, options.maxDepth ?? DEFAULT_MAX_DEPTH);
  const maxFiles = Math.max(1, options.maxFiles ?? DEFAULT_MAX_FILES);

  const normalizedEntries = entries
    .map((entry) => ({
      rawPath: normalizePosix(entry.relativePath),
      readText: entry.readText,
    }))
    .filter((entry) => entry.rawPath.length > 0);

  const sharedRoot = detectSharedRootFolder(normalizedEntries.map((e) => e.rawPath));
  const rootName = sharedRoot ?? "local-project";

  const relativeEntries = normalizedEntries
    .map((entry) => ({
      relPath: sharedRoot ? entry.rawPath.slice(sharedRoot.length + 1) : entry.rawPath,
      readText: entry.readText,
    }))
    .filter((entry) => entry.relPath.length > 0);

  // Locate root .gitignore (without touching sensitive files)
  const gitignoreEntry = relativeEntries.find((e) => e.relPath === ".gitignore");
  const isGitignored = gitignoreEntry
    ? compileSimpleGitignore(await gitignoreEntry.readText().catch(() => ""))
    : () => false;

  const excludedSummary: ExcludedSummary = {
    ignoredByGitignore: 0,
    excludedByDefault: 0,
    excludedSensitive: 0,
  };

  const keptPaths: string[] = [];
  const entryByPath = new Map<string, () => Promise<string>>();
  let hasPnpmWorkspace = false;
  let truncated = false;
  let totalFilesScanned = 0;

  // Deterministic ordering before applying maxFiles cap
  relativeEntries.sort((a, b) => a.relPath.localeCompare(b.relPath));

  for (const entry of relativeEntries) {
    const relPath = entry.relPath;

    // 1. Security first: sensitive files are NEVER included or read
    if (isSensitivePath(relPath)) {
      excludedSummary.excludedSensitive += 1;
      continue;
    }

    // 2. Default exclusions (node_modules, .git, dist, lockfiles, binaries)
    if (isDefaultExcludedPath(relPath, false)) {
      excludedSummary.excludedByDefault += 1;
      continue;
    }

    // 3. Root .gitignore rules
    if (isGitignored(relPath)) {
      excludedSummary.ignoredByGitignore += 1;
      continue;
    }

    // 4. Depth cap (depth 0 = root files, depth 1 = 1 subdir deep, etc.)
    const depth = relPath.split("/").length - 1;
    if (depth > maxDepth) {
      truncated = true;
      continue;
    }

    if (relPath === "pnpm-workspace.yaml") {
      hasPnpmWorkspace = true;
    }

    totalFilesScanned += 1;
    entryByPath.set(relPath, entry.readText);
    if (keptPaths.length < maxFiles) {
      keptPaths.push(relPath);
    } else {
      truncated = true;
    }
  }

  // Read ONLY known manifest files purely in local memory
  const manifests: ManifestInput[] = [];
  for (const kind of ROOT_MANIFESTS) {
    const reader = entryByPath.get(kind);
    if (reader) {
      const content = await reader().catch(() => null);
      if (content !== null) {
        manifests.push({ kind, path: kind, content, isRoot: true });
      }
    }
  }

  const subManifestPaths = Array.from(entryByPath.keys())
    .filter((p) => /^(packages|apps|libs)\/[^/]+\/package\.json$/.test(p))
    .slice(0, 12);

  for (const relPath of subManifestPaths) {
    const reader = entryByPath.get(relPath);
    if (reader) {
      const content = await reader().catch(() => null);
      if (content !== null) {
        manifests.push({ kind: "package.json", path: relPath, content, isRoot: false });
      }
    }
  }

  const techStack = detectTechStackFromManifests(manifests, {
    maxDependencies: options.maxDependencies ?? 25,
    hasPnpmWorkspace,
  });

  const directoryTree = buildCompactTree(keptPaths);
  const ctx: ProjectContext = {
    rootName,
    rootPath: rootName,
    directoryTree,
    files: keptPaths,
    truncated,
    totalFilesScanned,
    excludedSummary,
    techStack,
    scannedAt: new Date().toISOString(),
    estimatedTokens: 0,
  };

  ctx.estimatedTokens = estimateTokens(formatProjectContextForPrompt(ctx));
  return ctx;
}

function parseIndentedTreePaths(treeBlock: string): string[] {
  const files: string[] = [];
  const stack: Array<{ indent: number; name: string }> = [];

  for (const rawLine of treeBlock.split(/\r?\n/)) {
    if (!rawLine.trim()) continue;
    // Strip ASCII/box-drawing prefixes if user pasted `tree` output
    const cleanedLine = rawLine.replace(/[│├└─]/g, " ");
    const indent = cleanedLine.length - cleanedLine.trimStart().length;
    const token = cleanedLine.trim();
    if (!token || token === "(empty)") continue;

    while (stack.length > 0 && stack[stack.length - 1]!.indent >= indent) {
      stack.pop();
    }

    if (token.endsWith("/")) {
      stack.push({ indent, name: token.slice(0, -1) });
    } else if (token.includes("/") && stack.length === 0) {
      // Plain flat relative path list like `packages/cli/src/index.ts`
      const normalized = normalizePosix(token.replace(/^[-*]\s+/, ""));
      if (normalized && !isSensitivePath(normalized)) {
        files.push(normalized);
      }
    } else {
      const fullPath = [...stack.map((s) => s.name), token].join("/");
      if (fullPath && !isSensitivePath(fullPath)) {
        files.push(fullPath);
      }
    }
  }

  return Array.from(new Set(files)).sort((a, b) => a.localeCompare(b));
}

function parseTagBody(text: string, tag: string): string | null {
  const match = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i").exec(text);
  return match?.[1] ?? null;
}

function splitCsv(value: string): string[] {
  return value
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseTechStackBlock(block: string): TechStackInfo {
  const stack = emptyTechStack();
  for (const rawLine of block.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const colonIdx = line.indexOf(":");
    if (colonIdx <= 0) continue;
    const key = line.slice(0, colonIdx).trim().toLowerCase();
    const val = line.slice(colonIdx + 1).trim();
    if (!val) continue;

    switch (key) {
      case "languages":
        stack.languages = splitCsv(val);
        break;
      case "module_type":
        if (/module|esm/i.test(val)) stack.moduleType = "module";
        else if (/commonjs|cjs/i.test(val)) stack.moduleType = "commonjs";
        break;
      case "frameworks":
        stack.frameworks = splitCsv(val);
        break;
      case "package_managers":
        stack.packageManagers = splitCsv(val);
        break;
      case "workspace_packages": {
        const pkgs: WorkspacePackageInfo[] = [];
        for (const item of splitCsv(val)) {
          const m = /^(.+?)\s*\((.+?)\)$/.exec(item);
          if (m?.[1] && m[2]) {
            pkgs.push({ name: m[1].trim(), path: m[2].trim() });
          }
        }
        if (pkgs.length > 0) stack.workspacePackages = pkgs;
        break;
      }
      case "dependencies":
        stack.dependencies = splitCsv(val);
        break;
      case "dev_dependencies":
        stack.devDependencies = splitCsv(val);
        break;
      case "test_command":
        stack.testCommand = val;
        break;
      case "build_command":
        stack.buildCommand = val;
        break;
      case "scripts": {
        for (const pair of val.split(";")) {
          const m = /^\s*([^=]+?)="([^"]*)"\s*$/.exec(pair);
          if (m?.[1] && m[2] !== undefined) {
            stack.scripts[m[1].trim()] = m[2];
          }
        }
        break;
      }
    }
  }
  return stack;
}

/**
 * Parses either pasted `tprompt --dry-run` XML output or a raw pasted directory tree / file list
 * into a structured ProjectContext usable by `@terseprompt/core/browser`.
 */
export function buildContextFromManualText(rawText: string): ProjectContext {
  const trimmed = rawText.trim();
  if (!trimmed) {
    return createEmptyProjectContext();
  }

  const rootNameMatch = /<project_context\b[^>]*\bname="([^"]+)"/i.exec(trimmed);
  const rootName = rootNameMatch?.[1]?.trim() || "pasted-project";

  const techBlock = parseTagBody(trimmed, "tech_stack");
  const treeBlock = parseTagBody(trimmed, "directory_tree");

  const techStack = techBlock ? parseTechStackBlock(techBlock) : emptyTechStack();
  const rawTreeSource = treeBlock ?? trimmed;
  const files = parseIndentedTreePaths(rawTreeSource);
  const directoryTree = files.length > 0 ? buildCompactTree(files) : trimmed.slice(0, 3000);

  const ctx: ProjectContext = {
    rootName,
    rootPath: rootName,
    directoryTree,
    files,
    truncated: false,
    totalFilesScanned: files.length,
    excludedSummary: {
      ignoredByGitignore: 0,
      excludedByDefault: 0,
      excludedSensitive: 0,
    },
    techStack,
    scannedAt: new Date().toISOString(),
    estimatedTokens: 0,
  };

  ctx.estimatedTokens = estimateTokens(formatProjectContextForPrompt(ctx));
  return ctx;
}
