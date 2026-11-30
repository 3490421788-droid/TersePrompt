import type { ClarificationDimension, PromptMode } from "@terseprompt/core/browser";

export const MODE_DIMENSION_LABELS: Record<ClarificationDimension, string> = {
  scope: "scope",
  compatibility: "compatibility",
  error_handling: "error_handling",
  tech_choice: "tech_choice",
  acceptance: "acceptance",
  security: "security",
  goal: "目标",
  audience: "受众",
  format: "格式",
  safety: "安全",
  tone: "语气",
  other: "other",
};

export function isContextVisibleForMode(mode: PromptMode): boolean {
  return mode === "coding";
}

export function shouldShowXmlToggleForMode(mode: PromptMode): boolean {
  return mode === "coding";
}

export interface ModeSwitchReconciliation {
  resetFlow: boolean;
  clearPrompt: boolean;
  closeContext: boolean;
}

/**
 * Pure state-transition rule when the user toggles between `general` (日常) and `coding` (开发):
 * - Always closes the expanded context drawer/strip.
 * - Resets stale Stage-1 / Stage-2 results (or empty-input state) to avoid cross-mode bleed.
 * - Clears the input ONLY when it holds an auto-filled Demo sample from the previous mode;
 *   preserves custom text typed by the user in idle state.
 */
export function reconcileStateOnModeSwitch(params: {
  rawPrompt: string;
  phase: "idle" | "analyzing" | "clarifying" | "refining" | "done";
  isOtherModeDemo: boolean;
}): ModeSwitchReconciliation {
  const isEmpty = params.rawPrompt.trim().length === 0;
  const hasPreviousResult = params.phase === "done" || params.phase === "clarifying";

  return {
    resetFlow: isEmpty || hasPreviousResult || params.isOtherModeDemo,
    clearPrompt: params.isOtherModeDemo,
    closeContext: true,
  };
}
