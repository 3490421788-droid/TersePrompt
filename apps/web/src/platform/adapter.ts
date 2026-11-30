import {
  isLocalBaseUrl,
  type ProjectContext,
  type PromptMode,
} from "@terseprompt/core/browser";
import { getPresetById, type ProviderPresetId } from "../presets";

export type ThemeMode = "dark" | "light";

export interface ProviderSettings {
  presetId: ProviderPresetId;
  baseUrl: string;
  model: string;
  apiKey: string;
}

export interface DesktopPreferences {
  autoPasteOnWriteBack: boolean;
}

export interface RecentWorkspace {
  path: string;
  name: string;
  lastUsedAt: string;
}

export interface WriteBackResult {
  copied: boolean;
  pasted: boolean;
  warning?: string;
}

export interface OrbState {
  panelOpen: boolean;
  busy: boolean;
}

export type DesktopViewMode = "orb" | "spotlight" | "web";

export interface DesktopEventHandlers {
  onGrabbedText?: (text: string) => void;
  onAlwaysOnTopChanged?: (pinned: boolean) => void;
  onWindowShown?: (source?: string) => void;
  onOrbStateChanged?: (state: OrbState) => void;
}

export interface SelectedDirectoryFile {
  relativePath: string;
  readText: () => Promise<string>;
}

/**
 * Platform boundary shared across Phase 2 (pure static Web) and Phase 3 (Tauri v2 desktop).
 * Zero static `@tauri-apps/*` imports: Tauri capabilities are resolved dynamically at runtime
 * through the Tauri v2 global IPC bridge (`window.__TAURI__` / `window.__TAURI_INTERNALS__`).
 */
export interface PlatformAdapter {
  readonly name: "web" | "tauri";
  readonly isDesktop: boolean;
  loadSettings(): ProviderSettings;
  hasSavedSettings(): boolean;
  saveSettings(settings: ProviderSettings): void;
  clearSettings(): void;
  loadTheme(): ThemeMode;
  saveTheme(theme: ThemeMode): void;
  loadPromptMode(): PromptMode;
  savePromptMode(mode: PromptMode): void;
  loadDesktopPrefs(): DesktopPreferences;
  saveDesktopPrefs(prefs: DesktopPreferences): void;
  loadRecentWorkspaces(): RecentWorkspace[];
  rememberWorkspace(path: string, name: string): RecentWorkspace[];
  removeRecentWorkspace(path: string): RecentWorkspace[];
  copyToClipboard(text: string): Promise<boolean>;
  fromFileList(files: FileList | File[]): SelectedDirectoryFile[];
  pickWorkspaceDirectory?: () => Promise<string | null>;
  scanWorkspacePath?: (path: string) => Promise<ProjectContext>;
  writeBackToPreviousWindow?: (
    text: string,
    autoPaste: boolean,
  ) => Promise<WriteBackResult>;
  getAlwaysOnTop?: () => Promise<boolean>;
  setAlwaysOnTop?: (pinned: boolean) => Promise<boolean>;
  hideWindow?: () => Promise<void>;
  setMainPanelHeight?: (logicalHeight: number) => Promise<number>;
  setBusyState?: (busy: boolean) => Promise<void>;
  toggleMainFromOrb?: () => Promise<void>;
  loadEnvProviderDefaults?: () => Promise<ProviderSettings | null>;
  subscribeDesktopEvents?: (handlers: DesktopEventHandlers) => Promise<() => void>;
}

interface TauriEventObject<T> {
  payload: T;
}

interface TauriGlobalBridge {
  core?: {
    invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  };
  event?: {
    listen?: <T>(
      event: string,
      handler: (event: TauriEventObject<T>) => void,
    ) => Promise<() => void>;
  };
}

interface TauriWindowLike {
  __TAURI__?: TauriGlobalBridge;
  __TAURI_INTERNALS__?: {
    invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;
  };
}

