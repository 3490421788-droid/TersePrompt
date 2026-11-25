export const DEFAULT_EXCLUDED_DIRS = new Set<string>([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".turbo",
  ".cache",
  "coverage",
  ".venv",
  "venv",
  "__pycache__",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  "target",
  ".idea",
  ".vscode",
]);

export const DEFAULT_EXCLUDED_LOCKFILES = new Set<string>([
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "cargo.lock",
  "poetry.lock",
  "uv.lock",
  "go.sum",
  "composer.lock",
  "gemfile.lock",
  "pipfile.lock",
]);

export const DEFAULT_EXCLUDED_BINARY_EXTENSIONS = new Set<string>([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".bmp",
  ".pdf",
  ".zip",
  ".tar",
  ".gz",
  ".tgz",
  ".7z",
  ".rar",
  ".wasm",
  ".mp4",
  ".mp3",
  ".wav",
  ".mov",
  ".woff",
  ".woff2",
  ".ttf",
  ".eot",
  ".otf",
  ".exe",
  ".dll",
  ".so",
  ".dylib",
  ".class",
  ".jar",
  ".pyc",
  ".o",
  ".a",
  ".map",
]);

const SENSITIVE_EXACT_NAMES = new Set<string>([
  ".env",
  ".npmrc",
  ".pypirc",
  ".netrc",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "id_dsa",
  "secrets.json",
  "secrets.yaml",
  "secrets.yml",
  "credentials.json",
]);

const SENSITIVE_EXTENSIONS = [
  ".pem",
  ".key",
  ".p12",
  ".pfx",
  ".jks",
  ".keystore",
  ".secrets",
];

function getBaseName(posixPath: string): string {
  const normalized = posixPath.replace(/\\/g, "/").replace(/\/+$/, "");
  const idx = normalized.lastIndexOf("/");
  return idx === -1 ? normalized : normalized.slice(idx + 1);
}

function getExtension(fileNameLower: string): string {
  const idx = fileNameLower.lastIndexOf(".");
  if (idx <= 0) return "";
  return fileNameLower.slice(idx);
}

/**
 * Checks whether a relative POSIX path points to a sensitive secret/key/env file.
 * Sensitive files are always excluded regardless of .gitignore rules.
 */
export function isSensitivePath(relativePosixPath: string): boolean {
  const baseName = getBaseName(relativePosixPath).toLowerCase();
  if (!baseName) return false;

  if (SENSITIVE_EXACT_NAMES.has(baseName)) {
    return true;
  }

  // Matches .env*, *.env (e.g. .env, .env.local, .env.production, .env.example, prod.env)
  if (baseName.startsWith(".env") || baseName.endsWith(".env")) {
    return true;
  }

  for (const ext of SENSITIVE_EXTENSIONS) {
    if (baseName.endsWith(ext)) {
      return true;
    }
  }

  // Matches private SSH key variants like id_rsa_prod (but allows .pub public keys)
  if (
    /^(id_rsa|id_ed25519|id_ecdsa|id_dsa)([._-].+)?$/i.test(baseName) &&
    !baseName.endsWith(".pub")
  ) {
    return true;
  }

  // Matches GCP/cloud service account credential JSONs
  if (
    (baseName.includes("service-account") || baseName.includes("service_account")) &&
    baseName.endsWith(".json")
  ) {
    return true;
  }

  return false;
}

/**
 * Checks whether a relative POSIX path is excluded by default noise filters
 * (dependencies, VCS metadata, build outputs, lockfiles, binary assets).
 */
export function isDefaultExcludedPath(
  relativePosixPath: string,
  isDirectory: boolean,
): boolean {
  const normalized = relativePosixPath.replace(/\\/g, "/").replace(/\/+$/, "");
  const segments = normalized.split("/").filter(Boolean);
  const baseName = segments[segments.length - 1]?.toLowerCase() ?? "";

  if (!baseName) return false;

  for (const segment of segments) {
    if (DEFAULT_EXCLUDED_DIRS.has(segment) || DEFAULT_EXCLUDED_DIRS.has(segment.toLowerCase())) {
      return true;
    }
  }

  if (isDirectory) {
    return false;
  }

  if (DEFAULT_EXCLUDED_LOCKFILES.has(baseName)) {
    return true;
  }

  if (baseName.endsWith(".min.js") || baseName.endsWith(".min.css")) {
    return true;
  }

  const ext = getExtension(baseName);
  if (ext && DEFAULT_EXCLUDED_BINARY_EXTENSIONS.has(ext)) {
    return true;
  }

  return false;
}

/**
 * Removes lines mentioning sensitive files from `git status --short` or `git diff --stat`
 * so untracked secrets never leak through Git metadata.
 */
export function sanitizeGitOutput(rawOutput: string, maxLines = 40): string {
  const lines = rawOutput
    .split(/\r?\n/)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim().length > 0);

  const safeLines: string[] = [];
  for (const line of lines) {
    // `git status --short` format: "XY path" or "R  old -> new"
    // `git diff --stat` format: " path/to/file | 10 +++---"
    const candidatePart = line.includes("|")
      ? line.slice(0, line.indexOf("|")).trim()
      : line.replace(/^[MADRCU?!]{1,2}\s+/, "").trim();

    const paths = candidatePart
      .split(/\s+->\s+/)
      .map((p) => p.trim().replace(/^"(.*)"$/, "$1"));

    const containsSensitive = paths.some((p) => p.length > 0 && isSensitivePath(p));
    if (!containsSensitive) {
      safeLines.push(line);
    }

    if (safeLines.length >= maxLines) {
      break;
    }
  }

  return safeLines.join("\n");
}
