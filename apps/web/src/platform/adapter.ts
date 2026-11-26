import { isLocalBaseUrl } from "@terseprompt/core/browser";
import { getPresetById, type ProviderPresetId } from "../presets";

export type ThemeMode = "dark" | "light";

export interface ProviderSettings {
  presetId: ProviderPresetId;
  baseUrl: string;
  model: string;
  apiKey: string;
}

export interface SelectedDirectoryFile {
  relativePath: string;
  readText: () => Promise<string>;
}

/**
 * Platform boundary for Phase 2 (Web) -> Phase 3 (Tauri desktop shell).
 * All host capabilities (storage, clipboard, directory picking, theme persistence)
 * live behind this interface so Tauri can swap in native APIs without touching UI flows.
 */
export interface PlatformAdapter {
  readonly name: "web" | "tauri";
  loadSettings(): ProviderSettings;
  saveSettings(settings: ProviderSettings): void;
  clearSettings(): void;
  loadTheme(): ThemeMode;
  saveTheme(theme: ThemeMode): void;
  copyToClipboard(text: string): Promise<boolean>;
  fromFileList(files: FileList | File[]): SelectedDirectoryFile[];
}

const SETTINGS_STORAGE_KEY = "terseprompt.provider.settings.v1";
const THEME_STORAGE_KEY = "terseprompt.theme";

export function createDefaultSettings(): ProviderSettings {
  const deepseek = getPresetById("deepseek");
  return {
    presetId: deepseek.id,
    baseUrl: deepseek.baseUrl,
    model: deepseek.defaultModel,
    apiKey: "",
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

export function createWebPlatformAdapter(): PlatformAdapter {
  return {
    name: "web",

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

    saveSettings(settings: ProviderSettings): void {
      try {
        localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
      } catch {
        // Storage may be unavailable in strict private browsing modes; keep in-memory state.
      }
    },

    clearSettings(): void {
      try {
        localStorage.removeItem(SETTINGS_STORAGE_KEY);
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

    async copyToClipboard(text: string): Promise<boolean> {
      try {
        if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
          await navigator.clipboard.writeText(text);
          return true;
        }
      } catch {
        // Fallback below for non-secure contexts or older WebViews.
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

export const defaultPlatformAdapter: PlatformAdapter = createWebPlatformAdapter();
