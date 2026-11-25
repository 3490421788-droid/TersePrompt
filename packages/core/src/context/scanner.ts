import { execFile } from "node:child_process";
import type { Dirent } from "node:fs";
import { access, readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import ignore, { type Ignore } from "ignore";
import type { ExcludedSummary, GitContext, ProjectContext, ScanOptions } from "../types.js";
import {
  buildCompactTree,
  estimateTokens,
  formatProjectContextForPrompt,
} from "./formatter.js";
import { isDefaultExcludedPath, isSensitivePath, sanitizeGitOutput } from "./security.js";
import {
  detectTechStackFromManifests,
  type ManifestInput,
  type ManifestKind,
} from "./tech-stack.js";

const execFileAsync = promisify(execFile);

const DEFAULT_MAX_DEPTH = 5;
const DEFAULT_MAX_FILES = 120;
const DEFAULT_MAX_DEPENDENCIES = 25;
const GIT_TIMEOUT_MS = 3000;

interface IgnoreLayer {
  baseDirPosix: string;
  matcher: Ignore;
}

function toPosixPath(p: string): string {
  return p.split(path.sep).join("/");
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await access(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function tryReadText(filePath: string, maxBytes = 256 * 1024): Promise<string | null> {
  try {
    const info = await stat(filePath);
    if (!info.isFile() || info.size > maxBytes) {
      return null;
    }
    return await readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

async function loadGitignoreLayer(
  dirAbsPath: string,
  baseDirPosix: string,
): Promise<IgnoreLayer | null> {
  const gitignorePath = path.join(dirAbsPath, ".gitignore");
  const content = await tryReadText(gitignorePath);
  if (content === null) {
    return null;
  }

  const matcher = ignore().add(content);
  return { baseDirPosix, matcher };
}

function isIgnoredByLayers(
  relPosixPath: string,
  isDirectory: boolean,
  layers: IgnoreLayer[],
): boolean {
  for (const layer of layers) {
    let relToLayer: string;
    if (layer.baseDirPosix === "") {
      relToLayer = relPosixPath;
    } else if (relPosixPath.startsWith(`${layer.baseDirPosix}/`)) {
      relToLayer = relPosixPath.slice(layer.baseDirPosix.length + 1);
    } else {
      continue;
    }

    if (!relToLayer) continue;

    const candidate = isDirectory ? `${relToLayer}/` : relToLayer;
    if (layer.matcher.ignores(candidate)) {
      return true;
    }
  }
  return false;
}

async function runGitCommand(cwd: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", args, {
      cwd,
      timeout: GIT_TIMEOUT_MS,
      windowsHide: true,
      maxBuffer: 512 * 1024,
    });
    return stdout;
  } catch {
    return null;
  }
}

async function scanGitContext(rootPath: string): Promise<GitContext> {
  const inside = await runGitCommand(rootPath, ["rev-parse", "--is-inside-work-tree"]);
  if (!inside || inside.trim() !== "true") {
    return {
      isGitRepo: false,
      statusShort: "",
      diffStat: "",
    };
  }

  const [branchRaw, statusRaw, diffStatRaw] = await Promise.all([
    runGitCommand(rootPath, ["rev-parse", "--abbrev-ref", "HEAD"]),
    runGitCommand(rootPath, ["status", "--short"]),
    runGitCommand(rootPath, ["diff", "--stat"]),
  ]);

  return {
    isGitRepo: true,
    branch: branchRaw?.trim() || undefined,
    statusShort: statusRaw ? sanitizeGitOutput(statusRaw, 40) : "",
    diffStat: diffStatRaw ? sanitizeGitOutput(diffStatRaw, 30) : "",
  };
}

const ROOT_MANIFEST_KINDS: ManifestKind[] = [
  "package.json",
  "pyproject.toml",
  "Cargo.toml",
  "go.mod",
];

async function collectManifests(
  rootPath: string,
  scannedFiles: string[],
): Promise<{ manifests: ManifestInput[]; hasPnpmWorkspace: boolean }> {
  const manifests: ManifestInput[] = [];
  const hasPnpmWorkspace = await fileExists(path.join(rootPath, "pnpm-workspace.yaml"));

  for (const kind of ROOT_MANIFEST_KINDS) {
    const content = await tryReadText(path.join(rootPath, kind));
    if (content !== null) {
      manifests.push({ kind, path: kind, content, isRoot: true });
    }
  }

  // Enrich monorepo tech stack by reading workspace sub-package manifests discovered in scan
  const subPackagePaths = scannedFiles
    .filter((f) => /^(packages|apps|libs)\/[^/]+\/package\.json$/.test(f))
    .slice(0, 12);

  for (const relPath of subPackagePaths) {
    const content = await tryReadText(path.join(rootPath, relPath));
    if (content !== null) {
      manifests.push({
        kind: "package.json",
        path: relPath,
        content,
        isRoot: false,
      });
    }
  }

  return { manifests, hasPnpmWorkspace };
}

/**
 * Scans a local repository to build a compact, token-efficient ProjectContext.
 * Strictly respects .gitignore, excludes default noise & lockfiles, and never leaks
 * sensitive files (.env*, *.pem, *.key, etc.).
 *
 * NOTE: This module is the ONLY place in @terseprompt/core coupled to Node fs/child_process.
 */
export async function scanProject(
  targetPath: string,
  options: ScanOptions = {},
): Promise<ProjectContext> {
  const rootPath = path.resolve(targetPath);
  const rootStat = await stat(rootPath);
  if (!rootStat.isDirectory()) {
    throw new Error(`Workspace path is not a directory: ${rootPath}`);
  }

  const maxDepth = Math.max(0, options.maxDepth ?? DEFAULT_MAX_DEPTH);
  const maxFiles = Math.max(1, options.maxFiles ?? DEFAULT_MAX_FILES);
  const maxDependencies = options.maxDependencies ?? DEFAULT_MAX_DEPENDENCIES;
  const includeGit = options.includeGit ?? true;

  const files: string[] = [];
  const excludedSummary: ExcludedSummary = {
    ignoredByGitignore: 0,
    excludedByDefault: 0,
    excludedSensitive: 0,
  };
  let truncated = false;
  let totalFilesScanned = 0;

  const initialLayers: IgnoreLayer[] = [];
  if (options.extraIgnorePatterns && options.extraIgnorePatterns.length > 0) {
    initialLayers.push({
      baseDirPosix: "",
      matcher: ignore().add(options.extraIgnorePatterns),
    });
  }

  const rootGitignore = await loadGitignoreLayer(rootPath, "");
  if (rootGitignore) {
    initialLayers.push(rootGitignore);
  }

  async function walk(
    currentAbsDir: string,
    currentRelPosix: string,
    depth: number,
    layers: IgnoreLayer[],
  ): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await readdir(currentAbsDir, { withFileTypes: true });
    } catch {
      return;
    }

    entries.sort((a, b) => {
      if (a.isDirectory() !== b.isDirectory()) {
        return a.isDirectory() ? -1 : 1;
      }
      return a.name.localeCompare(b.name);
    });

    for (const entry of entries) {
      const entryRelPosix = currentRelPosix
        ? `${currentRelPosix}/${entry.name}`
        : entry.name;
      const entryAbsPath = path.join(currentAbsDir, entry.name);
      const isDir = entry.isDirectory();

      // Skip symbolic links to avoid infinite loops or escaping the workspace
      if (entry.isSymbolicLink()) {
        continue;
      }

      // 1. Security first: sensitive files are NEVER included, even if negated in .gitignore
      if (!isDir && isSensitivePath(entryRelPosix)) {
        excludedSummary.excludedSensitive += 1;
        continue;
      }

      // 2. Default exclusions (node_modules, .git, dist, lockfiles, binaries)
      if (isDefaultExcludedPath(entryRelPosix, isDir)) {
        excludedSummary.excludedByDefault += 1;
        continue;
      }

      // 3. Respect .gitignore (root + nested) & extraIgnorePatterns
      if (isIgnoredByLayers(entryRelPosix, isDir, layers)) {
        excludedSummary.ignoredByGitignore += 1;
        continue;
      }

      if (isDir) {
        if (depth >= maxDepth) {
          truncated = true;
          continue;
        }
        const nestedLayer = await loadGitignoreLayer(entryAbsPath, entryRelPosix);
        const nextLayers = nestedLayer ? [...layers, nestedLayer] : layers;
        await walk(entryAbsPath, entryRelPosix, depth + 1, nextLayers);
      } else if (entry.isFile()) {
        totalFilesScanned += 1;
        if (files.length < maxFiles) {
          files.push(toPosixPath(entryRelPosix));
        } else {
          truncated = true;
        }
      }
    }
  }

  await walk(rootPath, "", 0, initialLayers);
  files.sort((a, b) => a.localeCompare(b));

  const [{ manifests, hasPnpmWorkspace }, git] = await Promise.all([
    collectManifests(rootPath, files),
    includeGit ? scanGitContext(rootPath) : Promise.resolve(undefined),
  ]);

  const techStack = detectTechStackFromManifests(manifests, {
    maxDependencies,
    hasPnpmWorkspace,
  });

  const directoryTree = buildCompactTree(files);
  const rootName = path.basename(rootPath) || rootPath;

  const contextWithoutTokens: ProjectContext = {
    rootName,
    rootPath,
    directoryTree,
    files,
    truncated,
    totalFilesScanned,
    excludedSummary,
    techStack,
    git,
    scannedAt: new Date().toISOString(),
    estimatedTokens: 0,
  };

  const formatted = formatProjectContextForPrompt(contextWithoutTokens);
  contextWithoutTokens.estimatedTokens = estimateTokens(formatted);

  return contextWithoutTokens;
}
