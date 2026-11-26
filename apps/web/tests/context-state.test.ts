import { describe, expect, it } from "vitest";
import {
  attachDemoContextIfEmpty,
  attachUserContext,
  EMPTY_CONTEXT_STATE,
  reconcileContextOnPromptEdit,
  resolveContextForEngine,
  toggleContextEnabled,
} from "../src/context/context-state.js";
import { DEMO_PROJECT_CONTEXT, DEMO_SCENARIOS } from "../src/demo/scenarios.js";
import { buildContextFromManualText } from "../src/context/browser-context.js";

describe("apps/web context-state isolation & enable/disable toggle", () => {
  it("clears demo context when user empties input or enters a new prompt", () => {
    const scenario = DEMO_SCENARIOS[0]!;
    const withDemo = attachDemoContextIfEmpty(
      EMPTY_CONTEXT_STATE,
      DEMO_PROJECT_CONTEXT,
      "TersePrompt",
    );
    expect(withDemo.source).toBe("demo");
    expect(withDemo.context).toBe(DEMO_PROJECT_CONTEXT);

    // Same demo prompt keeps demo context
    const stillDemo = reconcileContextOnPromptEdit(
      withDemo,
      scenario.rawPrompt,
      scenario.rawPrompt,
    );
    expect(stillDemo.source).toBe("demo");

    // User types a new request -> demo context is automatically cleared
    const afterNewInput = reconcileContextOnPromptEdit(
      withDemo,
      "帮我清理 C 盘",
      scenario.rawPrompt,
    );
    expect(afterNewInput).toEqual(EMPTY_CONTEXT_STATE);
    expect(resolveContextForEngine(afterNewInput).files).toEqual([]);

    // User clears input -> demo context is automatically cleared
    const afterClear = reconcileContextOnPromptEdit(withDemo, "", scenario.rawPrompt);
    expect(afterClear).toEqual(EMPTY_CONTEXT_STATE);
  });

  it("preserves user folder/manual context when editing prompts or clicking demo samples", () => {
    const userCtx = buildContextFromManualText("src/auth/login.ts\nsrc/server.ts");
    const withUser = attachUserContext(userCtx, "manual", "my-api");

    // Clicking a demo sample must NOT overwrite real user context
    const afterDemoClick = attachDemoContextIfEmpty(
      withUser,
      DEMO_PROJECT_CONTEXT,
      "TersePrompt",
    );
    expect(afterDemoClick.source).toBe("manual");
    expect(afterDemoClick.context).toBe(userCtx);

    // Clearing or typing a new prompt keeps real user context attached
    const afterEdit = reconcileContextOnPromptEdit(withUser, "给登录加限流", null);
    expect(afterEdit.source).toBe("manual");
    expect(afterEdit.context).toBe(userCtx);
  });

  it("omits project context from engine when toggle is disabled without losing attached context", () => {
    const userCtx = buildContextFromManualText("packages/cli/src/args.ts\npackages/cli/src/index.ts");
    const attached = attachUserContext(userCtx, "folder", "TersePrompt");

    expect(resolveContextForEngine(attached).files).toEqual([
      "packages/cli/src/args.ts",
      "packages/cli/src/index.ts",
    ]);

    // Toggle OFF -> engine receives empty context, while attached metadata stays preserved
    const disabled = toggleContextEnabled(attached);
    expect(disabled.enabled).toBe(false);
    expect(disabled.context).toBe(userCtx);
    const sentToEngineWhenOff = resolveContextForEngine(disabled);
    expect(sentToEngineWhenOff.files).toEqual([]);
    expect(sentToEngineWhenOff.techStack.languages).toEqual([]);

    // Toggle back ON -> restores user context cleanly
    const reEnabled = toggleContextEnabled(disabled);
    expect(reEnabled.enabled).toBe(true);
    expect(resolveContextForEngine(reEnabled)).toBe(userCtx);
  });
});
