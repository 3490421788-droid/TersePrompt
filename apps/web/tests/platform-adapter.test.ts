import { describe, expect, it } from "vitest";
import {
  createDefaultDesktopPrefs,
  createWebPlatformAdapter,
  isTauriRuntime,
  resolveDesktopViewMode,
  upsertRecentWorkspaceList,
} from "../src/platform/adapter.js";

describe("apps/web platform adapter & desktop bridge helpers", () => {
  it("reports non-Tauri web runtime cleanly in Node/browser environments", () => {
    expect(isTauriRuntime()).toBe(false);
    const webAdapter = createWebPlatformAdapter();
    expect(webAdapter.name).toBe("web");
    expect(webAdapter.isDesktop).toBe(false);
    expect(webAdapter.scanWorkspacePath).toBeUndefined();
    expect(webAdapter.writeBackToPreviousWindow).toBeUndefined();
    expect(webAdapter.setMainPanelHeight).toBeUndefined();
    expect(webAdapter.toggleMainFromOrb).toBeUndefined();
  });

  it("routes view modes accurately between pure web, Spotlight main, and floating orb", () => {
    expect(resolveDesktopViewMode("", false)).toBe("web");
    expect(resolveDesktopViewMode("", true)).toBe("spotlight");
    expect(resolveDesktopViewMode("?view=orb", true)).toBe("orb");
    expect(resolveDesktopViewMode("?view=orb", false)).toBe("orb");
  });

  it("deduplicates case-insensitively and caps recent workspaces to 5 entries", () => {
    let list = upsertRecentWorkspaceList([], "C:\\Workspace\\DemoApp", "DemoApp", "2026-11-26T01:00:00Z");
    list = upsertRecentWorkspaceList(list, "C:\\Workspace\\Repo2", "Repo2", "2026-11-26T02:00:00Z");
    list = upsertRecentWorkspaceList(list, "C:\\Workspace\\Repo3", "Repo3", "2026-11-26T03:00:00Z");
    list = upsertRecentWorkspaceList(list, "C:\\Workspace\\Repo4", "Repo4", "2026-11-26T04:00:00Z");
    list = upsertRecentWorkspaceList(list, "C:\\Workspace\\Repo5", "Repo5", "2026-11-26T05:00:00Z");
    list = upsertRecentWorkspaceList(list, "C:\\Workspace\\Repo6", "Repo6", "2026-11-26T06:00:00Z");

    expect(list).toHaveLength(5);
    expect(list[0]?.name).toBe("Repo6");
    expect(list.some((item) => item.name === "DemoApp")).toBe(false);

    // Re-selecting an existing path with different trailing slash/case moves it to front
    list = upsertRecentWorkspaceList(list, "c:\\workspace\\repo3\\", "Repo3", "2026-11-26T07:00:00Z");
    expect(list).toHaveLength(5);
    expect(list[0]?.name).toBe("Repo3");
  });

  it("enables autoPasteOnWriteBack by default", () => {
    expect(createDefaultDesktopPrefs()).toEqual({ autoPasteOnWriteBack: true });
  });
});
