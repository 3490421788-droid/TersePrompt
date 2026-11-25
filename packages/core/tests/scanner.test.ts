import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { isSensitivePath, sanitizeGitOutput } from "../src/context/security.js";
import { scanProject } from "../src/context/scanner.js";

const tempDirs: string[] = [];

async function createTempRepo(files: Record<string, string>): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "terseprompt-scan-"));
  tempDirs.push(dir);
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(dir, relPath);
    await mkdir(path.dirname(absPath), { recursive: true });
    await writeFile(absPath, content, "utf8");
  }
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("scanner: .gitignore, default exclusions, and sensitive file filtering", () => {
  it("excludes .env*, *.pem, *.key, lockfiles, node_modules, .git, dist, and .gitignore matches", async () => {
    const repo = await createTempRepo({
      ".gitignore": [
        "*.log",
        "tmp/",
        "secret-ignored.txt",
        "!important.log",
        // Even if .gitignore explicitly tries to un-ignore .env, security filter MUST still block it
        "!.env",
      ].join("\n"),
      "package.json": JSON.stringify({
        name: "demo-app",
        scripts: { test: "vitest run", build: "tsc" },
        dependencies: { express: "^5.0.0" },
        devDependencies: { typescript: "^5.9.0", vitest: "^4.0.0" },
      }),
      "src/index.ts": "export const ok = true;\n",
      "src/auth/login.ts": "export function login() {}\n",
      "important.log": "keep me\n",
      "debug.log": "ignore me\n",
      "tmp/scratch.ts": "ignored dir\n",
      "secret-ignored.txt": "ignored file\n",
      ".env": "API_KEY=super-secret\n",
      ".env.local": "LOCAL_SECRET=123\n",
      ".env.production": "PROD_SECRET=456\n",
      ".env.example": "API_KEY=example\n",
      "certs/server.pem": "-----BEGIN CERTIFICATE-----\n",
      "certs/private.key": "-----BEGIN PRIVATE KEY-----\n",
      "ssh/id_rsa": "-----BEGIN OPENSSH PRIVATE KEY-----\n",
      "config/service-account-prod.json": "{\"private_key\":\"x\"}\n",
      "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
      "package-lock.json": "{}\n",
      "node_modules/pkg/index.js": "module.exports = {};\n",
      "dist/index.js": "export const ok = true;\n",
      ".git/HEAD": "ref: refs/heads/main\n",
      "assets/logo.png": "binary",
    });

    const ctx = await scanProject(repo, { includeGit: false });

    expect(ctx.files).toEqual([
      ".gitignore",
      "important.log",
      "package.json",
      "src/auth/login.ts",
      "src/index.ts",
    ]);

    // Sensitive files must NEVER appear in files or directory tree
    for (const leaked of [
      ".env",
      ".env.local",
      ".env.production",
      ".env.example",
      "server.pem",
      "private.key",
      "id_rsa",
      "service-account-prod.json",
    ]) {
      expect(ctx.directoryTree).not.toContain(leaked);
    }

    expect(ctx.excludedSummary.excludedSensitive).toBe(8);
    expect(ctx.excludedSummary.ignoredByGitignore).toBeGreaterThanOrEqual(3);
    expect(ctx.excludedSummary.excludedByDefault).toBeGreaterThanOrEqual(6);
    expect(ctx.techStack.languages).toContain("TypeScript");
    expect(ctx.techStack.frameworks).toContain("Express");
    expect(ctx.techStack.frameworks).toContain("Vitest");
  });

  it("respects nested .gitignore files", async () => {
    const repo = await createTempRepo({
      "src/.gitignore": "generated/\n*.gen.ts\n",
      "src/app.ts": "export const app = 1;\n",
      "src/schema.gen.ts": "export const gen = 1;\n",
      "src/generated/types.ts": "export type T = string;\n",
    });

    const ctx = await scanProject(repo, { includeGit: false });
    expect(ctx.files).toContain("src/app.ts");
    expect(ctx.files).not.toContain("src/schema.gen.ts");
    expect(ctx.files).not.toContain("src/generated/types.ts");
  });

  it("enforces maxDepth and maxFiles truncation limits", async () => {
    const repo = await createTempRepo({
      "a.ts": "1",
      "b.ts": "2",
      "c.ts": "3",
      "level1/d.ts": "4",
      "level1/level2/e.ts": "5",
      "level1/level2/level3/f.ts": "6",
    });

    const shallow = await scanProject(repo, {
      includeGit: false,
      maxDepth: 1,
    });
    expect(shallow.files).toContain("a.ts");
    expect(shallow.files).toContain("level1/d.ts");
    expect(shallow.files).not.toContain("level1/level2/e.ts");
    expect(shallow.truncated).toBe(true);

    const capped = await scanProject(repo, {
      includeGit: false,
      maxDepth: 5,
      maxFiles: 2,
    });
    expect(capped.files.length).toBe(2);
    expect(capped.truncated).toBe(true);
    expect(capped.totalFilesScanned).toBe(6);
  });

  it("sanitizes sensitive paths from git status and diff stat output", () => {
    expect(isSensitivePath(".env")).toBe(true);
    expect(isSensitivePath("deploy/.env.staging")).toBe(true);
    expect(isSensitivePath("tls/cert.pem")).toBe(true);
    expect(isSensitivePath("tls/priv.key")).toBe(true);
    expect(isSensitivePath("src/envConfig.ts")).toBe(false);

    const rawStatus = [
      " M src/index.ts",
      "?? .env.local",
      "?? certs/private.key",
      "A  packages/core/src/scanner.ts",
    ].join("\n");

    const safe = sanitizeGitOutput(rawStatus);
    expect(safe).toContain("src/index.ts");
    expect(safe).toContain("packages/core/src/scanner.ts");
    expect(safe).not.toContain(".env.local");
    expect(safe).not.toContain("private.key");
  });
});
