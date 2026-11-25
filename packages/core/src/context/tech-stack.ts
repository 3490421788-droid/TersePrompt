import type { TechStackInfo, WorkspacePackageInfo } from "../types.js";

export type ManifestKind = "package.json" | "pyproject.toml" | "Cargo.toml" | "go.mod";

export interface ManifestInput {
  kind: ManifestKind;
  path: string;
  content: string;
  isRoot?: boolean;
}

const JS_FRAMEWORK_MAP: Record<string, string> = {
  react: "React",
  "react-dom": "React",
  next: "Next.js",
  vue: "Vue",
  nuxt: "Nuxt",
  svelte: "Svelte",
  "@sveltejs/kit": "SvelteKit",
  "@angular/core": "Angular",
  express: "Express",
  fastify: "Fastify",
  hono: "Hono",
  "@nestjs/core": "NestJS",
  koa: "Koa",
  vite: "Vite",
  vitest: "Vitest",
  jest: "Jest",
  mocha: "Mocha",
  "@playwright/test": "Playwright",
  tailwindcss: "Tailwind CSS",
  prisma: "Prisma",
  "@prisma/client": "Prisma",
  "drizzle-orm": "Drizzle ORM",
  zod: "Zod",
  "@modelcontextprotocol/sdk": "MCP SDK",
  "@tauri-apps/api": "Tauri",
  electron: "Electron",
  typescript: "TypeScript",
};

const PYTHON_FRAMEWORK_MAP: Record<string, string> = {
  fastapi: "FastAPI",
  django: "Django",
  flask: "Flask",
  pydantic: "Pydantic",
  sqlalchemy: "SQLAlchemy",
  pytest: "pytest",
  torch: "PyTorch",
  numpy: "NumPy",
  pandas: "Pandas",
  ruff: "Ruff",
  mypy: "mypy",
  celery: "Celery",
  httpx: "HTTPX",
  uvicorn: "Uvicorn",
};

const RUST_FRAMEWORK_MAP: Record<string, string> = {
  tokio: "Tokio",
  axum: "Axum",
  "actix-web": "Actix-web",
  rocket: "Rocket",
  serde: "Serde",
  clap: "Clap",
  tauri: "Tauri",
  sqlx: "SQLx",
  diesel: "Diesel",
  reqwest: "Reqwest",
  tracing: "Tracing",
};

const GO_FRAMEWORK_MAP: Array<[string, string]> = [
  ["github.com/gin-gonic/gin", "Gin"],
  ["github.com/labstack/echo", "Echo"],
  ["github.com/gofiber/fiber", "Fiber"],
  ["github.com/go-chi/chi", "Chi"],
  ["gorm.io/gorm", "GORM"],
  ["github.com/spf13/cobra", "Cobra"],
  ["google.golang.org/grpc", "gRPC"],
  ["github.com/stretchr/testify", "Testify"],
];

interface ParsedManifestPartial {
  languages: string[];
  frameworks: string[];
  packageManagers: string[];
  moduleType?: "module" | "commonjs";
  workspacePackage?: WorkspacePackageInfo;
  dependencies: string[];
  devDependencies: string[];
  scripts: Record<string, string>;
  testCommand?: string;
  buildCommand?: string;
}

function emptyPartial(): ParsedManifestPartial {
  return {
    languages: [],
    frameworks: [],
    packageManagers: [],
    dependencies: [],
    devDependencies: [],
    scripts: {},
  };
}

function inferJsPackageManager(pkg: Record<string, unknown>, hasPnpmWorkspace?: boolean): string {
  const pmField = typeof pkg.packageManager === "string" ? pkg.packageManager.toLowerCase() : "";
  if (pmField.startsWith("pnpm")) return "pnpm";
  if (pmField.startsWith("yarn")) return "yarn";
  if (pmField.startsWith("bun")) return "bun";
  if (pmField.startsWith("npm")) return "npm";
  if (hasPnpmWorkspace) return "pnpm";
  return "npm";
}

function getManifestDirPosix(manifestPath: string): string {
  const normalized = manifestPath.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  return idx === -1 ? "." : normalized.slice(0, idx);
}

