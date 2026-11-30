import { describe, expect, it } from "vitest";
import { validateRefinedPrompt } from "@terseprompt/core/browser";
import {
  buildDemoRefineResult,
  GENERAL_DEMO_SCENARIOS,
  getDemoScenariosForMode,
} from "../src/demo/scenarios.js";
import {
  isContextVisibleForMode,
  reconcileStateOnModeSwitch,
  shouldShowXmlToggleForMode,
} from "../src/mode/mode-state.js";

describe("dual-mode frontend state & everyday Demo scenarios", () => {
  it("hides project context and XML toggle in general mode while preserving them in coding mode", () => {
    expect(isContextVisibleForMode("general")).toBe(false);
    expect(shouldShowXmlToggleForMode("general")).toBe(false);
    expect(isContextVisibleForMode("coding")).toBe(true);
    expect(shouldShowXmlToggleForMode("coding")).toBe(true);
  });

  it("resets stale outputs on mode switch while keeping custom idle drafts intact", () => {
    // Switching from a completed coding output resets flow and closes context
    expect(
      reconcileStateOnModeSwitch({
        rawPrompt: "优化扫描器",
        phase: "done",
        isOtherModeDemo: false,
      }),
    ).toEqual({
      resetFlow: true,
      clearPrompt: false,
      closeContext: true,
    });

    // Switching while holding a Demo sample from the other mode clears the sample too
    expect(
      reconcileStateOnModeSwitch({
        rawPrompt: "我想清理一下C盘，但是不想做高危操作",
        phase: "clarifying",
        isOtherModeDemo: true,
      }),
    ).toEqual({
      resetFlow: true,
      clearPrompt: true,
      closeContext: true,
    });

    // Switching while typing custom text in idle preserves the user's draft
    expect(
      reconcileStateOnModeSwitch({
        rawPrompt: "帮我规划周末去杭州的行程",
        phase: "idle",
        isOtherModeDemo: false,
      }),
    ).toEqual({
      resetFlow: false,
      clearPrompt: false,
      closeContext: true,
    });
  });

  it("provides 3 general-mode Demo scenarios that produce clean non-XML prompts passing Anti-Fluff", () => {
    const generalScenarios = getDemoScenariosForMode("general");
    expect(generalScenarios).toHaveLength(3);
    expect(generalScenarios).toBe(GENERAL_DEMO_SCENARIOS);

    for (const scenario of generalScenarios) {
      expect(scenario.mode).toBe("general");
      expect(scenario.analysis.suggestedTargetFiles).toEqual([]);
      const result = buildDemoRefineResult(scenario, null);
      expect(result.mode).toBe("general");
      expect(result.estimatedTokens.projectContext).toBe(0);
      expect(result.refinedPrompt).not.toMatch(/<\/?(?:task|target_files|constraints|acceptance_criteria)>/i);
      expect(validateRefinedPrompt(result.refinedPrompt, "general").valid).toBe(true);
    }
  });
});
