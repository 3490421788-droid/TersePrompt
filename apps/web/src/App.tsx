import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Check,
  Copy,
  CornerUpLeft,
  RotateCcw,
  SlidersHorizontal,
} from "lucide-react";
import {
  analyzePrompt,
  estimateTokens,
  OpenAICompatibleProvider,
  refinePrompt,
  type AnalyzeResult,
  type ClarificationAnswers,
  type ProjectContext,
  type PromptMode,
  type RefineResult,
} from "@terseprompt/core/browser";
import {
  ClarificationPanel,
  type QuestionSelectionState,
} from "./components/ClarificationPanel";
import { ContextPanel } from "./components/ContextPanel";
import { HeaderBar } from "./components/HeaderBar";
import { OutputPanel, type OutputViewMode } from "./components/OutputPanel";
import { SettingsDrawer } from "./components/SettingsDrawer";
import {
  attachDemoContextIfEmpty,
  attachUserContext,
  EMPTY_CONTEXT_STATE,
  reconcileContextOnPromptEdit,
  resolveContextForEngine,
  toggleContextEnabled,
  type AttachedContextState,
} from "./context/context-state";
import {
  buildDemoRefineResult,
  DEMO_PROJECT_CONTEXT,
  findMatchingDemoScenario,
  getDemoScenariosForMode,
  type DemoScenario,
} from "./demo/scenarios";
import {
  isContextVisibleForMode,
  reconcileStateOnModeSwitch,
  shouldShowXmlToggleForMode,
} from "./mode/mode-state";
import {
  createDefaultSettings,
  defaultPlatformAdapter,
  isProviderReady,
  type DesktopPreferences,
  type PlatformAdapter,
  type ProviderSettings,
  type RecentWorkspace,
  type ThemeMode,
} from "./platform/adapter";

interface AppProps {
  platform?: PlatformAdapter;
}

type FlowPhase = "idle" | "analyzing" | "clarifying" | "refining" | "done";

const DEMO_SHORT_LABELS: Record<string, string> = {
  "vague-scanner": "模糊优化",
  "explicit-test": "明确指令",
  "implicit-cli-copy": "隐含路径",
  "general-clean-cdrive": "安全清理电脑",
  "general-weekly-report": "整理工作周报",
  "general-clear-copy": "明确短指令",
};

const SPLIT_STORAGE_KEY = "terseprompt.splitRatio";
const DEFAULT_SPLIT_RATIO = 50;
const MIN_SPLIT_RATIO = 25;
const MAX_SPLIT_RATIO = 75;

function clampSplitRatio(value: number): number {
  return Math.min(MAX_SPLIT_RATIO, Math.max(MIN_SPLIT_RATIO, value));
}

function loadSavedSplitRatio(): number {
  try {
    const raw = localStorage.getItem(SPLIT_STORAGE_KEY);
    if (!raw) return DEFAULT_SPLIT_RATIO;
    const parsed = Number.parseFloat(raw);
    return Number.isFinite(parsed) ? clampSplitRatio(parsed) : DEFAULT_SPLIT_RATIO;
  } catch {
    return DEFAULT_SPLIT_RATIO;
  }
}

function saveSplitRatio(ratio: number): void {
  try {
    localStorage.setItem(SPLIT_STORAGE_KEY, ratio.toFixed(2));
  } catch {
    // Ignore storage errors in private mode.
  }
}

function initQuestionSelections(
  analysis: AnalyzeResult,
): Record<string, QuestionSelectionState> {
  const next: Record<string, QuestionSelectionState> = {};
  for (const q of analysis.questions) {
    next[q.id] = {
      selectedOptionId: q.defaultOption || q.options[0]?.id || "A",
      customText: "",
    };
  }
  return next;
}

function buildClarificationsMap(
  analysis: AnalyzeResult,
  selections: Record<string, QuestionSelectionState>,
  useDefaultsOnly: boolean,
): ClarificationAnswers {
  const answers: ClarificationAnswers = {};
  for (const q of analysis.questions) {
    const sel = selections[q.id];
    const custom = !useDefaultsOnly ? sel?.customText.trim() ?? "" : "";
    if (custom) {
      answers[q.question] = custom;
      continue;
    }
    const chosenId = useDefaultsOnly
      ? q.defaultOption
      : sel?.selectedOptionId ?? q.defaultOption;
    const matched = q.options.find((o) => o.id === chosenId) ?? q.options[0];
    if (matched) {
      answers[q.question] = `${matched.id}: ${matched.label}`;
    }
  }
  return answers;
}