const SETTINGS_STORAGE_KEY = "terseprompt.provider.settings.v1";
const THEME_STORAGE_KEY = "terseprompt.theme";
const PROMPT_MODE_STORAGE_KEY = "terseprompt.promptMode.v1";
const DESKTOP_PREFS_KEY = "terseprompt.desktop.prefs.v1";
const RECENT_WORKSPACES_KEY = "terseprompt.desktop.recentWorkspaces.v1";
const MAX_RECENT_WORKSPACES = 5;

export function isTauriRuntime(): boolean {
  if (typeof window === "undefined") return false;
  const win = window as unknown as TauriWindowLike;
  return Boolean(win.__TAURI_INTERNALS__ || win.__TAURI__);
}

export function resolveDesktopViewMode(
  search: string,
  tauriRuntime: boolean,
): DesktopViewMode {
  const params = new URLSearchParams(search);
  if (params.get("view") === "orb") {
    return "orb";
  }
  return tauriRuntime ? "spotlight" : "web";
}

function invokeTauri<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const win = window as unknown as TauriWindowLike;
  const fn = win.__TAURI__?.core?.invoke ?? win.__TAURI_INTERNALS__?.invoke;
  if (!fn) {
    return Promise.reject(new Error(`Tauri IPC bridge unavailable for command "${cmd}".`));
  }
  return fn<T>(cmd, args);
}

async function listenTauriEvent<T>(
  eventName: string,
  callback: (payload: T) => void,
): Promise<() => void> {
  const win = window as unknown as TauriWindowLike;
  const listenFn = win.__TAURI__?.event?.listen;
  if (!listenFn) {
    return () => {};
  }
  return listenFn<T>(eventName, (event) => {
    callback(event.payload);
  });
}

export function createDefaultSettings(): ProviderSettings {
  const deepseek = getPresetById("deepseek");
  return {
    presetId: deepseek.id,
    baseUrl: deepseek.baseUrl,
    model: deepseek.defaultModel,
    apiKey: "",
  };
}

export function createDefaultDesktopPrefs(): DesktopPreferences {
  return {
    autoPasteOnWriteBack: true,
  };
}

export function isProviderReady(settings: ProviderSettings): boolean {
  const baseUrl = settings.baseUrl.trim();
  const model = settings.model.trim();
  if (!baseUrl || !model) return false;
  if (isLocalBaseUrl(baseUrl)) return true;
  return settings.apiKey.trim().length > 0;
}

function applyThemeToDocument(theme: ThemeMode): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.theme = theme;
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) {
    meta.setAttribute("content", theme);
  }
}

function normalizeWorkspacePathKey(p: string): string {
  return p.trim().replace(/[\\/]+$/, "").toLowerCase();
}

export function upsertRecentWorkspaceList(
  existing: RecentWorkspace[],
  path: string,
  name: string,
  nowIso = new Date().toISOString(),
): RecentWorkspace[] {
  const cleanedPath = path.trim();
  if (!cleanedPath) return existing;
  const key = normalizeWorkspacePathKey(cleanedPath);
  const filtered = existing.filter(
    (item) => normalizeWorkspacePathKey(item.path) !== key,
  );
  return [
    { path: cleanedPath, name: name.trim() || cleanedPath, lastUsedAt: nowIso },
    ...filtered,
  ].slice(0, MAX_RECENT_WORKSPACES);
}