export function parsePackageJson(
  content: string,
  options?: { isRoot?: boolean; hasPnpmWorkspace?: boolean; manifestPath?: string },
): ParsedManifestPartial {
  const result = emptyPartial();
  let parsed: Record<string, unknown>;
  try {
    const raw = JSON.parse(content);
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
      return result;
    }
    parsed = raw as Record<string, unknown>;
  } catch {
    return result;
  }

  const rawModuleType =
    parsed.type === "module" || parsed.type === "commonjs" ? parsed.type : undefined;
  if (rawModuleType) {
    result.moduleType = rawModuleType;
  }

  if (options?.isRoot === false && typeof parsed.name === "string" && parsed.name.trim()) {
    result.workspacePackage = {
      name: parsed.name.trim(),
      path: options.manifestPath ? getManifestDirPosix(options.manifestPath) : ".",
      ...(rawModuleType ? { moduleType: rawModuleType } : {}),
    };
  }

  const depsObj =
    parsed.dependencies && typeof parsed.dependencies === "object" && !Array.isArray(parsed.dependencies)
      ? (parsed.dependencies as Record<string, unknown>)
      : {};
  const devDepsObj =
    parsed.devDependencies &&
    typeof parsed.devDependencies === "object" &&
    !Array.isArray(parsed.devDependencies)
      ? (parsed.devDependencies as Record<string, unknown>)
      : {};
  const scriptsObj =
    parsed.scripts && typeof parsed.scripts === "object" && !Array.isArray(parsed.scripts)
      ? (parsed.scripts as Record<string, unknown>)
      : {};

  const deps = Object.entries(depsObj)
    .filter(([k, v]) => !k.startsWith("@types/") && !(typeof v === "string" && v.startsWith("workspace:")))
    .map(([k]) => k);
  const devDeps = Object.entries(devDepsObj)
    .filter(([, v]) => !(typeof v === "string" && v.startsWith("workspace:")))
    .map(([k]) => k);

  result.dependencies.push(...deps);
  result.devDependencies.push(...devDeps);

  const allDeps = [...deps, ...devDeps];
  const hasTypeScript =
    allDeps.includes("typescript") ||
    allDeps.includes("tsx") ||
    allDeps.includes("ts-node") ||
    typeof parsed.types === "string";

  if (hasTypeScript) {
    result.languages.push("TypeScript");
  } else if (options?.isRoot !== false) {
    result.languages.push("JavaScript");
  }

  for (const dep of allDeps) {
    const fw = JS_FRAMEWORK_MAP[dep];
    if (fw && fw !== "TypeScript") {
      result.frameworks.push(fw);
    }
  }

  const pm = inferJsPackageManager(parsed, options?.hasPnpmWorkspace);
  if (options?.isRoot !== false) {
    result.packageManagers.push(pm);
    for (const [k, v] of Object.entries(scriptsObj)) {
      if (typeof v === "string") {
        result.scripts[k] = v;
      }
    }

    const runPrefix = pm === "npm" ? "npm run" : pm;
    if (typeof scriptsObj.test === "string") {
      result.testCommand = pm === "npm" ? "npm test" : `${pm} test`;
    }
    if (typeof scriptsObj.build === "string") {
      result.buildCommand = `${runPrefix} build`;
    }
  }

  return result;
}