export function App({ platform = defaultPlatformAdapter }: AppProps) {
  const [settings, setSettings] = useState<ProviderSettings>(() => platform.loadSettings());
  const [desktopPrefs, setDesktopPrefs] = useState<DesktopPreferences>(() =>
    platform.loadDesktopPrefs(),
  );
  const [recentWorkspaces, setRecentWorkspaces] = useState<RecentWorkspace[]>(() =>
    platform.loadRecentWorkspaces(),
  );
  const [boundWorkspacePath, setBoundWorkspacePath] = useState<string | null>(null);
  const [alwaysOnTop, setAlwaysOnTop] = useState<boolean>(true);
  const [theme, setTheme] = useState<ThemeMode>(() => platform.loadTheme());
  const [promptMode, setPromptMode] = useState<PromptMode>(() => platform.loadPromptMode());
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [rawPrompt, setRawPrompt] = useState("");
  const [contextState, setContextState] =
    useState<AttachedContextState>(EMPTY_CONTEXT_STATE);

  const [phase, setPhase] = useState<FlowPhase>("idle");
  const [activeDemo, setActiveDemo] = useState<DemoScenario | null>(null);
  const [analysis, setAnalysis] = useState<AnalyzeResult | null>(null);
  const [selections, setSelections] = useState<Record<string, QuestionSelectionState>>({});
  const [refineResult, setRefineResult] = useState<RefineResult | null>(null);
  const [outputView, setOutputView] = useState<OutputViewMode>("structured");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [writeBackFeedback, setWriteBackFeedback] = useState<string | null>(null);
  const [splitRatio, setSplitRatio] = useState<number>(() => loadSavedSplitRatio());
  const [isResizing, setIsResizing] = useState(false);

  const mainRef = useRef<HTMLElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const splitRatioRef = useRef(splitRatio);
  splitRatioRef.current = splitRatio;

  const copyTimerRef = useRef<number | null>(null);
  const writeBackTimerRef = useRef<number | null>(null);
  const activeDemoRef = useRef(activeDemo);
  activeDemoRef.current = activeDemo;
  const refineResultRef = useRef(refineResult);
  refineResultRef.current = refineResult;
  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const desktopPrefsRef = useRef(desktopPrefs);
  desktopPrefsRef.current = desktopPrefs;

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      if (writeBackTimerRef.current !== null) {
        window.clearTimeout(writeBackTimerRef.current);
      }
    };
  }, []);

  // Desktop-only lifecycle: sync alwaysOnTop, subscribe to Tauri hotkey/grab events, and handle Esc / Ctrl+Shift+Enter
  useEffect(() => {
    if (!platform.isDesktop) return;
    let disposed = false;
    let unsubEvents: (() => void) | undefined;

    void platform.getAlwaysOnTop?.().then((pinned) => {
      if (!disposed) setAlwaysOnTop(pinned);
    });

    // Auto-hydrate provider config from local .env on first desktop launch (if user hasn't saved settings yet)
    if (!platform.hasSavedSettings() && platform.loadEnvProviderDefaults) {
      void platform
        .loadEnvProviderDefaults()
        .then((envDefaults) => {
          if (disposed || !envDefaults || !isProviderReady(envDefaults)) return;
          setSettings(envDefaults);
          platform.saveSettings(envDefaults);
        })
        .catch(() => {
          // Ignore missing .env cleanly and remain in Demo mode.
        });
    }

    void platform
      .subscribeDesktopEvents?.({
        onGrabbedText: (grabbedText) => {
          setRawPrompt(grabbedText);
          setContextState((prev) =>
            reconcileContextOnPromptEdit(
              prev,
              grabbedText,
              activeDemoRef.current?.rawPrompt ?? null,
            ),
          );
          if (
            activeDemoRef.current &&
            grabbedText.trim() !== activeDemoRef.current.rawPrompt
          ) {
            setActiveDemo(null);
          }
          setErrorMessage(null);
          window.requestAnimationFrame(() => {
            textareaRef.current?.focus();
            textareaRef.current?.setSelectionRange(
              grabbedText.length,
              grabbedText.length,
            );
          });
        },
        onAlwaysOnTopChanged: (pinned) => {
          setAlwaysOnTop(pinned);
        },
        onWindowShown: () => {
          window.requestAnimationFrame(() => {
            textareaRef.current?.focus();
          });
        },
      })
      .then((unsub) => {
        if (disposed) {
          unsub();
        } else {
          unsubEvents = unsub;
        }
      });

    return () => {
      disposed = true;
      unsubEvents?.();
    };
  }, [platform]);

  useEffect(() => {
    if (!platform.isDesktop) return;

    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !settingsOpen) {
        e.preventDefault();
        void platform.hideWindow?.();
        return;
      }

      if (
        (e.ctrlKey || e.metaKey) &&
        e.shiftKey &&
        e.key === "Enter" &&
        phaseRef.current === "done" &&
        refineResultRef.current &&
        platform.writeBackToPreviousWindow
      ) {
        e.preventDefault();
        const promptText = refineResultRef.current.refinedPrompt;
        const autoPaste = desktopPrefsRef.current.autoPasteOnWriteBack;
        void platform.writeBackToPreviousWindow(promptText, autoPaste).then((res) => {
          const msg = res.pasted ? "已贴回原窗口" : "已复制至剪贴板";
          setWriteBackFeedback(msg);
          if (writeBackTimerRef.current !== null) {
            window.clearTimeout(writeBackTimerRef.current);
          }
          writeBackTimerRef.current = window.setTimeout(
            () => setWriteBackFeedback(null),
            2000,
          );
        });
      }
    };

    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [platform, settingsOpen]);

  function updateSplitRatio(next: number, persist = false) {
    const clamped = clampSplitRatio(next);
    setSplitRatio(clamped);
    splitRatioRef.current = clamped;
    if (persist) {
      saveSplitRatio(clamped);
    }
  }

  function handleDividerPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    e.preventDefault();
    const container = mainRef.current;
    if (!container) return;

    setIsResizing(true);
    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const handleMove = (ev: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      const pct = ((ev.clientX - rect.left) / rect.width) * 100;
      updateSplitRatio(pct, false);
    };

    const handleUp = () => {
      setIsResizing(false);
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      saveSplitRatio(splitRatioRef.current);
      window.removeEventListener("pointermove", handleMove);
      window.removeEventListener("pointerup", handleUp);
      window.removeEventListener("pointercancel", handleUp);
    };

    window.addEventListener("pointermove", handleMove);
    window.addEventListener("pointerup", handleUp);
    window.addEventListener("pointercancel", handleUp);
  }

  function handleDividerKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      updateSplitRatio(splitRatio - 2, true);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      updateSplitRatio(splitRatio + 2, true);
    } else if (e.key === "Home" || e.key === "0") {
      e.preventDefault();
      updateSplitRatio(DEFAULT_SPLIT_RATIO, true);
    }
  }

  const liveReady = useMemo(() => isProviderReady(settings), [settings]);
  const rawTokenEst = useMemo(() => estimateTokens(rawPrompt), [rawPrompt]);
  const isBusy = phase === "analyzing" || phase === "refining";
  const activeModeScenarios = useMemo(
    () => getDemoScenariosForMode(promptMode),
    [promptMode],
  );
  const showContextSection = isContextVisibleForMode(promptMode);
  const showXmlToggle = shouldShowXmlToggleForMode(promptMode);

  function createLiveProvider(): OpenAICompatibleProvider {
    return new OpenAICompatibleProvider({
      apiKey: settings.apiKey,
      baseUrl: settings.baseUrl,
      model: settings.model,
    });
  }

  function handleToggleTheme() {
    const next: ThemeMode = theme === "dark" ? "light" : "dark";
    setTheme(next);
    platform.saveTheme(next);
  }

  function handleChangePromptMode(nextMode: PromptMode) {
    if (nextMode === promptMode || isBusy) return;
    const isOtherModeDemo = getDemoScenariosForMode(promptMode).some(
      (s) => s.rawPrompt === rawPrompt.trim(),
    );
    const plan = reconcileStateOnModeSwitch({
      rawPrompt,
      phase,
      isOtherModeDemo,
    });

    setPromptMode(nextMode);
    platform.savePromptMode(nextMode);

    if (plan.clearPrompt) {
      setRawPrompt("");
      setContextState((prev) => reconcileContextOnPromptEdit(prev, "", null));
    }
    if (plan.resetFlow) {
      setActiveDemo(null);
      setAnalysis(null);
      setSelections({});
      setRefineResult(null);
      setErrorMessage(null);
      setCopied(false);
      setWriteBackFeedback(null);
      setPhase("idle");
    }
  }

  function handleSaveSettings(next: ProviderSettings) {
    setSettings(next);
    platform.saveSettings(next);
    setErrorMessage(null);
  }

  function handleSaveDesktopPrefs(next: DesktopPreferences) {
    setDesktopPrefs(next);
    platform.saveDesktopPrefs(next);
  }

  async function handleToggleAlwaysOnTop() {
    if (!platform.setAlwaysOnTop) return;
    try {
      const next = await platform.setAlwaysOnTop(!alwaysOnTop);
      setAlwaysOnTop(next);
    } catch {
      // Keep UI resilient if window call fails.
    }
  }

  async function handleWriteBack() {
    if (!refineResult || !platform.writeBackToPreviousWindow) return;
    try {
      const res = await platform.writeBackToPreviousWindow(
        refineResult.refinedPrompt,
        desktopPrefs.autoPasteOnWriteBack,
      );
      setWriteBackFeedback(res.pasted ? "已贴回原窗口" : "已复制（请手动粘贴）");
      if (writeBackTimerRef.current !== null) {
        window.clearTimeout(writeBackTimerRef.current);
      }
      writeBackTimerRef.current = window.setTimeout(
        () => setWriteBackFeedback(null),
        2200,
      );
    } catch {
      // Safe fallback: ensure clipboard still gets the prompt
      await handleCopyPrompt();
    }
  }

  function handleClearSettings() {
    platform.clearSettings();
    setSettings(createDefaultSettings());
    setErrorMessage(null);
  }

  function handleRawPromptChange(nextValue: string) {
    setRawPrompt(nextValue);
    setContextState((prev) =>
      reconcileContextOnPromptEdit(prev, nextValue, activeDemo?.rawPrompt ?? null),
    );
    if (activeDemo && nextValue.trim() !== activeDemo.rawPrompt) {
      setActiveDemo(null);
    }
  }

  async function runStage2Live(
    input: string,
    ctx: ProjectContext | null,
    answers?: ClarificationAnswers,
    modeOverride?: PromptMode,
  ) {
    const effectiveMode = modeOverride ?? promptMode;
    const effectiveCtx = effectiveMode === "general" ? null : ctx;
    setPhase("refining");
    setErrorMessage(null);
    try {
      const result = await refinePrompt(
        input,
        effectiveCtx,
        answers,
        createLiveProvider(),
        effectiveMode,
      );
      setRefineResult(result);
      setPhase("done");
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
      setPhase(analysis?.needsClarification ? "clarifying" : "idle");
    }
  }

  async function handleAnalyze(
    overridePrompt?: string,
    overrideContextState?: AttachedContextState,
  ) {
    const input = (overridePrompt ?? rawPrompt).trim();
    const effectiveState = overrideContextState ?? contextState;

    if (!input) {
      setErrorMessage("请先输入需求内容，或点击右上角快捷样例体验。");
      return;
    }

    setErrorMessage(null);
    setRefineResult(null);
    setCopied(false);

    if (!liveReady) {
      const matchedDemo = findMatchingDemoScenario(input, promptMode);
      if (!matchedDemo) {
        setActiveDemo(null);
        setAnalysis(null);
        setPhase("idle");
        setErrorMessage(
          "当前处于免 Key Demo 模式，仅支持当前模式内置的 3 个样例。点击右上角「设置」填写 API Key 或本地 Ollama 端点即可提纯任意需求。",
        );
        return;
      }

      setActiveDemo(matchedDemo);
      setPhase("analyzing");
      await new Promise((r) => window.setTimeout(r, 200));

      const demoAnalysis = matchedDemo.analysis;
      setAnalysis(demoAnalysis);
      setSelections(initQuestionSelections(demoAnalysis));

      if (!demoAnalysis.needsClarification) {
        setPhase("refining");
        await new Promise((r) => window.setTimeout(r, 180));
        const demoRefined = buildDemoRefineResult(
          matchedDemo,
          promptMode === "general" ? null : resolveContextForEngine(effectiveState),
        );
        setRefineResult(demoRefined);
        setPhase("done");
      } else {
        setPhase("clarifying");
      }
      return;
    }

    setActiveDemo(null);
    setPhase("analyzing");
    const ctx =
      promptMode === "general" ? null : resolveContextForEngine(effectiveState);

    try {
      const stage1 = await analyzePrompt(input, ctx, createLiveProvider(), promptMode);
      setAnalysis(stage1);
      setSelections(initQuestionSelections(stage1));

      if (!stage1.needsClarification) {
        await runStage2Live(input, ctx, undefined, promptMode);
      } else {
        setPhase("clarifying");
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
      setPhase("idle");
    }
  }

  async function handleDirectRefine() {
    const input = rawPrompt.trim();
    if (!input) {
      setErrorMessage("请先输入需求内容。");
      return;
    }
    if (!liveReady) {
      await handleAnalyze(input);
      return;
    }
    setActiveDemo(null);
    setAnalysis(null);
    setRefineResult(null);
    const ctx = promptMode === "general" ? null : resolveContextForEngine(contextState);
    await runStage2Live(input, ctx, undefined, promptMode);
  }

  async function handleGenerateFromClarifications(useDefaultsOnly: boolean) {
    if (!analysis) return;
    const answers = buildClarificationsMap(analysis, selections, useDefaultsOnly);
    const ctx = promptMode === "general" ? null : resolveContextForEngine(contextState);

    if (activeDemo && !liveReady) {
      setPhase("refining");
      await new Promise((r) => window.setTimeout(r, 180));
      const demoRefined = buildDemoRefineResult(activeDemo, ctx, answers);
      setRefineResult(demoRefined);
      setPhase("done");
      return;
    }

    await runStage2Live(rawPrompt.trim(), ctx, answers, promptMode);
  }

  function handleSelectDemo(scenario: DemoScenario) {
    setRawPrompt(scenario.rawPrompt);
    setActiveDemo(scenario);
    const nextCtxState =
      scenario.mode === "coding"
        ? attachDemoContextIfEmpty(contextState, DEMO_PROJECT_CONTEXT, "TersePrompt")
        : contextState;
    if (scenario.mode === "coding") {
      setContextState(nextCtxState);
    }
    void handleAnalyze(scenario.rawPrompt, nextCtxState);
  }

  async function handleCopyPrompt() {
    if (!refineResult) return;
    const ok = await platform.copyToClipboard(refineResult.refinedPrompt);
    if (ok) {
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 2000);
    } else {
      setErrorMessage("浏览器拒绝访问剪贴板，请切换至 XML 视图手动复制。");
    }
  }

  function handleReset() {
    setRawPrompt("");
    setActiveDemo(null);
    setContextState((prev) => reconcileContextOnPromptEdit(prev, "", null));
    setAnalysis(null);
    setSelections({});
    setRefineResult(null);
    setErrorMessage(null);
    setCopied(false);
    setPhase("idle");
  }

  const stageStep =
    phase === "done" || phase === "refining"
      ? 3
      : phase === "clarifying"
        ? 2
        : 1;

  const canReturnToClarify = Boolean(
    analysis?.needsClarification && analysis.questions.length > 0,
  );

  return (
    <div
      className="flex min-h-screen flex-col min-[840px]:h-screen min-[840px]:overflow-hidden"
      style={{ background: "var(--bg-canvas)" }}
    >
      <HeaderBar
        settings={settings}
        theme={theme}
        promptMode={promptMode}
        modeDisabled={isBusy}
        onChangePromptMode={handleChangePromptMode}
        isDesktop={platform.isDesktop}
        alwaysOnTop={alwaysOnTop}
        onToggleAlwaysOnTop={() => void handleToggleAlwaysOnTop()}
        onToggleTheme={handleToggleTheme}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      {/* Full-height 50/50 resizable dual-pane workbench from >= 840px */}
      <main
        ref={mainRef}
        className="tp-split-main flex flex-1 flex-col min-[840px]:h-[calc(100vh-48px)] min-[840px]:overflow-hidden"
        style={{ "--split-left": `${splitRatio}%` } as CSSProperties}
      >
        {/* LEFT PANE: Prompt Input + Compact Context + Action Footer */}
        <section
          className="flex min-w-0 flex-col border-b min-[840px]:h-full min-[840px]:overflow-hidden min-[840px]:border-b-0"
          style={{
            background: "var(--bg-canvas)",
            borderColor: "var(--border)",
          }}
        >
          {/* Left top subheader (44px) */}
          <div
            className="flex h-11 shrink-0 items-center justify-between gap-2 border-b px-3.5 min-[1100px]:px-5"
            style={{ borderColor: "var(--border)" }}
          >
            <div className="flex items-baseline gap-1.5 shrink-0">
              <h1 className="m-0 text-xs font-medium" style={{ color: "var(--text-primary)" }}>
                原始需求
              </h1>
              <span
                className="font-mono text-[11px] tabular-nums"
                style={{ color: "var(--text-muted)" }}
              >
                ~{rawTokenEst}t
              </span>
            </div>

            <div className="flex items-center gap-0.5 overflow-x-auto">
              {activeModeScenarios.map((scenario) => {
                const active = rawPrompt.trim() === scenario.rawPrompt;
                return (
                  <button
                    key={scenario.id}
                    type="button"
                    disabled={isBusy}
                    onClick={() => handleSelectDemo(scenario)}
                    className="tp-btn-subtle shrink-0 rounded px-1.5 py-1 text-[11px] cursor-pointer disabled:opacity-50 min-[1100px]:px-2"
                    style={{
                      background: active ? "var(--bg-active)" : undefined,
                      color: active ? "var(--text-primary)" : undefined,
                    }}
                    title={scenario.rawPrompt}
                  >
                    {DEMO_SHORT_LABELS[scenario.id] ?? scenario.tag}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Main spacious borderless textarea */}
          <div className="flex min-h-[190px] flex-1 flex-col min-[840px]:min-h-0">
            <textarea
              ref={textareaRef}
              value={rawPrompt}
              onChange={(e) => handleRawPromptChange(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                  e.preventDefault();
                  void handleAnalyze();
                }
              }}
              placeholder={
                promptMode === "general"
                  ? "描述你想让 AI 帮你做什么，例如：\n• 安全清理 C 盘空间，避免误删系统或常用软件数据\n• 把零散会议与工作笔记整理成发给主管的简明周报\n• 规划一次 3 天 2 晚的杭州轻松旅行行程"
                  : "描述要新增的功能、修复的 Bug 或重构目标，例如：\n• 给登录接口加上限流并补单测\n• 优化目录扫描器在权限不足与符号链接下的容错\n• 给 CLI 增加将输出复制到剪贴板的 --copy 开关"
              }
              className="tp-bare-input tp-scroll h-full w-full flex-1 resize-none border-0 bg-transparent px-3.5 py-4 text-[13.5px] leading-[1.7] min-[1100px]:px-5 min-[1100px]:text-[14px]"
              style={{ color: "var(--text-primary)" }}
            />
          </div>

          {/* Compact collapsible context attachment (coding mode only) */}
          {showContextSection && (
            <ContextPanel
              platform={platform}
              contextState={contextState}
              boundWorkspacePath={boundWorkspacePath}
              recentWorkspaces={recentWorkspaces}
              onAttachContext={(ctx, src, label, nativePath) => {
                setContextState(attachUserContext(ctx, src, label));
                setBoundWorkspacePath(nativePath ?? null);
                if (nativePath) {
                  setRecentWorkspaces(
                    platform.rememberWorkspace(nativePath, label ?? ctx.rootName),
                  );
                }
              }}
              onRemoveRecentWorkspace={(pathToRemove) => {
                setRecentWorkspaces(platform.removeRecentWorkspace(pathToRemove));
                if (
                  boundWorkspacePath &&
                  boundWorkspacePath.toLowerCase() === pathToRemove.toLowerCase()
                ) {
                  setBoundWorkspacePath(null);
                }
              }}
              onToggleEnabled={() => setContextState((prev) => toggleContextEnabled(prev))}
              onClearContext={() => {
                setContextState(EMPTY_CONTEXT_STATE);
                setBoundWorkspacePath(null);
              }}
            />
          )}

          {/* Pinned bottom action bar */}
          <div
            className="flex h-13 shrink-0 items-center justify-between gap-2 border-t px-3.5 min-[1100px]:px-5"
            style={{ borderColor: "var(--border)" }}
          >
            <span
              className="hidden min-[960px]:inline font-mono text-[11px]"
              style={{ color: "var(--text-muted)" }}
            >
              ⌘/Ctrl + Enter
            </span>

            <div className="ml-auto flex items-center gap-2">
              {liveReady && (
                <button
                  type="button"
                  disabled={isBusy || !rawPrompt.trim()}
                  onClick={() => void handleDirectRefine()}
                  className="tp-btn-ghost inline-flex h-8 items-center rounded-md px-2.5 text-xs font-medium cursor-pointer disabled:opacity-40 min-[1100px]:px-3"
                >
                  直接精炼
                </button>
              )}

              <button
                type="button"
                disabled={isBusy || !rawPrompt.trim()}
                onClick={() => void handleAnalyze()}
                className="tp-btn-primary inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium cursor-pointer disabled:opacity-40 min-[1100px]:px-3.5"
              >
                <span>{phase === "analyzing" ? "分析中..." : "分析需求"}</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </section>

        {/* DRAGGABLE CENTER DIVIDER (desktop >= 840px) */}
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="拖动调整左右工作区宽度（双击恢复 50/50）"
          aria-valuemin={MIN_SPLIT_RATIO}
          aria-valuemax={MAX_SPLIT_RATIO}
          aria-valuenow={Math.round(splitRatio)}
          tabIndex={0}
          data-dragging={isResizing ? "true" : "false"}
          title="左右拖动调整宽度 · 双击恢复 50 / 50"
          onPointerDown={handleDividerPointerDown}
          onDoubleClick={() => updateSplitRatio(DEFAULT_SPLIT_RATIO, true)}
          onKeyDown={handleDividerKeyDown}
          className="tp-resizer hidden min-[840px]:block"
        />

        {/* RIGHT PANE: Integrated Stage Header + Dynamic Clarification / XML Output */}
        <section
          className="flex min-w-0 flex-1 flex-col min-[840px]:h-full min-[840px]:overflow-hidden"
          style={{ background: "var(--bg-pane-output)" }}
        >
          {/* Integrated 44px Stage + Output Metadata Header */}
          <div
            className="flex h-11 shrink-0 items-center justify-between gap-2 border-b px-4 min-[1100px]:px-6"
            style={{ borderColor: "var(--border)" }}
          >
            <nav
              aria-label="提纯流程阶段"
              className="flex h-full items-center gap-2.5 text-xs min-[1100px]:gap-4"
            >
              {[
                { step: 1, label: "1. 输入需求", short: "1. 需求" },
                { step: 2, label: "2. 边界澄清", short: "2. 澄清" },
                {
                  step: 3,
                  label: promptMode === "general" ? "3. 最终指令" : "3. XML 指令",
                  short: promptMode === "general" ? "3. 指令" : "3. XML",
                },
              ].map((item) => {
                const active = stageStep === item.step;
                const done = stageStep > item.step;
                return (
                  <span
                    key={item.step}
                    className="relative inline-flex h-full shrink-0 items-center gap-1.5 font-mono text-[11px] tabular-nums min-[1100px]:text-[11.5px]"
                    style={{
                      color: active
                        ? "var(--text-primary)"
                        : done
                          ? "var(--text-secondary)"
                          : "var(--text-muted)",
                    }}
                  >
                    {done && (
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ background: "var(--dot-ok)" }}
                      />
                    )}
                    <span className="hidden min-[1060px]:inline">{item.label}</span>
                    <span className="min-[1060px]:hidden">{item.short}</span>
                    {active && (
                      <span
                        className="absolute inset-x-0 bottom-0 h-[1.5px]"
                        style={{ background: "var(--text-primary)" }}
                      />
                    )}
                  </span>
                );
              })}
            </nav>

            {/* Right-side live output metadata & quick copy */}
            <div className="flex items-center gap-1.5 shrink-0 min-[1100px]:gap-2">
              {phase === "done" && refineResult ? (
                <>
                  <span
                    className="hidden min-[960px]:inline font-mono text-[11px] tabular-nums"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {refineResult.estimatedTokens.refinedPrompt}t
                  </span>

                  {refineResult.validation.valid ? (
                    <span
                      className="hidden min-[1120px]:inline-flex items-center gap-1.5 rounded border px-1.5 py-0.5 font-mono text-[10.5px]"
                      style={{
                        background: "var(--badge-ok-bg)",
                        borderColor: "var(--badge-ok-border)",
                        color: "var(--badge-ok-fg)",
                      }}
                    >
                      <span
                        className="h-1.5 w-1.5 rounded-full"
                        style={{ background: "var(--dot-ok)" }}
                      />
                      Anti-Fluff PASS
                    </span>
                  ) : (
                    <span
                      className="hidden min-[1120px]:inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10.5px]"
                      style={{
                        background: "var(--badge-warn-bg)",
                        borderColor: "var(--badge-warn-border)",
                        color: "var(--badge-warn-fg)",
                      }}
                      title={refineResult.validation.violations
                        .map((v) => v.message)
                        .join("\n")}
                    >
                      <AlertTriangle className="h-3 w-3" />
                      {refineResult.validation.violations.length}
                    </span>
                  )}

                  {showXmlToggle && (
                    <div
                      className="inline-flex rounded-md border p-0.5"
                      style={{
                        background: "var(--bg-canvas)",
                        borderColor: "var(--border)",
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => setOutputView("structured")}
                        className="rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer"
                        style={{
                          background:
                            outputView === "structured"
                              ? "var(--bg-active)"
                              : "transparent",
                          color:
                            outputView === "structured"
                              ? "var(--text-primary)"
                              : "var(--text-muted)",
                        }}
                      >
                        结构化
                      </button>
                      <button
                        type="button"
                        onClick={() => setOutputView("xml")}
                        className="rounded px-2 py-0.5 font-mono text-[11px] font-medium cursor-pointer"
                        style={{
                          background:
                            outputView === "xml" ? "var(--bg-active)" : "transparent",
                          color:
                            outputView === "xml"
                              ? "var(--text-primary)"
                              : "var(--text-muted)",
                        }}
                      >
                        XML
                      </button>
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={() => void handleCopyPrompt()}
                    className="tp-btn-ghost inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[11.5px] font-medium cursor-pointer min-[1100px]:px-2.5"
                  >
                    {copied ? (
                      <>
                        <Check
                          className="h-3 w-3"
                          style={{ color: "var(--dot-ok)" }}
                        />
                        <span>已复制</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-3 w-3" />
                        <span>复制</span>
                      </>
                    )}
                  </button>
                </>
              ) : (
                activeDemo &&
                !liveReady && (
                  <span
                    className="font-mono text-[10.5px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    Demo 模拟
                  </span>
                )
              )}
            </div>
          </div>

          {/* Scrollable right workspace body */}
          <div className="tp-scroll flex-1 overflow-y-auto px-4 py-4 min-[1100px]:px-7 min-[1100px]:py-5">
            {errorMessage && (
              <div
                role="alert"
                className="mb-5 flex min-w-0 items-start justify-between gap-3 rounded-md border px-3.5 py-2.5 text-xs"
                style={{
                  background: "var(--danger-bg)",
                  borderColor: "var(--danger-border)",
                  color: "var(--danger-fg)",
                }}
              >
                <div className="flex min-w-0 flex-1 items-start gap-2">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <p className="m-0 min-w-0 flex-1 leading-relaxed [overflow-wrap:anywhere]">
                    {errorMessage}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSettingsOpen(true)}
                  className="tp-btn-ghost shrink-0 rounded px-2 py-1 text-[11px] cursor-pointer"
                >
                  打开设置
                </button>
              </div>
            )}

            {/* Empty State */}
            {phase === "idle" && !analysis && !refineResult && (
              <div className="mx-auto max-w-[560px] py-6 min-[1100px]:py-12">
                <h2 className="m-0 text-[15px] font-semibold tracking-[-0.01em]">
                  {promptMode === "general"
                    ? "先厘清核心意图，再输出清晰指令"
                    : "先澄清工程边界，再输出可执行指令"}
                </h2>
                <p
                  className="mt-2 text-xs leading-[1.7]"
                  style={{ color: "var(--text-secondary)" }}
                >
                  {promptMode === "general"
                    ? "适用于写作、调研、日常电脑操作与通用 AI 助手提问：在左侧用大白话描述想法，模糊时生成最多 3 个日常边界选择题，最终整理为干净、无角色扮演废话、可直接发送的自然语言指令。"
                    : "专为 Coding Agent 设计：在左侧描述编程任务并可选附着本地代码库结构。模糊度达到阈值（≥ 0.55）时生成最多 3 个带推荐项的澄清问题；明确指令自动跳过反问，直接编译为无废话、无占位符的结构化 XML。"}
                </p>

                <div
                  className="mt-6 border-t pt-5"
                  style={{ borderColor: "var(--border)" }}
                >
                  <div
                    className="mb-2.5 text-[11px] font-medium"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {liveReady ? "点击立即用当前模型运行样例" : "免 Key 体验内置样例"}
                  </div>

                  <div className="divide-y" style={{ borderColor: "var(--border)" }}>
                    {activeModeScenarios.map((scenario) => (
                      <button
                        key={scenario.id}
                        type="button"
                        onClick={() => handleSelectDemo(scenario)}
                        className="tp-btn-subtle flex w-full items-center justify-between gap-3 py-2.5 px-2 -mx-2 rounded-md text-left cursor-pointer"
                      >
                        <div className="min-w-0 flex items-baseline gap-2.5">
                          <span
                            className="shrink-0 font-mono text-[11px]"
                            style={{ color: "var(--text-muted)" }}
                          >
                            {DEMO_SHORT_LABELS[scenario.id] ?? scenario.tag}
                          </span>
                          <span
                            className="truncate text-xs"
                            style={{ color: "var(--text-primary)" }}
                          >
                            {scenario.rawPrompt}
                          </span>
                        </div>
                        <ArrowRight
                          className="h-3.5 w-3.5 shrink-0"
                          style={{ color: "var(--text-muted)" }}
                        />
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* Skeleton Loading State */}
            {isBusy && (
              <div className="space-y-4 py-2" aria-live="polite">
                <div className="flex items-center justify-between text-xs">
                  <span style={{ color: "var(--text-secondary)" }}>
                    {phase === "analyzing"
                      ? "正在分析意图与关键边界..."
                      : promptMode === "general"
                        ? "正在整理自然语言指令..."
                        : "正在编译极简 XML 工程指令..."}
                  </span>
                  <span
                    className="font-mono text-[11px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {liveReady ? settings.model : "demo"}
                  </span>
                </div>
                <div className="tp-skeleton h-3 w-2/3 rounded" />
                <div className="tp-skeleton h-3 w-4/5 rounded" />
                <div className="tp-skeleton h-20 w-full rounded-md" />
                <div className="tp-skeleton h-16 w-full rounded-md" />
              </div>
            )}

            {/* Stage 1 Clarification View */}
            {analysis &&
              (phase === "clarifying" ||
                (phase === "done" && !analysis.needsClarification)) && (
                <div
                  className={
                    phase === "done" && refineResult ? "mb-6 border-b pb-5" : ""
                  }
                  style={{ borderColor: "var(--border)" }}
                >
                  <ClarificationPanel
                    analysis={analysis}
                    selections={selections}
                    isRefining={false}
                    onSelectOption={(qId, optId) =>
                      setSelections((prev) => ({
                        ...prev,
                        [qId]: { selectedOptionId: optId, customText: "" },
                      }))
                    }
                    onCustomChange={(qId, text) =>
                      setSelections((prev) => ({
                        ...prev,
                        [qId]: {
                          selectedOptionId: prev[qId]?.selectedOptionId ?? "A",
                          customText: text,
                        },
                      }))
                    }
                  />
                </div>
              )}

            {/* Stage 2 Refined Output View */}
            {refineResult && phase === "done" && (
              <OutputPanel
                result={refineResult}
                viewMode={outputView}
                mode={promptMode}
              />
            )}
          </div>

          {/* Pinned right footer when clarifying or done */}
          {phase === "clarifying" && analysis?.needsClarification && (
            <div
              className="flex h-13 shrink-0 items-center justify-between gap-2 border-t px-4 min-[1100px]:px-7"
              style={{ borderColor: "var(--border)" }}
            >
              <span
                className="font-mono text-[11px] tabular-nums"
                style={{ color: "var(--text-muted)" }}
              >
                {analysis.questions.length} 项待确认
              </span>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleGenerateFromClarifications(true)}
                  className="tp-btn-ghost inline-flex h-8 items-center rounded-md px-2.5 text-xs font-medium cursor-pointer disabled:opacity-40 min-[1100px]:px-3"
                >
                  全采纳推荐生成
                </button>
                <button
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleGenerateFromClarifications(false)}
                  className="tp-btn-primary inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium cursor-pointer disabled:opacity-40 min-[1100px]:px-3.5"
                >
                  <span>按所选生成</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          )}

          {phase === "done" && refineResult && (
            <div
              className="flex h-13 shrink-0 items-center justify-between gap-2 border-t px-4 min-[1100px]:px-7"
              style={{ borderColor: "var(--border)" }}
            >
              <div className="flex items-center gap-1.5 min-[1100px]:gap-2">
                {canReturnToClarify && (
                  <button
                    type="button"
                    onClick={() => setPhase("clarifying")}
                    className="tp-btn-ghost inline-flex h-8 items-center gap-1.5 rounded-md px-2.5 text-xs font-medium cursor-pointer min-[1100px]:px-3"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    返回修改反问
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleReset}
                  className="tp-btn-subtle inline-flex h-8 items-center gap-1.5 rounded-md px-2 text-xs font-medium cursor-pointer min-[1100px]:px-2.5"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  清空重来
                </button>
              </div>

              <div className="flex items-center gap-2">
                {platform.isDesktop && platform.writeBackToPreviousWindow && (
                  <button
                    type="button"
                    onClick={() => void handleWriteBack()}
                    className="tp-btn-ghost inline-flex h-8 items-center gap-1.5 rounded-md px-3 text-xs font-medium cursor-pointer"
                    title="写入剪贴板、隐藏浮窗并贴回上一个活动窗口 (Ctrl+Shift+Enter)"
                  >
                    <CornerUpLeft className="h-3.5 w-3.5" />
                    <span>{writeBackFeedback ?? "贴回原窗口"}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => void handleCopyPrompt()}
                  className="tp-btn-primary inline-flex h-8 items-center gap-1.5 rounded-md px-3.5 text-xs font-medium cursor-pointer min-[1100px]:px-4"
                >
                  {copied ? (
                    <>
                      <Check className="h-3.5 w-3.5" />
                      <span>已复制</span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copy Prompt</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}
        </section>
      </main>

      <SettingsDrawer
        open={settingsOpen}
        settings={settings}
        isDesktop={platform.isDesktop}
        desktopPrefs={desktopPrefs}
        onSaveDesktopPrefs={handleSaveDesktopPrefs}
        onClose={() => setSettingsOpen(false)}
        onSave={handleSaveSettings}
        onClear={handleClearSettings}
      />
    </div>
  );
}
