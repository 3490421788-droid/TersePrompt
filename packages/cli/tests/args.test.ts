import { describe, expect, it } from "vitest";
import { parseCliArgs } from "../src/args.js";

describe("CLI argument parser", () => {
  it("parses raw prompt, --cwd, --dry-run, and numeric limits", () => {
    const parsed = parseCliArgs([
      "给登录加个限流",
      "--cwd",
      "./demo",
      "--dry-run",
      "--max-depth",
      "3",
      "--max-files",
      "50",
    ]);

    expect(parsed.rawPrompt).toBe("给登录加个限流");
    expect(parsed.cwd).toBe("./demo");
    expect(parsed.dryRun).toBe(true);
    expect(parsed.maxDepth).toBe(3);
    expect(parsed.maxFiles).toBe(50);
  });

  it("rejects invalid integer values for --max-depth", () => {
    expect(() => parseCliArgs(["test", "--max-depth", "abc"])).toThrow(/Invalid value/);
  });
});
