import { Moon, Pin, PinOff, Settings2, Sun } from "lucide-react";
import type { PromptMode } from "@terseprompt/core/browser";
import { isProviderReady, type ProviderSettings, type ThemeMode } from "../platform/adapter";
import { BrandMark } from "./BrandMark";
import { ModeSegmentedControl } from "./ModeSegmentedControl";

interface HeaderBarProps {
  settings: ProviderSettings;
  theme: ThemeMode;
  promptMode: PromptMode;
  modeDisabled?: boolean;
  onChangePromptMode: (mode: PromptMode) => void;
  isDesktop?: boolean;
  alwaysOnTop?: boolean;
  onToggleAlwaysOnTop?: () => void;
  onToggleTheme: () => void;
  onOpenSettings: () => void;
}

export function HeaderBar({
  settings,
  theme,
  promptMode,
  modeDisabled = false,
  onChangePromptMode,
  isDesktop = false,
  alwaysOnTop = true,
  onToggleAlwaysOnTop,
  onToggleTheme,
  onOpenSettings,
}: HeaderBarProps) {
  const liveReady = isProviderReady(settings);

  return (
    <header
      className="flex h-12 shrink-0 items-center justify-between gap-2 border-b px-4 sm:px-5"
      style={{
        background: "var(--bg-canvas)",
        borderColor: "var(--border)",
      }}
    >
      <div className="flex items-center gap-3 min-w-0">
        <div className="flex items-center gap-2 shrink-0">
          <BrandMark className="h-[18px] w-[18px] shrink-0" />
          <span className="text-[14px] font-semibold tracking-[-0.015em]">
            TersePrompt
          </span>
        </div>

        <ModeSegmentedControl
          value={promptMode}
          onChange={onChangePromptMode}
          disabled={modeDisabled}
        />
      </div>

      <div className="flex items-center gap-1 shrink-0">
        <button
          type="button"
          onClick={onOpenSettings}
          className="tp-btn-subtle inline-flex h-7 items-center gap-2 rounded-md px-2.5 text-xs cursor-pointer"
          title="点击切换模型或配置 API Key"
        >
          <span
            className="h-1.5 w-1.5 shrink-0 rounded-full"
            style={{ background: liveReady ? "var(--dot-ok)" : "var(--dot-warn)" }}
          />
          <span
            className="font-mono text-[12px] truncate max-w-[160px] sm:max-w-[220px]"
            style={{ color: "var(--text-secondary)" }}
          >
            {liveReady ? settings.model : "Demo 模式"}
          </span>
        </button>

        {isDesktop && onToggleAlwaysOnTop && (
          <button
            type="button"
            onClick={onToggleAlwaysOnTop}
            className="tp-btn-subtle inline-flex h-7 w-7 items-center justify-center rounded-md cursor-pointer"
            style={{
              background: alwaysOnTop ? "var(--bg-active)" : undefined,
              color: alwaysOnTop ? "var(--text-primary)" : "var(--text-muted)",
            }}
            aria-pressed={alwaysOnTop}
            aria-label={alwaysOnTop ? "取消窗口置顶" : "钉住窗口置顶"}
            title={alwaysOnTop ? "已置顶（点击取消置顶）" : "未置顶（点击钉住浮窗）"}
          >
            {alwaysOnTop ? (
              <Pin className="h-3.5 w-3.5" strokeWidth={1.75} />
            ) : (
              <PinOff className="h-3.5 w-3.5" strokeWidth={1.75} />
            )}
          </button>
        )}

        <button
          type="button"
          onClick={onToggleTheme}
          className="tp-btn-subtle inline-flex h-7 w-7 items-center justify-center rounded-md cursor-pointer"
          aria-label={theme === "dark" ? "切换到浅色主题" : "切换到深色主题"}
          title={theme === "dark" ? "切换到浅色主题" : "切换到深色主题"}
        >
          {theme === "dark" ? (
            <Sun className="h-3.5 w-3.5" strokeWidth={1.75} />
          ) : (
            <Moon className="h-3.5 w-3.5" strokeWidth={1.75} />
          )}
        </button>

        <button
          type="button"
          onClick={onOpenSettings}
          className="tp-btn-ghost inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium cursor-pointer"
        >
          <Settings2 className="h-3.5 w-3.5" strokeWidth={1.75} />
          <span>设置</span>
        </button>
      </div>
    </header>
  );
}
