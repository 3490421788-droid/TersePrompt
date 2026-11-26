import { useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  ShieldCheck,
  Trash2,
  Wifi,
  X,
} from "lucide-react";
import {
  OpenAICompatibleProvider,
  isLocalBaseUrl,
} from "@terseprompt/core/browser";
import {
  createDefaultDesktopPrefs,
  createDefaultSettings,
  type DesktopPreferences,
  type ProviderSettings,
} from "../platform/adapter";
import {
  getPresetById,
  PROVIDER_PRESETS,
  type ProviderPresetId,
} from "../presets";

interface SettingsDrawerProps {
  open: boolean;
  settings: ProviderSettings;
  isDesktop?: boolean;
  desktopPrefs?: DesktopPreferences;
  onSaveDesktopPrefs?: (next: DesktopPreferences) => void;
  onClose: () => void;
  onSave: (next: ProviderSettings) => void;
  onClear: () => void;
}

type TestState =
  | { status: "idle" }
  | { status: "testing" }
  | { status: "ok"; message: string }
  | { status: "error"; message: string };

export function SettingsDrawer({
  open,
  settings,
  isDesktop = false,
  desktopPrefs,
  onSaveDesktopPrefs,
  onClose,
  onSave,
  onClear,
}: SettingsDrawerProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);

  const [draft, setDraft] = useState<ProviderSettings>(settings);
  const [prefsDraft, setPrefsDraft] = useState<DesktopPreferences>(
    desktopPrefs ?? createDefaultDesktopPrefs(),
  );
  const [showKey, setShowKey] = useState(false);
  const [testState, setTestState] = useState<TestState>({ status: "idle" });

  useEffect(() => {
    if (open) {
      setDraft(settings);
      setPrefsDraft(desktopPrefs ?? createDefaultDesktopPrefs());
      setShowKey(false);
      setTestState({ status: "idle" });
    }
  }, [open, settings, desktopPrefs]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  const activePreset = getPresetById(draft.presetId);
  const localEndpoint = isLocalBaseUrl(draft.baseUrl);

  function handleSelectPreset(id: ProviderPresetId) {
    const preset = getPresetById(id);
    setTestState({ status: "idle" });
    setDraft((prev) => ({
      ...prev,
      presetId: id,
      baseUrl: id === "custom" ? prev.baseUrl : preset.baseUrl,
      model: id === "custom" ? prev.model : preset.defaultModel,
    }));
  }

  async function handleTestConnection() {
    if (!draft.baseUrl.trim() || !draft.model.trim()) {
      setTestState({ status: "error", message: "请先填写 Base URL 与 Model 名称。" });
      return;
    }
    if (!localEndpoint && !draft.apiKey.trim()) {
      setTestState({
        status: "error",
        message: "远程模型接口需要填写 API Key（本地 Ollama 端点可留空）。",
      });
      return;
    }

    setTestState({ status: "testing" });
    try {
      const provider = new OpenAICompatibleProvider({
        apiKey: draft.apiKey.trim(),
        baseUrl: draft.baseUrl.trim(),
        model: draft.model.trim(),
        timeoutMs: 20_000,
      });
      const res = await provider.testConnection();
      setTestState({
        status: "ok",
        message: `连接成功 · ${res.latencyMs} ms（/${res.checkedVia}，${res.model}）`,
      });
    } catch (err) {
      setTestState({
        status: "error",
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }

  function handleSaveSubmit(e: React.FormEvent) {
    e.preventDefault();
    onSave({
      ...draft,
      baseUrl: draft.baseUrl.trim(),
      model: draft.model.trim(),
      apiKey: draft.apiKey.trim(),
    });
    if (isDesktop && onSaveDesktopPrefs) {
      onSaveDesktopPrefs(prefsDraft);
    }
    onClose();
  }

  function handleClearKey() {
    onClear();
    setDraft(createDefaultSettings());
    setTestState({ status: "idle" });
    onClose();
  }

  return (
    <dialog
      ref={dialogRef}
      className="tp-drawer"
      aria-labelledby="tp-settings-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (sheetRef.current && !sheetRef.current.contains(e.target as Node)) {
          onClose();
        }
      }}
    >
      <div className="flex h-full w-full justify-end">
        <div
          ref={sheetRef}
          className="tp-drawer-sheet flex h-full w-full max-w-[420px] flex-col border-l"
          style={{
            background: "var(--bg-surface)",
            borderColor: "var(--border)",
            boxShadow: "var(--shadow-drawer)",
          }}
        >
          <div
            className="flex h-12 shrink-0 items-center justify-between border-b px-5"
            style={{ borderColor: "var(--border)" }}
          >
            <h2 id="tp-settings-title" className="text-[13px] font-semibold">
              模型与接口设置
            </h2>
            <button
              type="button"
              onClick={onClose}
              className="tp-btn-subtle inline-flex h-7 w-7 items-center justify-center rounded-md cursor-pointer"
              aria-label="关闭设置抽屉"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <form
            onSubmit={handleSaveSubmit}
            className="tp-scroll flex flex-1 flex-col gap-5 overflow-y-auto px-5 py-4"
          >
            <div
              className="flex items-start gap-2.5 rounded-md border px-3 py-2.5 text-xs leading-relaxed"
              style={{
                background: "var(--bg-subtle)",
                borderColor: "var(--border)",
                color: "var(--text-secondary)",
              }}
            >
              <ShieldCheck
                className="mt-0.5 h-3.5 w-3.5 shrink-0"
                style={{ color: "var(--dot-ok)" }}
              />
              <span>
                API Key 仅保存在当前浏览器本地{" "}
                <code className="font-mono text-[11px]">localStorage</code>
                ，请求直连你配置的模型接口，不经过任何服务端中转，也不会打印到控制台日志。
              </span>
            </div>

            <fieldset className="space-y-2 border-0 p-0 m-0">
              <legend
                className="text-xs font-medium"
                style={{ color: "var(--text-secondary)" }}
              >
                厂商预设
              </legend>
              <div className="grid grid-cols-2 gap-1.5">
                {PROVIDER_PRESETS.map((preset) => {
                  const selected = draft.presetId === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => handleSelectPreset(preset.id)}
                      className="rounded-md border px-3 py-1.5 text-left text-xs font-medium transition-colors cursor-pointer"
                      style={{
                        background: selected ? "var(--bg-active)" : "transparent",
                        borderColor: selected ? "var(--border-strong)" : "var(--border)",
                        color: selected ? "var(--text-primary)" : "var(--text-secondary)",
                      }}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
              <p className="m-0 text-[11px]" style={{ color: "var(--text-muted)" }}>
                {activePreset.note}
              </p>
            </fieldset>

            <div className="space-y-3.5">
              <label className="block space-y-1.5">
                <span
                  className="text-xs font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  Base URL
                </span>
                <input
                  type="url"
                  value={draft.baseUrl}
                  onChange={(e) => {
                    setTestState({ status: "idle" });
                    setDraft((prev) => ({ ...prev, baseUrl: e.target.value }));
                  }}
                  placeholder="https://api.deepseek.com/v1"
                  spellCheck={false}
                  autoComplete="off"
                  className="w-full rounded-md border px-3 py-2 font-mono text-xs"
                  style={{
                    background: "var(--bg-canvas)",
                    borderColor: "var(--border)",
                    color: "var(--text-primary)",
                  }}
                />
              </label>

              <label className="block space-y-1.5">
                <span
                  className="text-xs font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  Model
                </span>
                <input
                  type="text"
                  value={draft.model}
                  onChange={(e) => {
                    setTestState({ status: "idle" });
                    setDraft((prev) => ({ ...prev, model: e.target.value }));
                  }}
                  placeholder="deepseek-flash"
                  spellCheck={false}
                  autoComplete="off"
                  className="w-full rounded-md border px-3 py-2 font-mono text-xs"
                  style={{
                    background: "var(--bg-canvas)",
                    borderColor: "var(--border)",
                    color: "var(--text-primary)",
                  }}
                />
              </label>

              <label className="block space-y-1.5">
                <span
                  className="flex items-center justify-between text-xs font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  <span>API Key</span>
                  {localEndpoint && (
                    <span className="text-[11px]" style={{ color: "var(--dot-ok)" }}>
                      本地端点可留空
                    </span>
                  )}
                </span>
                <div className="relative">
                  <input
                    type={showKey ? "text" : "password"}
                    value={draft.apiKey}
                    onChange={(e) => {
                      setTestState({ status: "idle" });
                      setDraft((prev) => ({ ...prev, apiKey: e.target.value }));
                    }}
                    placeholder={localEndpoint ? "本地 Ollama 无需填写" : "sk-..."}
                    spellCheck={false}
                    autoComplete="off"
                    className="w-full rounded-md border py-2 pl-3 pr-9 font-mono text-xs"
                    style={{
                      background: "var(--bg-canvas)",
                      borderColor: "var(--border)",
                      color: "var(--text-primary)",
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => setShowKey((prev) => !prev)}
                    className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 cursor-pointer"
                    style={{ color: "var(--text-muted)" }}
                    aria-label={showKey ? "隐藏 API Key" : "显示 API Key"}
                  >
                    {showKey ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </label>
            </div>

            <div className="space-y-2.5">
              <button
                type="button"
                onClick={handleTestConnection}
                disabled={testState.status === "testing"}
                className="tp-btn-ghost inline-flex w-full items-center justify-center gap-2 rounded-md px-3 py-2 text-xs font-medium cursor-pointer disabled:opacity-50"
              >
                {testState.status === "testing" ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    正在测试连接...
                  </>
                ) : (
                  <>
                    <Wifi className="h-3.5 w-3.5" />
                    测试连接
                  </>
                )}
              </button>

              {testState.status === "ok" && (
                <div
                  className="flex min-w-0 items-start gap-2 rounded-md border px-3 py-2 text-xs"
                  style={{
                    background: "var(--badge-ok-bg)",
                    borderColor: "var(--badge-ok-border)",
                    color: "var(--badge-ok-fg)",
                  }}
                >
                  <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 tabular-nums [overflow-wrap:anywhere]">
                    {testState.message}
                  </span>
                </div>
              )}

              {testState.status === "error" && (
                <div
                  className="flex min-w-0 items-start gap-2 rounded-md border px-3 py-2 text-xs"
                  style={{
                    background: "var(--danger-bg)",
                    borderColor: "var(--danger-border)",
                    color: "var(--danger-fg)",
                  }}
                >
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    {testState.message}
                  </span>
                </div>
              )}
            </div>

            {isDesktop && (
              <div
                className="space-y-3 border-t pt-4"
                style={{ borderColor: "var(--border)" }}
              >
                <div
                  className="text-xs font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  桌面快捷键与贴回
                </div>

                <div
                  className="space-y-1.5 rounded-md border px-3 py-2.5 text-[11.5px]"
                  style={{
                    background: "var(--bg-subtle)",
                    borderColor: "var(--border)",
                    color: "var(--text-secondary)",
                  }}
                >
                  {[
                    ["Alt + Shift + P", "全局唤起 / 隐藏浮窗"],
                    ["Alt + Shift + O / 0", "无痕抓取当前选中文本"],
                    ["Ctrl + Shift + Enter", "一键贴回上一个窗口"],
                    ["Esc", "隐藏面板（悬浮球留桌面）"],
                  ].map(([keys, desc]) => (
                    <div
                      key={keys}
                      className="flex items-center justify-between gap-2"
                    >
                      <span>{desc}</span>
                      <code
                        className="rounded border px-1.5 py-0.5 font-mono text-[10.5px]"
                        style={{
                          background: "var(--bg-canvas)",
                          borderColor: "var(--border)",
                          color: "var(--text-primary)",
                        }}
                      >
                        {keys}
                      </code>
                    </div>
                  ))}
                </div>

                <div className="flex items-center justify-between gap-3 text-xs">
                  <span style={{ color: "var(--text-secondary)" }}>
                    贴回原窗口时自动模拟粘贴（Ctrl+V）
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={prefsDraft.autoPasteOnWriteBack}
                    onClick={() =>
                      setPrefsDraft((prev) => ({
                        ...prev,
                        autoPasteOnWriteBack: !prev.autoPasteOnWriteBack,
                      }))
                    }
                    className="relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border transition-colors cursor-pointer"
                    style={{
                      background: prefsDraft.autoPasteOnWriteBack
                        ? "var(--cta-bg)"
                        : "var(--bg-subtle)",
                      borderColor: prefsDraft.autoPasteOnWriteBack
                        ? "var(--cta-bg)"
                        : "var(--border-hover)",
                    }}
                  >
                    <span
                      className="inline-block h-2.5 w-2.5 rounded-full transition-transform"
                      style={{
                        background: prefsDraft.autoPasteOnWriteBack
                          ? "var(--cta-fg)"
                          : "var(--text-muted)",
                        transform: prefsDraft.autoPasteOnWriteBack
                          ? "translateX(13px)"
                          : "translateX(2px)",
                      }}
                    />
                  </button>
                </div>
              </div>
            )}

            <div
              className="mt-auto flex items-center justify-between gap-2 border-t pt-4"
              style={{ borderColor: "var(--border)" }}
            >
              <button
                type="button"
                onClick={handleClearKey}
                className="tp-btn-subtle inline-flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium cursor-pointer"
              >
                <Trash2 className="h-3.5 w-3.5" />
                切回 Demo
              </button>

              <button
                type="submit"
                className="tp-btn-primary inline-flex items-center gap-1.5 rounded-md px-4 py-1.5 text-xs font-medium cursor-pointer"
              >
                保存配置
              </button>
            </div>
          </form>
        </div>
      </div>
    </dialog>
  );
}