function normalizePythonDepName(spec: string): string {
  const cleaned = spec.trim().replace(/^["']|["']$/g, "");
  const match = /^([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(cleaned);
  return match?.[1]?.toLowerCase() ?? "";
}

export function parsePyprojectToml(content: string): ParsedManifestPartial {
  const result = emptyPartial();
  result.languages.push("Python");

  const lines = content.split(/\r?\n/);
  let currentSection = "";
  let inArrayDeps = false;
  let arrayTarget: "deps" | "dev" = "deps";

  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;

    const sectionMatch = /^\[([^\]]+)\]$/.exec(line);
    if (sectionMatch?.[1]) {
      currentSection = sectionMatch[1].trim().toLowerCase();
      inArrayDeps = false;
      if (currentSection.startsWith("tool.poetry")) {
        result.packageManagers.push("poetry");
      } else if (currentSection.startsWith("tool.uv")) {
        result.packageManagers.push("uv");
      }
      if (currentSection.includes("pytest")) {
        result.frameworks.push("pytest");
      }
      if (currentSection.includes("ruff")) {
        result.frameworks.push("Ruff");
      }
      if (currentSection.includes("mypy")) {
        result.frameworks.push("mypy");
      }
      continue;
    }

    // Handle PEP 621 `dependencies = [...]` or optional-dependencies arrays
    if (
      currentSection === "project" ||
      currentSection === "project.optional-dependencies" ||
      currentSection === "dependency-groups"
    ) {
      if (/^dependencies\s*=\s*\[/.test(line) || currentSection !== "project") {
        const isDepAssignment = /^[A-Za-z0-9._-]+\s*=\s*\[/.test(line);
        if (isDepAssignment) {
          arrayTarget = currentSection === "project" ? "deps" : "dev";
          const inner = line.slice(line.indexOf("[") + 1);
          const closesHere = inner.includes("]");
          const slice = closesHere ? inner.slice(0, inner.indexOf("]")) : inner;
          for (const item of slice.matchAll(/["']([^"']+)["']/g)) {
            const name = normalizePythonDepName(item[1] ?? "");
            if (name) {
              (arrayTarget === "deps" ? result.dependencies : result.devDependencies).push(name);
            }
          }
          inArrayDeps = !closesHere;
          continue;
        }
      }

      if (inArrayDeps) {
        const closesHere = line.includes("]");
        const slice = closesHere ? line.slice(0, line.indexOf("]")) : line;
        for (const item of slice.matchAll(/["']([^"']+)["']/g)) {
          const name = normalizePythonDepName(item[1] ?? "");
          if (name) {
            (arrayTarget === "deps" ? result.dependencies : result.devDependencies).push(name);
          }
        }
        if (closesHere) {
          inArrayDeps = false;
        }
        continue;
      }
    }

    // Handle Poetry table dependencies
    if (
      currentSection === "tool.poetry.dependencies" ||
      currentSection === "tool.poetry.dev-dependencies" ||
      /^tool\.poetry\.group\.[^.]+\.dependencies$/.test(currentSection)
    ) {
      const kv = /^([A-Za-z0-9._-]+)\s*=/.exec(line);
      if (kv?.[1]) {
        const depName = kv[1].toLowerCase();
        if (depName !== "python") {
          if (currentSection === "tool.poetry.dependencies") {
            result.dependencies.push(depName);
          } else {
            result.devDependencies.push(depName);
          }
        }
      }
    }

    // Handle [project.scripts]
    if (currentSection === "project.scripts" || currentSection === "tool.poetry.scripts") {
      const kv = /^([A-Za-z0-9._-]+)\s*=\s*["']([^"']+)["']/.exec(line);
      if (kv?.[1] && kv[2]) {
        result.scripts[kv[1]] = kv[2];
      }
    }
  }

  for (const dep of [...result.dependencies, ...result.devDependencies]) {
    const fw = PYTHON_FRAMEWORK_MAP[dep];
    if (fw) {
      result.frameworks.push(fw);
    }
  }

  if (result.packageManagers.length === 0) {
    result.packageManagers.push("pip");
  }

  const hasPytest =
    result.frameworks.includes("pytest") ||
    result.dependencies.includes("pytest") ||
    result.devDependencies.includes("pytest");

  if (hasPytest) {
    if (result.packageManagers.includes("uv")) {
      result.testCommand = "uv run pytest";
    } else if (result.packageManagers.includes("poetry")) {
      result.testCommand = "poetry run pytest";
    } else {
      result.testCommand = "pytest";
    }
  }

  return result;
}

export function parseCargoToml(content: string): ParsedManifestPartial {
  const result = emptyPartial();
  result.languages.push("Rust");
  result.packageManagers.push("cargo");

  const lines = content.split(/\r?\n/);
  let currentSection = "";

  for (const rawLine of lines) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;

    const sectionMatch = /^\[([^\]]+)\]$/.exec(line);
    if (sectionMatch?.[1]) {
      currentSection = sectionMatch[1].trim().toLowerCase();
      continue;
    }

    if (
      currentSection === "dependencies" ||
      currentSection === "workspace.dependencies" ||
      currentSection === "dev-dependencies" ||
      currentSection === "build-dependencies"
    ) {
      const kv = /^([A-Za-z0-9_-]+)\s*=/.exec(line);
      if (kv?.[1]) {
        const dep = kv[1];
        if (currentSection === "dev-dependencies" || currentSection === "build-dependencies") {
          result.devDependencies.push(dep);
        } else {
          result.dependencies.push(dep);
        }
      }
    }
  }

  for (const dep of [...result.dependencies, ...result.devDependencies]) {
    const fw = RUST_FRAMEWORK_MAP[dep.toLowerCase()];
    if (fw) {
      result.frameworks.push(fw);
    }
  }

  result.testCommand = "cargo test";
  result.buildCommand = "cargo build";
  return result;
}

export function parseGoMod(content: string): ParsedManifestPartial {
  const result = emptyPartial();
  result.languages.push("Go");
  result.packageManagers.push("go");

  const lines = content.split(/\r?\n/);
  let inRequireBlock = false;

  for (const rawLine of lines) {
    const line = rawLine.replace(/\/\/.*$/, "").trim();
    if (!line) continue;

    if (/^require\s*\($/.test(line)) {
      inRequireBlock = true;
      continue;
    }
    if (inRequireBlock && line === ")") {
      inRequireBlock = false;
      continue;
    }

    if (inRequireBlock) {
      const match = /^(\S+)\s+v\S+/.exec(line);
      if (match?.[1]) {
        result.dependencies.push(match[1]);
      }
      continue;
    }

    const singleReq = /^require\s+(\S+)\s+v\S+/.exec(line);
    if (singleReq?.[1]) {
      result.dependencies.push(singleReq[1]);
    }
  }

  for (const dep of result.dependencies) {
    for (const [prefix, name] of GO_FRAMEWORK_MAP) {
      if (dep === prefix || dep.startsWith(`${prefix}/`)) {
        result.frameworks.push(name);
      }
    }
  }

  result.testCommand = "go test ./...";
  result.buildCommand = "go build ./...";
  return result;
}

function dedupe(items: string[], limit?: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    if (!item || seen.has(item)) continue;
    seen.add(item);
    out.push(item);
    if (limit !== undefined && out.length >= limit) break;
  }
  return out;
}

export function detectTechStackFromManifests(
  manifests: ManifestInput[],
  options?: { maxDependencies?: number; hasPnpmWorkspace?: boolean },
): TechStackInfo {
  const maxDependencies = options?.maxDependencies ?? 25;
  const languages: string[] = [];
  const frameworks: string[] = [];
  const packageManagers: string[] = [];
  const dependencies: string[] = [];
  const devDependencies: string[] = [];
  const scripts: Record<string, string> = {};
  const manifestsFound: string[] = [];
  const workspacePackages: WorkspacePackageInfo[] = [];
  let moduleType: "module" | "commonjs" | undefined;
  let testCommand: string | undefined;
  let buildCommand: string | undefined;

  for (const manifest of manifests) {
    manifestsFound.push(manifest.path);
    let parsed: ParsedManifestPartial;
    switch (manifest.kind) {
      case "package.json":
        parsed = parsePackageJson(manifest.content, {
          isRoot: manifest.isRoot,
          hasPnpmWorkspace: options?.hasPnpmWorkspace,
          manifestPath: manifest.path,
        });
        break;
      case "pyproject.toml":
        parsed = parsePyprojectToml(manifest.content);
        break;
      case "Cargo.toml":
        parsed = parseCargoToml(manifest.content);
        break;
      case "go.mod":
        parsed = parseGoMod(manifest.content);
        break;
    }

    languages.push(...parsed.languages);
    frameworks.push(...parsed.frameworks);
    packageManagers.push(...parsed.packageManagers);
    dependencies.push(...parsed.dependencies);
    devDependencies.push(...parsed.devDependencies);
    if (!moduleType && parsed.moduleType) {
      moduleType = parsed.moduleType;
    }
    if (parsed.workspacePackage) {
      workspacePackages.push(parsed.workspacePackage);
    }

    for (const [k, v] of Object.entries(parsed.scripts)) {
      if (!(k in scripts)) {
        scripts[k] = v;
      }
    }

    if (!testCommand && parsed.testCommand) {
      testCommand = parsed.testCommand;
    }
    if (!buildCommand && parsed.buildCommand) {
      buildCommand = parsed.buildCommand;
    }
  }

  // If TypeScript is present across package.json manifests, drop redundant JS fallback
  const dedupedLangs = dedupe(languages).filter(
    (lang, _idx, arr) => !(lang === "JavaScript" && arr.includes("TypeScript")),
  );

  return {
    languages: dedupedLangs,
    frameworks: dedupe(frameworks),
    packageManagers: dedupe(packageManagers),
    ...(moduleType ? { moduleType } : {}),
    ...(workspacePackages.length > 0 ? { workspacePackages } : {}),
    dependencies: dedupe(dependencies, maxDependencies),
    devDependencies: dedupe(devDependencies, maxDependencies),
    scripts,
    testCommand,
    buildCommand,
    manifestsFound: dedupe(manifestsFound),
  };
}
