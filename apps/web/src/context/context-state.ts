import type { ProjectContext } from "@terseprompt/core/browser";
import { createEmptyProjectContext } from "./browser-context";

export type ContextSource = "folder" | "manual" | "demo";

export interface AttachedContextState {
  context: ProjectContext | null;
  source: ContextSource | null;
  label: string | null;
  enabled: boolean;
}

export const EMPTY_CONTEXT_STATE: AttachedContextState = {
  context: null,
  source: null,
  label: null,
  enabled: true,
};

export function attachUserContext(
  context: ProjectContext,
  source: "folder" | "manual",
  label?: string,
): AttachedContextState {
  return {
    context,
    source,
    label: label ?? context.rootName,
    enabled: true,
  };
}

/**
 * Attaches demo sample context ONLY when no user context (folder/manual) is attached.
 */
export function attachDemoContextIfEmpty(
  current: AttachedContextState,
  demoContext: ProjectContext,
  label = "TersePrompt（示例）",
): AttachedContextState {
  if (current.context && current.source !== "demo") {
    return current;
  }
  return {
    context: demoContext,
    source: "demo",
    label,
    enabled: true,
  };
}

/**
 * Clears leftover `demo` context whenever the user empties the input or types a different
 * request, while preserving user-provided `folder` or `manual` context untouched.
 */
export function reconcileContextOnPromptEdit(
  current: AttachedContextState,
  nextRawPrompt: string,
  activeDemoPrompt: string | null,
): AttachedContextState {
  if (current.source !== "demo") {
    return current;
  }
  const trimmedNext = nextRawPrompt.trim();
  const trimmedDemo = activeDemoPrompt?.trim() ?? "";
  if (!trimmedNext || trimmedNext !== trimmedDemo) {
    return EMPTY_CONTEXT_STATE;
  }
  return current;
}

export function toggleContextEnabled(
  current: AttachedContextState,
): AttachedContextState {
  if (!current.context) {
    return current;
  }
  return {
    ...current,
    enabled: !current.enabled,
  };
}

/**
 * Resolves the ProjectContext passed into the refinement engine.
 * When disabled via Toggle (or absent), returns a clean empty context so repo files
 * are never leaked into the request.
 */
export function resolveContextForEngine(
  state: AttachedContextState,
): ProjectContext {
  if (state.context && state.enabled) {
    return state.context;
  }
  return createEmptyProjectContext();
}
