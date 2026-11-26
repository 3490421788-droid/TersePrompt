import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as browserEntry from "../src/browser.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const coreSrcDir = path.resolve(__dirname, "..", "src");

const FORBIDDEN_NODE_SPECIFIERS = [
  /^node:/,
  /^(?:fs|fs\/promises|path|os|child_process|util|readline|process|ignore)(?:\/.*)?$/,
];

async function collectImportGraph(entryFile: string): Promise<{
  visited: string[];
  specifiers: Array<{ file: string; specifier: string }>;
}> {
  const visited = new Set<string>();
  const specifiers: Array<{ file: string; specifier: string }> = [];
  const queue = [entryFile];

  const importExportRegex =
    /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/g;

  while (queue.length > 0) {
    const current = queue.shift()!;
    if (visited.has(current)) continue;
    visited.add(current);

    const source = await readFile(current, "utf8");
    for (const match of source.matchAll(importExportRegex)) {
      const specifier = match[1];
      if (!specifier) continue;
      specifiers.push({ file: path.relative(coreSrcDir, current), specifier });

      if (specifier.startsWith(".")) {
        const resolvedBase = path.resolve(path.dirname(current), specifier);
        const tsCandidate = resolvedBase.replace(/\.js$/, ".ts");
        queue.push(tsCandidate);
      }
    }
  }

  return { visited: Array.from(visited), specifiers };
}

describe("@terseprompt/core/browser isolation", () => {
  it("exports all browser-safe engine, prompt, provider, and formatting APIs without scanProject", () => {
    expect(typeof browserEntry.analyzePrompt).toBe("function");
    expect(typeof browserEntry.refinePrompt).toBe("function");
    expect(typeof browserEntry.TersePromptEngine).toBe("function");
    expect(typeof browserEntry.OpenAICompatibleProvider).toBe("function");
    expect(typeof browserEntry.validateRefinedPrompt).toBe("function");
    expect(typeof browserEntry.formatProjectContextForPrompt).toBe("function");
    expect(typeof browserEntry.buildCompactTree).toBe("function");
    expect(typeof browserEntry.detectTechStackFromManifests).toBe("function");
    expect(typeof browserEntry.isSensitivePath).toBe("function");
    expect("scanProject" in browserEntry).toBe(false);
  });

  it("never transitively imports any Node.js built-in modules or Node-only scanner dependencies", async () => {
    const entry = path.join(coreSrcDir, "browser.ts");
    const { visited, specifiers } = await collectImportGraph(entry);

    expect(visited.some((file) => file.endsWith("scanner.ts"))).toBe(false);

    const violations = specifiers.filter(({ specifier }) =>
      FORBIDDEN_NODE_SPECIFIERS.some((pattern) => pattern.test(specifier)),
    );
    expect(violations).toEqual([]);
  });
});
