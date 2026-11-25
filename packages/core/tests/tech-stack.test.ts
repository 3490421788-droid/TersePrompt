import { describe, expect, it } from "vitest";
import { formatProjectContextForPrompt } from "../src/context/formatter.js";
import { detectTechStackFromManifests } from "../src/context/tech-stack.js";
import type { ProjectContext } from "../src/types.js";

describe("tech-stack detection", () => {
  it("detects TypeScript monorepo stack, moduleType, workspacePackages, frameworks, and commands", () => {
    const stack = detectTechStackFromManifests(
      [
        {
          kind: "package.json",
          path: "package.json",
          isRoot: true,
          content: JSON.stringify({
            name: "my-monorepo",
            type: "module",
            packageManager: "pnpm@11.20.0",
            scripts: {
              build: "pnpm -r build",
              test: "vitest run",
              lint: "eslint .",
            },
            devDependencies: {
              typescript: "^5.9.0",
              vitest: "^4.1.0",
              "@types/node": "^24.0.0",
            },
          }),
        },
        {
          kind: "package.json",
          path: "packages/api/package.json",
          isRoot: false,
          content: JSON.stringify({
            name: "@app/api",
            type: "module",
            dependencies: {
              "@app/shared": "workspace:*",
              hono: "^4.0.0",
              zod: "^3.25.0",
              "@modelcontextprotocol/sdk": "^1.32.0",
            },
          }),
        },
      ],
      { hasPnpmWorkspace: true },
    );

    expect(stack.languages).toEqual(["TypeScript"]);
    expect(stack.moduleType).toBe("module");
    expect(stack.workspacePackages).toEqual([
      { name: "@app/api", path: "packages/api", moduleType: "module" },
    ]);
    expect(stack.packageManagers).toEqual(["pnpm"]);
    expect(stack.frameworks).toEqual(
      expect.arrayContaining(["Vitest", "Hono", "Zod", "MCP SDK"]),
    );
    expect(stack.dependencies).toEqual(
      expect.arrayContaining(["hono", "zod", "@modelcontextprotocol/sdk"]),
    );
    expect(stack.dependencies).not.toContain("@app/shared");
    expect(stack.testCommand).toBe("pnpm test");
    expect(stack.buildCommand).toBe("pnpm build");
    expect(stack.scripts.lint).toBe("eslint .");

    const mockCtx: ProjectContext = {
      rootName: "my-monorepo",
      rootPath: "/repo",
      directoryTree: "package.json",
      files: ["package.json"],
      truncated: false,
      totalFilesScanned: 1,
      excludedSummary: { ignoredByGitignore: 0, excludedByDefault: 0, excludedSensitive: 0 },
      techStack: stack,
      scannedAt: "2026-11-25T00:00:00.000Z",
      estimatedTokens: 50,
    };
    const formatted = formatProjectContextForPrompt(mockCtx);
    expect(formatted).toContain('module_type: ESM ("type": "module")');
    expect(formatted).toContain("workspace_packages: @app/api (packages/api)");
  });

  it("detects Python stack from pyproject.toml (PEP 621 + uv + pytest)", () => {
    const pyproject = `
[project]
name = "billing-service"
version = "0.2.0"
dependencies = [
  "fastapi>=0.115.0",
  "pydantic>=2.9.0",
  "sqlalchemy>=2.0.0",
]

[project.optional-dependencies]
dev = [
  "pytest>=8.0.0",
  "ruff>=0.6.0",
]

[tool.uv]
dev-dependencies = []
`;

    const stack = detectTechStackFromManifests([
      { kind: "pyproject.toml", path: "pyproject.toml", content: pyproject, isRoot: true },
    ]);

    expect(stack.languages).toEqual(["Python"]);
    expect(stack.packageManagers).toContain("uv");
    expect(stack.dependencies).toEqual(
      expect.arrayContaining(["fastapi", "pydantic", "sqlalchemy"]),
    );
    expect(stack.devDependencies).toEqual(expect.arrayContaining(["pytest", "ruff"]));
    expect(stack.frameworks).toEqual(
      expect.arrayContaining(["FastAPI", "Pydantic", "SQLAlchemy", "pytest", "Ruff"]),
    );
    expect(stack.testCommand).toBe("uv run pytest");
  });

  it("detects Rust stack from Cargo.toml", () => {
    const cargo = `
[package]
name = "edge-proxy"
version = "0.1.0"

[dependencies]
tokio = { version = "1", features = ["full"] }
axum = "0.7"
serde = { version = "1", features = ["derive"] }

[dev-dependencies]
reqwest = "0.12"
`;

    const stack = detectTechStackFromManifests([
      { kind: "Cargo.toml", path: "Cargo.toml", content: cargo, isRoot: true },
    ]);

    expect(stack.languages).toEqual(["Rust"]);
    expect(stack.packageManagers).toEqual(["cargo"]);
    expect(stack.frameworks).toEqual(
      expect.arrayContaining(["Tokio", "Axum", "Serde", "Reqwest"]),
    );
    expect(stack.testCommand).toBe("cargo test");
    expect(stack.buildCommand).toBe("cargo build");
  });

  it("detects Go stack from go.mod", () => {
    const goMod = `
module github.com/acme/gateway

go 1.23

require (
  github.com/gin-gonic/gin v1.10.0
  gorm.io/gorm v1.25.12 // indirect
)
`;

    const stack = detectTechStackFromManifests([
      { kind: "go.mod", path: "go.mod", content: goMod, isRoot: true },
    ]);

    expect(stack.languages).toEqual(["Go"]);
    expect(stack.packageManagers).toEqual(["go"]);
    expect(stack.frameworks).toEqual(expect.arrayContaining(["Gin", "GORM"]));
    expect(stack.testCommand).toBe("go test ./...");
    expect(stack.buildCommand).toBe("go build ./...");
  });
});
