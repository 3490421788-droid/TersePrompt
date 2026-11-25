import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * Parses simple KEY=VALUE lines from a .env file without external dependencies.
 */
export function parseDotEnv(content: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;

    const eqIdx = line.indexOf("=");
    if (eqIdx <= 0) continue;

    const key = line.slice(0, eqIdx).trim().replace(/^export\s+/, "");
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;

    let value = line.slice(eqIdx + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    } else {
      // Strip trailing inline comment preceded by whitespace
      const commentIdx = value.search(/\s+#/);
      if (commentIdx !== -1) {
        value = value.slice(0, commentIdx).trim();
      }
    }

    result[key] = value;
  }
  return result;
}

/**
 * Loads the first existing .env file from candidate directories into targetEnv.
 * Never overwrites variables that are already defined in targetEnv.
 */
export function loadEnvFiles(
  candidateDirs: string[],
  targetEnv: Record<string, string | undefined> = process.env,
): string | null {
  const seen = new Set<string>();

  for (const dir of candidateDirs) {
    const envPath = path.resolve(dir, ".env");
    if (seen.has(envPath)) continue;
    seen.add(envPath);

    if (!existsSync(envPath)) continue;

    try {
      const parsed = parseDotEnv(readFileSync(envPath, "utf8"));
      for (const [k, v] of Object.entries(parsed)) {
        if (targetEnv[k] === undefined || targetEnv[k] === "") {
          targetEnv[k] = v;
        }
      }
      return envPath;
    } catch {
      continue;
    }
  }

  return null;
}
