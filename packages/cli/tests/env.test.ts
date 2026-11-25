import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadEnvFiles, parseDotEnv } from "../src/env.js";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

describe("CLI .env loader", () => {
  it("parses quoted, unquoted, export-prefixed, and commented entries", () => {
    const parsed = parseDotEnv(`
# comment
TERSEPROMPT_API_KEY="sk-demo-123"
export TERSEPROMPT_BASE_URL='https://api.deepseek.com/v1'
TERSEPROMPT_MODEL=deepseek-flash # inline comment
`);

    expect(parsed).toEqual({
      TERSEPROMPT_API_KEY: "sk-demo-123",
      TERSEPROMPT_BASE_URL: "https://api.deepseek.com/v1",
      TERSEPROMPT_MODEL: "deepseek-flash",
    });
  });

  it("loads .env without overwriting existing environment variables", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "terseprompt-env-"));
    tempDirs.push(dir);
    await writeFile(
      path.join(dir, ".env"),
      "TERSEPROMPT_API_KEY=from-file\nTERSEPROMPT_MODEL=deepseek-flash\n",
      "utf8",
    );

    const targetEnv: Record<string, string | undefined> = {
      TERSEPROMPT_API_KEY: "already-set",
    };

    const loaded = loadEnvFiles([dir], targetEnv);
    expect(loaded).toBe(path.join(dir, ".env"));
    expect(targetEnv.TERSEPROMPT_API_KEY).toBe("already-set");
    expect(targetEnv.TERSEPROMPT_MODEL).toBe("deepseek-flash");
  });
});
