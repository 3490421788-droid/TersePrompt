import path from "node:path";
import { scanProject, type ProjectContext, type ScanOptions } from "@terseprompt/core";

interface CacheEntry {
  context: ProjectContext;
  expiresAt: number;
}

const DEFAULT_CACHE_TTL_MS = 30_000;

export class ProjectContextCache {
  private readonly entries = new Map<string, CacheEntry>();
  private readonly ttlMs: number;

  constructor(ttlMs = DEFAULT_CACHE_TTL_MS) {
    this.ttlMs = Math.max(0, ttlMs);
  }

  private buildKey(workspacePath: string, options: ScanOptions): string {
    const resolved = path.resolve(workspacePath);
    return JSON.stringify([
      resolved,
      options.maxDepth ?? null,
      options.maxFiles ?? null,
      options.includeGit ?? true,
    ]);
  }

  async getOrScan(
    workspacePath: string,
    options: ScanOptions = {},
  ): Promise<ProjectContext> {
    if (this.ttlMs === 0) {
      return scanProject(workspacePath, options);
    }

    const key = this.buildKey(workspacePath, options);
    const now = Date.now();
    const cached = this.entries.get(key);
    if (cached && cached.expiresAt > now) {
      return cached.context;
    }

    const context = await scanProject(workspacePath, options);
    this.entries.set(key, {
      context,
      expiresAt: now + this.ttlMs,
    });
    return context;
  }

  clear(): void {
    this.entries.clear();
  }
}