function createSharedStorageBase() {
  return {
    loadSettings(): ProviderSettings {
      const defaults = createDefaultSettings();
      try {
        const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
        if (!raw) return defaults;
        const parsed = JSON.parse(raw) as Partial<ProviderSettings>;
        const presetId = parsed.presetId ?? defaults.presetId;
        return {
          presetId,
          baseUrl: typeof parsed.baseUrl === "string" ? parsed.baseUrl : defaults.baseUrl,
          model: typeof parsed.model === "string" ? parsed.model : defaults.model,
          apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey : "",
        };
      } catch {
        return defaults;
      }
    },

    hasSavedSettings(): boolean {
      try {
        return localStorage.getItem(SETTINGS_STORAGE_KEY) !== null;
      } catch {
        return false;
      }
    },

    saveSettings(settings: ProviderSettings): void {
      try {
        localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
      } catch {
        // Storage may be unavailable in strict private browsing modes.
      }
    },

    clearSettings(): void {
      try {
        // Persist explicit Demo choice (empty apiKey) so desktop .env auto-hydration won't override it.
        localStorage.setItem(
          SETTINGS_STORAGE_KEY,
          JSON.stringify(createDefaultSettings()),
        );
      } catch {
        // Ignore storage errors.
      }
    },

    loadTheme(): ThemeMode {
      try {
        const stored = localStorage.getItem(THEME_STORAGE_KEY);
        const theme: ThemeMode = stored === "light" ? "light" : "dark";
        applyThemeToDocument(theme);
        return theme;
      } catch {
        applyThemeToDocument("dark");
        return "dark";
      }
    },

    saveTheme(theme: ThemeMode): void {
      applyThemeToDocument(theme);
      try {
        localStorage.setItem(THEME_STORAGE_KEY, theme);
      } catch {
        // Ignore storage errors.
      }
    },

    loadPromptMode(): PromptMode {
      try {
        const stored = localStorage.getItem(PROMPT_MODE_STORAGE_KEY);
        return stored === "general" ? "general" : "coding";
      } catch {
        return "coding";
      }
    },

    savePromptMode(mode: PromptMode): void {
      try {
        localStorage.setItem(PROMPT_MODE_STORAGE_KEY, mode);
      } catch {
        // Ignore storage errors.
      }
    },

    loadDesktopPrefs(): DesktopPreferences {
      const defaults = createDefaultDesktopPrefs();
      try {
        const raw = localStorage.getItem(DESKTOP_PREFS_KEY);
        if (!raw) return defaults;
        const parsed = JSON.parse(raw) as Partial<DesktopPreferences>;
        return {
          autoPasteOnWriteBack:
            typeof parsed.autoPasteOnWriteBack === "boolean"
              ? parsed.autoPasteOnWriteBack
              : defaults.autoPasteOnWriteBack,
        };
      } catch {
        return defaults;
      }
    },

    saveDesktopPrefs(prefs: DesktopPreferences): void {
      try {
        localStorage.setItem(DESKTOP_PREFS_KEY, JSON.stringify(prefs));
      } catch {
        // Ignore storage errors.
      }
    },

    loadRecentWorkspaces(): RecentWorkspace[] {
      try {
        const raw = localStorage.getItem(RECENT_WORKSPACES_KEY);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed
          .filter(
            (item): item is RecentWorkspace =>
              Boolean(item) &&
              typeof item.path === "string" &&
              typeof item.name === "string",
          )
          .slice(0, MAX_RECENT_WORKSPACES);
      } catch {
        return [];
      }
    },

    rememberWorkspace(path: string, name: string): RecentWorkspace[] {
      const current = this.loadRecentWorkspaces();
      const next = upsertRecentWorkspaceList(current, path, name);
      try {
        localStorage.setItem(RECENT_WORKSPACES_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage errors.
      }
      return next;
    },

    removeRecentWorkspace(path: string): RecentWorkspace[] {
      const key = normalizeWorkspacePathKey(path);
      const next = this.loadRecentWorkspaces().filter(
        (item) => normalizeWorkspacePathKey(item.path) !== key,
      );
      try {
        localStorage.setItem(RECENT_WORKSPACES_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage errors.
      }
      return next;
    },

    fromFileList(files: FileList | File[]): SelectedDirectoryFile[] {
      const list = Array.from(files);
      return list.map((file) => {
        const rel =
          (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
        return {
          relativePath: rel,
          readText: () => file.text(),
        };
      });
    },
  };
}

async function copyViaBrowserDom(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below.
  }

  if (typeof document === "undefined") return false;
  try {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    textarea.style.pointerEvents = "none";
    document.body.appendChild(textarea);
    textarea.select();
    const copied = document.execCommand("copy");
    document.body.removeChild(textarea);
    return copied;
  } catch {
    return false;
  }
}

export function createWebPlatformAdapter(): PlatformAdapter {
  return {
    name: "web",
    isDesktop: false,
    ...createSharedStorageBase(),
    copyToClipboard: copyViaBrowserDom,
  };
}

export function createTauriPlatformAdapter(): PlatformAdapter {
  return {
    name: "tauri",
    isDesktop: true,
    ...createSharedStorageBase(),

    async copyToClipboard(text: string): Promise<boolean> {
      try {
        await invokeTauri<void>("copy_to_clipboard", { text });
        return true;
      } catch {
        return copyViaBrowserDom(text);
      }
    },

    pickWorkspaceDirectory(): Promise<string | null> {
      return invokeTauri<string | null>("pick_workspace_directory");
    },

    scanWorkspacePath(path: string): Promise<ProjectContext> {
      return invokeTauri<ProjectContext>("scan_workspace", { path });
    },

    writeBackToPreviousWindow(
      text: string,
      autoPaste: boolean,
    ): Promise<WriteBackResult> {
      return invokeTauri<WriteBackResult>("write_back_to_previous_window", {
        text,
        autoPaste,
      });
    },

    getAlwaysOnTop(): Promise<boolean> {
      return invokeTauri<boolean>("get_always_on_top");
    },

    setAlwaysOnTop(pinned: boolean): Promise<boolean> {
      return invokeTauri<boolean>("set_always_on_top", { pinned });
    },

    hideWindow(): Promise<void> {
      return invokeTauri<void>("hide_window");
    },

    setMainPanelHeight(logicalHeight: number): Promise<number> {
      return invokeTauri<number>("set_main_panel_height", { logicalHeight });
    },

    setBusyState(busy: boolean): Promise<void> {
      return invokeTauri<void>("set_busy_state", { busy });
    },

    toggleMainFromOrb(): Promise<void> {
      return invokeTauri<void>("toggle_main_from_orb");
    },

    loadEnvProviderDefaults(): Promise<ProviderSettings | null> {
      return invokeTauri<ProviderSettings | null>("load_env_provider_defaults");
    },

    async subscribeDesktopEvents(
      handlers: DesktopEventHandlers,
    ): Promise<() => void> {
      const unsubs: Array<() => void> = [];

      if (handlers.onGrabbedText) {
        const cb = handlers.onGrabbedText;
        unsubs.push(
          await listenTauriEvent<{ text?: string }>(
            "terseprompt://grabbed-text",
            (payload) => {
              if (typeof payload?.text === "string" && payload.text.trim()) {
                cb(payload.text);
              }
            },
          ),
        );
      }

      if (handlers.onAlwaysOnTopChanged) {
        const cb = handlers.onAlwaysOnTopChanged;
        unsubs.push(
          await listenTauriEvent<boolean>(
            "terseprompt://always-on-top-changed",
            (pinned) => {
              if (typeof pinned === "boolean") cb(pinned);
            },
          ),
        );
      }

      if (handlers.onWindowShown) {
        const cb = handlers.onWindowShown;
        unsubs.push(
          await listenTauriEvent<{ source?: string } | null>(
            "terseprompt://window-shown",
            (payload) => {
              cb(typeof payload?.source === "string" ? payload.source : undefined);
            },
          ),
        );
      }

      if (handlers.onOrbStateChanged) {
        const cb = handlers.onOrbStateChanged;
        unsubs.push(
          await listenTauriEvent<OrbState>("terseprompt://orb-state", (payload) => {
            if (payload && typeof payload.panelOpen === "boolean") {
              cb({ panelOpen: payload.panelOpen, busy: Boolean(payload.busy) });
            }
          }),
        );
      }

      return () => {
        for (const unsub of unsubs) {
          try {
            unsub();
          } catch {
            // Ignore cleanup errors.
          }
        }
      };
    },
  };
}

export function createDefaultPlatformAdapter(): PlatformAdapter {
  return isTauriRuntime() ? createTauriPlatformAdapter() : createWebPlatformAdapter();
}

export const defaultPlatformAdapter: PlatformAdapter = createDefaultPlatformAdapter();
