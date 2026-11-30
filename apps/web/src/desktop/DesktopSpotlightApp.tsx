import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  Copy,
  CornerUpLeft,
  FileCode2,
  FolderOpen,
  Loader2,
  Pin,
  PinOff,
  RefreshCw,
  RotateCcw,
  Settings2,
  SlidersHorizontal,
  X,
} from "lucide-react";
import {
  analyzePrompt,
  estimateTokens,
  formatProjectContextForPrompt,
  OpenAICompatibleProvider,
  refinePrompt,
  type AnalyzeResult,
  type ClarificationAnswers,
  type ProjectContext,
  type PromptMode,
  type RefineResult,
} from "@terseprompt/core/browser";
import { BrandMark } from "../components/BrandMark";
import type { QuestionSelectionState } from "../components/ClarificationPanel";
import { ModeSegmentedControl } from "../components/ModeSegmentedControl";
import { OutputPanel, type OutputViewMode } from "../components/OutputPanel";
import { SettingsDrawer } from "../components/SettingsDrawer";
import { buildContextFromManualText } from "../context/browser-context";
import {
  attachDemoContextIfEmpty,
  attachUserContext,
  EMPTY_CONTEXT_STATE,
  reconcileContextOnPromptEdit,
  resolveContextForEngine,
  toggleContextEnabled,
  type AttachedContextState,
} from "../context/context-state";
import {
  buildDemoRefineResult,
  DEMO_PROJECT_CONTEXT,
  findMatchingDemoScenario,
  getDemoScenariosForMode,
  type DemoScenario,
} from "../demo/scenarios";
import {
  isContextVisibleForMode,
  MODE_DIMENSION_LABELS,
  reconcileStateOnModeSwitch,
  shouldShowXmlToggleForMode,
} from "../mode/mode-state";
import {
  createDefaultSettings,
  defaultPlatformAdapter,
  isProviderReady,
  type DesktopPreferences,
  type PlatformAdapter,
  type ProviderSettings,
  type RecentWorkspace,
} from "../platform/adapter";

interface DesktopSpotlightAppProps {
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

const DIMENSION_LABELS = MODE_DIMENSION_LABELS;

const SHADOW_GUTTER_TOTAL = 38; // 14px top + 24px bottom (full shadow decay without clipping)
const MIN_CARD_HEIGHT = 196;
const MAX_CARD_HEIGHT = 580;
const SETTINGS_OPEN_CARD_HEIGHT = 548;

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

/**
 * Direction A: Frameless single-column Spotlight / Raycast floating workbench (640px)
 * rendered exclusively inside the Tauri desktop `main` window.
 */
export default function DesktopSpotlightApp({
  platform = defaultPlatformAdapter,
}: DesktopSpotlightAppProps) {
  const [settings, setSettings] = useState<ProviderSettings>(() => platform.loadSettings());
  const [desktopPrefs, setDesktopPrefs] = useState<DesktopPreferences>(() =>
    platform.loadDesktopPrefs(),
  );
  const [recentWorkspaces, setRecentWorkspaces] = useState<RecentWorkspace[]>(() =>
    platform.loadRecentWorkspaces(),
  );
  const [boundWorkspacePath, setBoundWorkspacePath] = useState<string | null>(null);
  const [alwaysOnTop, setAlwaysOnTop] = useState<boolean>(true);
  const [promptMode, setPromptMode] = useState<PromptMode>(() => platform.loadPromptMode());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [appliedCardMaxHeight, setAppliedCardMaxHeight] = useState<number>(MAX_CARD_HEIGHT);

  const [contextOpen, setContextOpen] = useState(false);
  const [contextTab, setContextTab] = useState<"folder" | "manual">("folder");
  const [manualContextText, setManualContextText] = useState("");
  const [scanningContext, setScanningContext] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [showSnapshot, setShowSnapshot] = useState(false);

  const [rawPrompt, setRawPrompt] = useState("");
  const [contextState, setContextState] =
    useState<AttachedContextState>(EMPTY_CONTEXT_STATE);

  const [phase, setPhase] = useState<FlowPhase>("idle");
  const [activeDemo, setActiveDemo] = useState<DemoScenario | null>(null);
  const [analysis, setAnalysis] = useState<AnalyzeResult | null>(null);
  const [selections, setSelections] = useState<Record<string, QuestionSelectionState>>({});
  const [activeQuestionIdx, setActiveQuestionIdx] = useState(0);
  const [refineResult, setRefineResult] = useState<RefineResult | null>(null);
  const [outputView, setOutputView] = useState<OutputViewMode>("structured");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [writeBackFeedback, setWriteBackFeedback] = useState<string | null>(null);

  const cardRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const copyTimerRef = useRef<number | null>(null);
  const writeBackTimerRef = useRef<number | null>(null);
  const lastHeightRef = useRef<number>(0);

  const phaseRef = useRef(phase);
  phaseRef.current = phase;
  const activeDemoRef = useRef(activeDemo);
  activeDemoRef.current = activeDemo;
  const analysisRef = useRef(analysis);
  analysisRef.current = analysis;
  const selectionsRef = useRef(selections);
  selectionsRef.current = selections;
  const activeQuestionIdxRef = useRef(activeQuestionIdx);
  activeQuestionIdxRef.current = activeQuestionIdx;
  const refineResultRef = useRef(refineResult);
  refineResultRef.current = refineResult;
  const desktopPrefsRef = useRef(desktopPrefs);
  desktopPrefsRef.current = desktopPrefs;
  const promptModeRef = useRef(promptMode);
  promptModeRef.current = promptMode;

  const liveReady = useMemo(() => isProviderReady(settings), [settings]);
  const rawTokenEst = useMemo(() => estimateTokens(rawPrompt), [rawPrompt]);
  const isBusy = phase === "analyzing" || phase === "refining";
  const activeModeScenarios = useMemo(
    () => getDemoScenariosForMode(promptMode),
    [promptMode],
  );
  const showContextSection = isContextVisibleForMode(promptMode);
  const showXmlToggle = shouldShowXmlToggleForMode(promptMode);

  const focusComposer = useCallback((moveCaretToEnd = false) => {
    window.requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      if (moveCaretToEnd) {
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }
    });
  }, []);

  const resetTaskState = useCallback(
    (clearInput: boolean) => {
      if (clearInput) {
        setRawPrompt("");
        setContextState((prev) => reconcileContextOnPromptEdit(prev, "", null));
      }
      setActiveDemo(null);
      setAnalysis(null);
      setSelections({});
      setActiveQuestionIdx(0);
      setRefineResult(null);
      setErrorMessage(null);
      setCopied(false);
      setWriteBackFeedback(null);
      setPhase("idle");
      focusComposer(!clearInput);
    },
    [focusComposer],
  );

  // Ensure transparent frameless surface marker and saved theme are applied cleanly
  useEffect(() => {
    platform.loadTheme();
    document.documentElement.dataset.surface = "transparent";
    document.documentElement.dataset.view = "spotlight";
    return () => {
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      if (writeBackTimerRef.current !== null) window.clearTimeout(writeBackTimerRef.current);
    };
  }, [platform]);

  // Sync LLM busy indicator to the floating orb
  useEffect(() => {
    void platform.setBusyState?.(isBusy).catch(() => {});
  }, [isBusy, platform]);

  // Desktop lifecycle: sync pin state, auto-hydrate .env, subscribe to orb/hotkey events
  useEffect(() => {
    let disposed = false;
    let unsubEvents: (() => void) | undefined;

    void platform.getAlwaysOnTop?.().then((pinned) => {
      if (!disposed) setAlwaysOnTop(pinned);
    });

    if (!platform.hasSavedSettings() && platform.loadEnvProviderDefaults) {
      void platform
        .loadEnvProviderDefaults()
        .then((envDefaults) => {
          if (disposed || !envDefaults || !isProviderReady(envDefaults)) return;
          setSettings(envDefaults);
          platform.saveSettings(envDefaults);
        })
        .catch(() => {});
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
          setActiveDemo(null);
          setAnalysis(null);
          setSelections({});
          setActiveQuestionIdx(0);
          setRefineResult(null);
          setErrorMessage(null);
          setCopied(false);
          setWriteBackFeedback(null);
          setContextOpen(false);
          setPhase("idle");
          window.requestAnimationFrame(() => {
            const el = textareaRef.current;
            if (el) {
              el.focus();
              el.setSelectionRange(grabbedText.length, grabbedText.length);
            }
          });
        },
        onAlwaysOnTopChanged: (pinned) => {
          setAlwaysOnTop(pinned);
        },
        onWindowShown: (source) => {
          // Clicking the orb to start a fresh task clears any stale finished XML from previous rounds.
          if (source === "orb" && phaseRef.current === "done") {
            setRawPrompt("");
            setActiveDemo(null);
            setContextState((prev) => reconcileContextOnPromptEdit(prev, "", null));
            setAnalysis(null);
            setSelections({});
            setActiveQuestionIdx(0);
            setRefineResult(null);
            setErrorMessage(null);
            setCopied(false);
            setWriteBackFeedback(null);
            setPhase("idle");
          }
          if (phaseRef.current === "idle" || (source === "orb" && phaseRef.current === "done")) {
            window.requestAnimationFrame(() => {
              textareaRef.current?.focus();
            });
          }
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

  // Measure natural content height directly from child elements (independent of current viewport clamp)
  const syncWindowHeight = useCallback(() => {
    if (!platform.setMainPanelHeight) return;
    let targetCardHeight: number;
    if (settingsOpen) {
      targetCardHeight = SETTINGS_OPEN_CARD_HEIGHT;
    } else if (cardRef.current) {
      let naturalHeight = 2; // top + bottom 1px border
      for (const child of Array.from(cardRef.current.children)) {
        if (!(child instanceof HTMLElement)) continue;
        if (child.tagName === "DIALOG") continue;
        const style = window.getComputedStyle(child);
        const mt = Number.parseFloat(style.marginTop) || 0;
        const mb = Number.parseFloat(style.marginBottom) || 0;
        const isScrollBody = child.dataset.spotlightScroll === "true";
        const childH = isScrollBody
          ? Math.max(child.scrollHeight, child.offsetHeight)
          : child.getBoundingClientRect().height;
        naturalHeight += childH + mt + mb;
      }
      targetCardHeight = Math.min(
        MAX_CARD_HEIGHT,
        Math.max(MIN_CARD_HEIGHT, Math.ceil(naturalHeight)),
      );
    } else {
      targetCardHeight = 212;
    }

    const desiredWindowHeight = targetCardHeight + SHADOW_GUTTER_TOTAL;
    if (Math.abs(desiredWindowHeight - lastHeightRef.current) < 2) {
      return;
    }
    lastHeightRef.current = desiredWindowHeight;
    void platform
      .setMainPanelHeight(desiredWindowHeight)
      .then((actualWindowHeight) => {
        if (typeof actualWindowHeight === "number" && actualWindowHeight > SHADOW_GUTTER_TOTAL) {
          setAppliedCardMaxHeight(Math.floor(actualWindowHeight - SHADOW_GUTTER_TOTAL));
        }
      })
      .catch(() => {});
  }, [platform, settingsOpen]);

  useEffect(() => {
    const rafInitial = window.requestAnimationFrame(() => syncWindowHeight());
    const el = cardRef.current;
    if (!el || typeof ResizeObserver === "undefined") {
      return () => window.cancelAnimationFrame(rafInitial);
    }

    let rafId: number | null = null;
    const observer = new ResizeObserver(() => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      rafId = window.requestAnimationFrame(() => {
        syncWindowHeight();
      });
    });
    observer.observe(el);
    for (const child of Array.from(el.children)) {
      if (child instanceof HTMLElement && child.tagName !== "DIALOG") {
        observer.observe(child);
      }
    }

    return () => {
      window.cancelAnimationFrame(rafInitial);
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      observer.disconnect();
    };
  }, [
    syncWindowHeight,
    phase,
    contextOpen,
    showSnapshot,
    settingsOpen,
    errorMessage,
    outputView,
    analysis,
    refineResult,
    promptMode,
  ]);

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

    if (plan.closeContext) {
      setContextOpen(false);
    }
    if (plan.clearPrompt) {
      setRawPrompt("");
      setContextState((prev) => reconcileContextOnPromptEdit(prev, "", null));
    }
    if (plan.resetFlow) {
      setActiveDemo(null);
      setAnalysis(null);
      setSelections({});
      setActiveQuestionIdx(0);
      setRefineResult(null);
      setErrorMessage(null);
      setCopied(false);
      setWriteBackFeedback(null);
      setPhase("idle");
      focusComposer(!plan.clearPrompt);
    }
  }

  function createLiveProvider(): OpenAICompatibleProvider {
    return new OpenAICompatibleProvider({
      apiKey: settings.apiKey,
      baseUrl: settings.baseUrl,
      model: settings.model,
    });
  }

  function handleSaveSettings(next: ProviderSettings) {
    setSettings(next);
    platform.saveSettings(next);
    setErrorMessage(null);
  }

  function handleClearSettings() {
    platform.clearSettings();
    setSettings(createDefaultSettings());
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
      // Ignore toggle error.
    }
  }

  async function scanNativeDirectory(dirPath: string) {
    if (!platform.scanWorkspacePath) return;
    setScanningContext(true);
    setScanError(null);
    try {
      const ctx = await platform.scanWorkspacePath(dirPath);
      setContextState(attachUserContext(ctx, "folder", ctx.rootName));
      const resolvedPath = ctx.rootPath || dirPath;
      setBoundWorkspacePath(resolvedPath);
      setRecentWorkspaces(platform.rememberWorkspace(resolvedPath, ctx.rootName));
      setShowSnapshot(false);
    } catch (err) {
      setScanError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanningContext(false);
    }
  }

  async function handlePickFolder() {
    if (!platform.pickWorkspaceDirectory) return;
    setScanError(null);
    try {
      const selected = await platform.pickWorkspaceDirectory();
      if (selected) {
        await scanNativeDirectory(selected);
      }
    } catch (err) {
      setScanError(err instanceof Error ? err.message : String(err));
    }
  }

  function handleManualContextChange(nextText: string) {
    setManualContextText(nextText);
    setScanError(null);
    if (!nextText.trim()) {
      setContextState(EMPTY_CONTEXT_STATE);
      setBoundWorkspacePath(null);
      setShowSnapshot(false);
      return;
    }
    const ctx = buildContextFromManualText(nextText);
    setContextState(attachUserContext(ctx, "manual", ctx.rootName));
    setBoundWorkspacePath(null);
  }

  function handleRawPromptChange(nextValue: string) {
    setRawPrompt(nextValue);
    setContextState((prev) =>
      reconcileContextOnPromptEdit(prev, nextValue, activeDemo?.rawPrompt ?? null),
    );
    if (activeDemo && nextValue.trim() !== activeDemo.rawPrompt) {
      setActiveDemo(null);
    }
    if (!nextValue.trim() && (phase === "done" || phase === "clarifying")) {
      setAnalysis(null);
      setSelections({});
      setActiveQuestionIdx(0);
      setRefineResult(null);
      setPhase("idle");
    }
  }

  async function runStage2Live(
    input: string,
    ctx: ProjectContext | null,
    answers?: ClarificationAnswers,
    modeOverride?: PromptMode,
  ) {
    const effectiveMode = modeOverride ?? promptModeRef.current;
    const effectiveCtx = effectiveMode === "general" ? null : ctx;
    setPhase("refining");
    setErrorMessage(null);
    setContextOpen(false);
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
      setPhase(analysisRef.current?.needsClarification ? "clarifying" : "idle");
    }
  }

  async function handleAnalyze(
    overridePrompt?: string,
    overrideContextState?: AttachedContextState,
  ) {
    const input = (overridePrompt ?? rawPrompt).trim();
    const effectiveState = overrideContextState ?? contextState;
    const effectiveMode = promptModeRef.current;

    if (!input) {
      setErrorMessage("请先输入需求内容。");
      return;
    }

    setErrorMessage(null);
    setRefineResult(null);
    setCopied(false);
    setWriteBackFeedback(null);
    setContextOpen(false);

    if (!liveReady) {
      const matchedDemo = findMatchingDemoScenario(input, effectiveMode);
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
      await new Promise((r) => window.setTimeout(r, 180));

      const demoAnalysis = matchedDemo.analysis;
      setAnalysis(demoAnalysis);
      setSelections(initQuestionSelections(demoAnalysis));
      setActiveQuestionIdx(0);

      if (!demoAnalysis.needsClarification) {
        setPhase("refining");
        await new Promise((r) => window.setTimeout(r, 150));
        const demoRefined = buildDemoRefineResult(
          matchedDemo,
          effectiveMode === "general" ? null : resolveContextForEngine(effectiveState),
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
      effectiveMode === "general" ? null : resolveContextForEngine(effectiveState);

    try {
      const stage1 = await analyzePrompt(
        input,
        ctx,
        createLiveProvider(),
        effectiveMode,
      );
      setAnalysis(stage1);
      setSelections(initQuestionSelections(stage1));
      setActiveQuestionIdx(0);

      if (!stage1.needsClarification) {
        await runStage2Live(input, ctx, undefined, effectiveMode);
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
    const effectiveMode = promptModeRef.current;
    setActiveDemo(null);
    setAnalysis(null);
    setRefineResult(null);
    const ctx =
      effectiveMode === "general" ? null : resolveContextForEngine(contextState);
    await runStage2Live(input, ctx, undefined, effectiveMode);
  }

  async function handleGenerateFromClarifications(useDefaultsOnly: boolean) {
    const currentAnalysis = analysisRef.current;
    if (!currentAnalysis) return;
    const answers = buildClarificationsMap(
      currentAnalysis,
      selectionsRef.current,
      useDefaultsOnly,
    );
    const effectiveMode = promptModeRef.current;
    const ctx =
      effectiveMode === "general" ? null : resolveContextForEngine(contextState);

    if (activeDemoRef.current && !liveReady) {
      setPhase("refining");
      await new Promise((r) => window.setTimeout(r, 150));
      const demoRefined = buildDemoRefineResult(activeDemoRef.current, ctx, answers);
      setRefineResult(demoRefined);
      setPhase("done");
      return;
    }

    await runStage2Live(rawPrompt.trim(), ctx, answers, effectiveMode);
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
    const res = refineResultRef.current;
    if (!res) return;
    const ok = await platform.copyToClipboard(res.refinedPrompt);
    if (ok) {
      setCopied(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopied(false), 1800);
    } else {
      setErrorMessage("剪贴板写入失败，请切换至 XML 视图手动复制。");
    }
  }

  async function handleWriteBack() {
    const res = refineResultRef.current;
    if (!res || !platform.writeBackToPreviousWindow) return;
    try {
      const outcome = await platform.writeBackToPreviousWindow(
        res.refinedPrompt,
        desktopPrefsRef.current.autoPasteOnWriteBack,
      );
      setWriteBackFeedback(outcome.pasted ? "已贴回原窗口" : "已复制至剪贴板");
      if (writeBackTimerRef.current !== null) window.clearTimeout(writeBackTimerRef.current);
      writeBackTimerRef.current = window.setTimeout(
        () => setWriteBackFeedback(null),
        2000,
      );
    } catch {
      await handleCopyPrompt();
    }
  }

  // Global keyboard shortcuts inside the Spotlight panel:
  // - Esc: close context popover -> close settings -> hide main window (orb stays docked)
  // - Stage 1 clarifying: 1/2/3/4 picks option, ↑/↓ switches question, ←/→ cycles option, Ctrl/Cmd+Enter generates
  // - Stage 2 done: Ctrl/Cmd+Shift+Enter writes back to previous window
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (settingsOpen) return; // <dialog> handles Esc
        e.preventDefault();
        if (contextOpen) {
          setContextOpen(false);
          focusComposer();
          return;
        }
        void platform.hideWindow?.();
        return;
      }

      if (settingsOpen) return;

      const curPhase = phaseRef.current;
      const target = e.target as HTMLElement | null;
      const isEditingText =
        target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement;

      if (curPhase === "clarifying" && analysisRef.current?.needsClarification) {
        const questions = analysisRef.current.questions;
        if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
          e.preventDefault();
          void handleGenerateFromClarifications(false);
          return;
        }

        if (!isEditingText && questions.length > 0) {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setActiveQuestionIdx((prev) => (prev + 1) % questions.length);
            return;
          }
          if (e.key === "ArrowUp") {
            e.preventDefault();
            setActiveQuestionIdx(
              (prev) => (prev - 1 + questions.length) % questions.length,
            );
            return;
          }
          if (/^[1-4]$/.test(e.key)) {
            const q = questions[activeQuestionIdxRef.current];
            const optIdx = Number.parseInt(e.key, 10) - 1;
            const opt = q?.options[optIdx];
            if (q && opt) {
              e.preventDefault();
              setSelections((prev) => ({
                ...prev,
                [q.id]: { selectedOptionId: opt.id, customText: "" },
              }));
            }
            return;
          }
          if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
            const q = questions[activeQuestionIdxRef.current];
            if (q && q.options.length > 0) {
              e.preventDefault();
              const curId =
                selectionsRef.current[q.id]?.selectedOptionId ?? q.defaultOption;
              const curIdx = Math.max(
                0,
                q.options.findIndex((o) => o.id === curId),
              );
              const delta = e.key === "ArrowRight" ? 1 : -1;
              const nextOpt =
                q.options[(curIdx + delta + q.options.length) % q.options.length];
              if (nextOpt) {
                setSelections((prev) => ({
                  ...prev,
                  [q.id]: { selectedOptionId: nextOpt.id, customText: "" },
                }));
              }
            }
            return;
          }
        }
      }

      if (
        curPhase === "done" &&
        refineResultRef.current &&
        (e.ctrlKey || e.metaKey) &&
        e.shiftKey &&
        e.key === "Enter"
      ) {
        e.preventDefault();
        void handleWriteBack();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [platform, settingsOpen, contextOpen, focusComposer]);

  const { context: projectContext, enabled: ctxEnabled, label: ctxLabel } = contextState;
  const ctxIsDisabled = Boolean(projectContext && !ctxEnabled);
  const canReturnToClarify = Boolean(
    analysis?.needsClarification && analysis.questions.length > 0,
  );

  return (
    <div className="flex h-screen w-screen items-start justify-center bg-transparent px-[20px] pt-[14px] pb-[24px] overflow-hidden">
      <div
        ref={cardRef}
        className="tp-spotlight-shell flex w-[640px] flex-col overflow-hidden rounded-2xl"
        style={{
          height: settingsOpen ? `${Math.min(SETTINGS_OPEN_CARD_HEIGHT, appliedCardMaxHeight)}px` : undefined,
          maxHeight: `${appliedCardMaxHeight}px`,
        }}
      >
        {/* 38px integrated frameless top bar (entire empty area supports native drag) */}
        <header
          data-tauri-drag-region
          className="tp-drag-handle flex h-[38px] shrink-0 items-center justify-between gap-2 border-b px-3"
          style={{ borderColor: "var(--border)" }}
        >
          {/* Left: Brand mark + Mode slider + inline compact Project Context pill (coding mode only) */}
          <div className="flex min-w-0 items-center gap-2">
            <div
              data-tauri-drag-region
              className="flex shrink-0 items-center gap-1.5"
            >
              <BrandMark className="pointer-events-none h-4 w-4 shrink-0" />
              <span
                data-tauri-drag-region
                className="text-[12px] font-semibold tracking-[-0.015em]"
                style={{ color: "var(--text-primary)" }}
              >
                TersePrompt
              </span>
            </div>

            <ModeSegmentedControl
              compact
              value={promptMode}
              onChange={handleChangePromptMode}
              disabled={isBusy}
            />

            {showContextSection && (
              <button
                type="button"
                onClick={() => setContextOpen((prev) => !prev)}
                className="inline-flex h-[24px] max-w-[168px] items-center gap-1.5 rounded-full border px-2 text-[11px] transition-colors cursor-pointer"
                style={{
                  background: contextOpen
                    ? "var(--bg-active)"
                    : projectContext && ctxEnabled
                      ? "var(--bg-subtle)"
                      : "transparent",
                  borderColor: contextOpen ? "var(--border-hover)" : "var(--border)",
                  color:
                    projectContext && ctxEnabled
                      ? "var(--text-primary)"
                      : "var(--text-muted)",
                  opacity: ctxIsDisabled ? 0.6 : 1,
                }}
                title="点击展开项目上下文（绑定/切换本地工作区）"
              >
                {projectContext ? (
                  <>
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{
                        background: ctxEnabled ? "var(--dot-ok)" : "var(--text-muted)",
                      }}
                    />
                    <span
                      className="truncate font-mono text-[10.5px] tabular-nums"
                      style={{
                        textDecoration: ctxIsDisabled ? "line-through" : undefined,
                      }}
                    >
                      {ctxLabel ?? projectContext.rootName} · {projectContext.files.length}
                    </span>
                  </>
                ) : (
                  <>
                    <FolderOpen className="h-3 w-3 shrink-0" />
                    <span className="truncate">上下文</span>
                  </>
                )}
                <ChevronDown
                  className={`h-3 w-3 shrink-0 transition-transform ${
                    contextOpen ? "rotate-180" : ""
                  }`}
                  style={{ color: "var(--text-muted)" }}
                />
              </button>
            )}
          </div>

          {/* Center drag handle fill */}
          <div data-tauri-drag-region className="h-full min-w-[20px] flex-1" />

          {/* Right: model dot + pin + settings + close */}
          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="tp-btn-subtle inline-flex h-[26px] items-center gap-1.5 rounded-md px-2 text-[11px] cursor-pointer"
              title="模型与接口设置"
            >
              <span
                className="h-1.5 w-1.5 shrink-0 rounded-full"
                style={{
                  background: liveReady ? "var(--dot-ok)" : "var(--dot-warn)",
                }}
              />
              <span
                className="max-w-[128px] truncate font-mono text-[11px]"
                style={{ color: "var(--text-secondary)" }}
              >
                {liveReady ? settings.model : "Demo"}
              </span>
            </button>

            <button
              type="button"
              onClick={() => void handleToggleAlwaysOnTop()}
              className="tp-btn-subtle inline-flex h-[26px] w-[26px] items-center justify-center rounded-md cursor-pointer"
              style={{
                background: alwaysOnTop ? "var(--bg-active)" : undefined,
                color: alwaysOnTop ? "var(--text-primary)" : "var(--text-muted)",
              }}
              aria-pressed={alwaysOnTop}
              aria-label={alwaysOnTop ? "取消置顶" : "钉住置顶"}
              title={alwaysOnTop ? "已置顶（切其他应用时自动让出前台）" : "未置顶"}
            >
              {alwaysOnTop ? (
                <Pin className="h-3 w-3" strokeWidth={1.8} />
              ) : (
                <PinOff className="h-3 w-3" strokeWidth={1.8} />
              )}
            </button>

            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="tp-btn-subtle inline-flex h-[26px] w-[26px] items-center justify-center rounded-md cursor-pointer"
              aria-label="打开设置"
              title="设置"
            >
              <Settings2 className="h-3.5 w-3.5" strokeWidth={1.8} />
            </button>

            <button
              type="button"
              onClick={() => void platform.hideWindow?.()}
              className="tp-btn-subtle inline-flex h-[26px] w-[26px] items-center justify-center rounded-md cursor-pointer"
              aria-label="隐藏面板（Esc）"
              title="隐藏面板（Esc）"
            >
              <X className="h-3.5 w-3.5" strokeWidth={1.8} />
            </button>
          </div>
        </header>

        {/* Compact inline collapsible Project Context strip (coding mode only) */}
        {showContextSection && contextOpen && (
          <div
            className="shrink-0 space-y-2.5 border-b px-3.5 py-2.5"
            style={{
              background: "var(--bg-subtle)",
              borderColor: "var(--border)",
            }}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setContextTab("folder")}
                  className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer"
                  style={{
                    background:
                      contextTab === "folder" ? "var(--bg-active)" : "transparent",
                    color:
                      contextTab === "folder"
                        ? "var(--text-primary)"
                        : "var(--text-muted)",
                  }}
                >
                  <FolderOpen className="h-3 w-3" />
                  本地工作区
                </button>
                <button
                  type="button"
                  onClick={() => setContextTab("manual")}
                  className="inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium cursor-pointer"
                  style={{
                    background:
                      contextTab === "manual" ? "var(--bg-active)" : "transparent",
                    color:
                      contextTab === "manual"
                        ? "var(--text-primary)"
                        : "var(--text-muted)",
                  }}
                >
                  <FileCode2 className="h-3 w-3" />
                  粘贴目录树
                </button>
              </div>

              {projectContext && (
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setShowSnapshot((p) => !p)}
                    className="tp-btn-subtle rounded px-1.5 py-0.5 text-[10.5px] cursor-pointer"
                  >
                    {showSnapshot ? "收起快照" : "快照"}
                  </button>

                  {boundWorkspacePath && (
                    <button
                      type="button"
                      disabled={scanningContext}
                      onClick={() => void scanNativeDirectory(boundWorkspacePath)}
                      className="tp-btn-subtle inline-flex h-5 w-5 items-center justify-center rounded cursor-pointer disabled:opacity-50"
                      title="刷新工作区快照"
                    >
                      <RefreshCw
                        className={`h-3 w-3 ${scanningContext ? "animate-spin" : ""}`}
                      />
                    </button>
                  )}

                  <button
                    type="button"
                    role="switch"
                    aria-checked={ctxEnabled}
                    aria-label={ctxEnabled ? "停用上下文" : "启用上下文"}
                    onClick={() => setContextState((prev) => toggleContextEnabled(prev))}
                    className="relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border transition-colors cursor-pointer"
                    style={{
                      background: ctxEnabled ? "var(--cta-bg)" : "var(--bg-canvas)",
                      borderColor: ctxEnabled
                        ? "var(--cta-bg)"
                        : "var(--border-hover)",
                    }}
                  >
                    <span
                      className="inline-block h-2.5 w-2.5 rounded-full transition-transform"
                      style={{
                        background: ctxEnabled ? "var(--cta-fg)" : "var(--text-muted)",
                        transform: ctxEnabled ? "translateX(13px)" : "translateX(2px)",
                      }}
                    />
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setContextState(EMPTY_CONTEXT_STATE);
                      setBoundWorkspacePath(null);
                      setManualContextText("");
                      setShowSnapshot(false);
                    }}
                    className="tp-btn-subtle inline-flex h-5 w-5 items-center justify-center rounded cursor-pointer"
                    title="清空上下文"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              )}
            </div>

            {contextTab === "folder" ? (
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span
                    className="text-[11px] leading-relaxed"
                    style={{ color: "var(--text-secondary)" }}
                  >
                    原生扫描自动遵循 <code className="font-mono">.gitignore</code> 并拦截{" "}
                    <code className="font-mono">.env*</code> 敏感文件
                  </span>
                  <button
                    type="button"
                    disabled={scanningContext}
                    onClick={() => void handlePickFolder()}
                    className="tp-btn-ghost inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-[11px] font-medium cursor-pointer disabled:opacity-50"
                  >
                    <FolderOpen className="h-3 w-3" />
                    {scanningContext ? "扫描中..." : "选择目录"}
                  </button>
                </div>

                {recentWorkspaces.length > 0 && (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span
                      className="text-[10.5px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      最近：
                    </span>
                    {recentWorkspaces.map((item) => {
                      const active =
                        boundWorkspacePath?.toLowerCase() === item.path.toLowerCase();
                      return (
                        <div
                          key={item.path}
                          className="inline-flex items-center rounded border text-[10.5px]"
                          style={{
                            background: active
                              ? "var(--bg-active)"
                              : "var(--bg-canvas)",
                            borderColor: active
                              ? "var(--border-strong)"
                              : "var(--border)",
                          }}
                        >
                          <button
                            type="button"
                            disabled={scanningContext}
                            onClick={() => void scanNativeDirectory(item.path)}
                            className="px-2 py-0.5 font-mono cursor-pointer disabled:opacity-50"
                            style={{
                              color: active
                                ? "var(--text-primary)"
                                : "var(--text-secondary)",
                            }}
                            title={item.path}
                          >
                            {item.name}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setRecentWorkspaces(
                                platform.removeRecentWorkspace(item.path),
                              );
                              if (active) setBoundWorkspacePath(null);
                            }}
                            className="pr-1.5 pl-0.5 py-0.5 cursor-pointer"
                            style={{ color: "var(--text-muted)" }}
                            aria-label={`移除 ${item.name}`}
                          >
                            <X className="h-2.5 w-2.5" />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              <textarea
                value={manualContextText}
                onChange={(e) => handleManualContextChange(e.target.value)}
                rows={3}
                placeholder="直接粘贴目录树或 `tprompt --dry-run` 输出..."
                spellCheck={false}
                className="tp-scroll w-full resize-none rounded-md border p-2 font-mono text-[11px]"
                style={{
                  background: "var(--bg-canvas)",
                  borderColor: "var(--border)",
                  color: "var(--text-primary)",
                }}
              />
            )}

            {scanError && (
              <p className="m-0 text-[11px]" style={{ color: "var(--danger-fg)" }}>
                扫描失败：{scanError}
              </p>
            )}

            {showSnapshot && projectContext && (
              <pre
                className="tp-scroll m-0 max-h-28 overflow-auto rounded-md border p-2 font-mono text-[10.5px] leading-relaxed"
                style={{
                  background: "var(--bg-canvas)",
                  borderColor: "var(--border)",
                  color: "var(--text-secondary)",
                }}
              >
                {formatProjectContextForPrompt(projectContext)}
              </pre>
            )}
          </div>
        )}

        {/* Inline compact error banner */}
        {errorMessage && (
          <div
            role="alert"
            className="mx-3.5 mt-2.5 flex min-w-0 shrink-0 items-start justify-between gap-2 rounded-md border px-3 py-2 text-[11.5px]"
            style={{
              background: "var(--danger-bg)",
              borderColor: "var(--danger-border)",
              color: "var(--danger-fg)",
            }}
          >
            <div className="flex min-w-0 flex-1 items-start gap-1.5">
              <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 flex-1 leading-relaxed [overflow-wrap:anywhere]">
                {errorMessage}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="tp-btn-ghost shrink-0 rounded px-2 py-0.5 text-[10.5px] cursor-pointer"
            >
              设置
            </button>
          </div>
        )}

        {/* ================= STATE 1: INPUT (+ BUSY) ================= */}
        {(phase === "idle" || phase === "analyzing" || phase === "refining") && (
          <>
            <div className="flex flex-col px-4 pt-3 pb-2">
              <textarea
                ref={textareaRef}
                value={rawPrompt}
                disabled={isBusy}
                onChange={(e) => handleRawPromptChange(e.target.value)}
                onKeyDown={(e) => {
                  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
                    e.preventDefault();
                    void handleAnalyze();
                  }
                }}
                rows={4}
                placeholder={
                  promptMode === "general"
                    ? "描述你想让 AI 帮你做什么，如：安全清理 C 盘空间、整理工作周报、规划 3 天旅行行程..."
                    : "输入原始编程需求，或从其他窗口选中按 Alt+Shift+O / 0 无痕抓词..."
                }
                className="tp-bare-input tp-scroll max-h-[180px] min-h-[104px] w-full resize-none border-0 bg-transparent text-[13.5px] leading-[1.65] disabled:opacity-65"
                style={{ color: "var(--text-primary)" }}
              />

              {/* Demo mode quick samples ONLY shown when no real API key is configured */}
              {!liveReady && !isBusy && (
                <div className="mt-1 flex items-center gap-1.5">
                  <span
                    className="text-[10.5px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    Demo 样例：
                  </span>
                  {activeModeScenarios.map((scenario) => (
                    <button
                      key={scenario.id}
                      type="button"
                      onClick={() => handleSelectDemo(scenario)}
                      className="tp-btn-subtle rounded border px-1.5 py-0.5 text-[10.5px] cursor-pointer"
                      style={{ borderColor: "var(--border)" }}
                      title={scenario.rawPrompt}
                    >
                      {DEMO_SHORT_LABELS[scenario.id] ?? scenario.tag}
                    </button>
                  ))}
                </div>
              )}

              {/* Compact inline loading indicator */}
              {isBusy && (
                <div
                  className="mt-2 space-y-2 border-t pt-2.5"
                  style={{ borderColor: "var(--border)" }}
                  aria-live="polite"
                >
                  <div className="flex items-center justify-between text-[11.5px]">
                    <span
                      className="inline-flex items-center gap-1.5"
                      style={{ color: "var(--text-secondary)" }}
                    >
                      <Loader2 className="h-3 w-3 animate-spin" />
                      {phase === "analyzing"
                        ? "正在分析意图与关键边界..."
                        : promptMode === "general"
                          ? "正在整理自然语言指令..."
                          : "正在编译极简 XML 工程指令..."}
                    </span>
                    <span
                      className="font-mono text-[10.5px]"
                      style={{ color: "var(--text-muted)" }}
                    >
                      {liveReady ? settings.model : "demo"}
                    </span>
                  </div>
                  <div className="tp-skeleton h-2 w-3/4 rounded" />
                  <div className="tp-skeleton h-2 w-1/2 rounded" />
                </div>
              )}
            </div>

            <footer
              className="flex h-[44px] shrink-0 items-center justify-between gap-2 border-t px-3.5"
              style={{ borderColor: "var(--border)" }}
            >
              <div
                className="flex items-center gap-2 font-mono text-[10.5px] tabular-nums"
                style={{ color: "var(--text-muted)" }}
              >
                <span>~{rawTokenEst}t</span>
                <span>·</span>
                <span>Ctrl+↵ 分析</span>
                <span>·</span>
                <span>Esc 隐藏</span>
              </div>

              <div className="flex items-center gap-1.5">
                {liveReady && (
                  <button
                    type="button"
                    disabled={isBusy || !rawPrompt.trim()}
                    onClick={() => void handleDirectRefine()}
                    className="tp-btn-ghost inline-flex h-[30px] items-center rounded-md px-2.5 text-[11.5px] font-medium cursor-pointer disabled:opacity-40"
                  >
                    直接精炼
                  </button>
                )}

                <button
                  type="button"
                  disabled={isBusy || !rawPrompt.trim()}
                  onClick={() => void handleAnalyze()}
                  className="tp-btn-primary inline-flex h-[30px] items-center gap-1.5 rounded-md px-3 text-[11.5px] font-medium cursor-pointer disabled:opacity-40"
                >
                  <span>{phase === "analyzing" ? "分析中..." : "分析需求 ↵"}</span>
                </button>
              </div>
            </footer>
          </>
        )}

        {/* ================= STATE 2: STAGE 1 CLARIFICATION ================= */}
        {phase === "clarifying" && analysis?.needsClarification && (
          <>
            {/* Compact raw prompt recap bar */}
            <div
              className="flex shrink-0 items-center justify-between gap-2 border-b px-4 py-2 text-[11.5px]"
              style={{
                background: "var(--bg-subtle)",
                borderColor: "var(--border)",
              }}
            >
              <button
                type="button"
                onClick={() => {
                  setPhase("idle");
                  focusComposer(true);
                }}
                className="min-w-0 flex-1 truncate text-left cursor-pointer hover:underline"
                style={{ color: "var(--text-secondary)" }}
                title="点击返回编辑原始需求"
              >
                {rawPrompt}
              </button>
              <span
                className="shrink-0 font-mono text-[10.5px] tabular-nums"
                style={{ color: "var(--text-muted)" }}
              >
                模糊度 {analysis.ambiguityScore.toFixed(2)}
              </span>
            </div>

            <div
              data-spotlight-scroll="true"
              className="tp-scroll min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3"
            >
              {analysis.questions.map((q, qIdx) => {
                const isActive = qIdx === activeQuestionIdx;
                const sel = selections[q.id] ?? {
                  selectedOptionId: q.defaultOption,
                  customText: "",
                };
                const usingCustom = sel.customText.trim().length > 0;

                return (
                  <div
                    key={q.id}
                    onClick={() => setActiveQuestionIdx(qIdx)}
                    className="space-y-2 rounded-lg border p-2.5 transition-colors"
                    style={{
                      background: isActive ? "var(--bg-subtle)" : "transparent",
                      borderColor: isActive ? "var(--border-hover)" : "var(--border)",
                    }}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <p className="m-0 text-[12.5px] font-medium leading-snug">
                        <span
                          className="mr-1.5 font-mono text-[10.5px] tabular-nums"
                          style={{ color: "var(--text-muted)" }}
                        >
                          0{qIdx + 1}
                        </span>
                        {q.question}
                      </p>
                      <span
                        className="shrink-0 rounded border px-1.5 py-0.2 font-mono text-[9.5px]"
                        style={{
                          borderColor: "var(--border)",
                          color: "var(--text-muted)",
                        }}
                      >
                        {DIMENSION_LABELS[q.dimension] ?? q.dimension}
                      </span>
                    </div>

                    <div className="space-y-1" role="radiogroup" aria-label={q.question}>
                      {q.options.map((opt, optIdx) => {
                        const selected = !usingCustom && sel.selectedOptionId === opt.id;
                        const recommended = opt.id === q.defaultOption || opt.recommended;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            role="radio"
                            aria-checked={selected}
                            onClick={() => {
                              setActiveQuestionIdx(qIdx);
                              setSelections((prev) => ({
                                ...prev,
                                [q.id]: { selectedOptionId: opt.id, customText: "" },
                              }));
                            }}
                            className="flex w-full items-center gap-2 rounded-md border px-2.5 py-1.5 text-left text-[11.5px] transition-colors cursor-pointer"
                            style={{
                              background: selected ? "var(--bg-active)" : "transparent",
                              borderColor: selected
                                ? "var(--border-strong)"
                                : "var(--border)",
                              color: selected
                                ? "var(--text-primary)"
                                : "var(--text-secondary)",
                            }}
                          >
                            <span
                              className="flex h-4 w-4 shrink-0 items-center justify-center rounded border font-mono text-[10px]"
                              style={{
                                borderColor: selected
                                  ? "var(--text-primary)"
                                  : "var(--border-hover)",
                                color: selected
                                  ? "var(--text-primary)"
                                  : "var(--text-muted)",
                              }}
                            >
                              {isActive ? optIdx + 1 : opt.id}
                            </span>
                            <span className="min-w-0 flex-1 leading-snug">
                              {opt.label}
                              {recommended && (
                                <span
                                  className="ml-1.5 rounded px-1 py-0.2 font-mono text-[9.5px]"
                                  style={{
                                    background: "var(--bg-subtle)",
                                    color: "var(--text-muted)",
                                  }}
                                >
                                  推荐
                                </span>
                              )}
                            </span>
                          </button>
                        );
                      })}
                    </div>

                    <input
                      type="text"
                      value={sel.customText}
                      onFocus={() => setActiveQuestionIdx(qIdx)}
                      onChange={(e) =>
                        setSelections((prev) => ({
                          ...prev,
                          [q.id]: {
                            selectedOptionId:
                              prev[q.id]?.selectedOptionId ?? q.defaultOption,
                            customText: e.target.value,
                          },
                        }))
                      }
                      placeholder="自定义补充（可选）"
                      className="w-full rounded-md border px-2.5 py-1 text-[11.5px]"
                      style={{
                        background: "transparent",
                        borderColor: usingCustom
                          ? "var(--border-strong)"
                          : "var(--border)",
                        color: "var(--text-primary)",
                      }}
                    />
                  </div>
                );
              })}
            </div>

            <footer
              className="flex h-[44px] shrink-0 items-center justify-between gap-2 border-t px-3.5"
              style={{ borderColor: "var(--border)" }}
            >
              <span
                className="font-mono text-[10.5px]"
                style={{ color: "var(--text-muted)" }}
              >
                1-3 选选项 · ↑↓ 切题 · Ctrl+↵ 生成
              </span>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleGenerateFromClarifications(true)}
                  className="tp-btn-ghost inline-flex h-[30px] items-center rounded-md px-2.5 text-[11.5px] font-medium cursor-pointer"
                >
                  全采纳推荐
                </button>
                <button
                  type="button"
                  onClick={() => void handleGenerateFromClarifications(false)}
                  className="tp-btn-primary inline-flex h-[30px] items-center gap-1 rounded-md px-3 text-[11.5px] font-medium cursor-pointer"
                >
                  <span>按所选生成</span>
                  <ArrowRight className="h-3 w-3" />
                </button>
              </div>
            </footer>
          </>
        )}

        {/* ================= STATE 3: STAGE 2 OUTPUT ================= */}
        {phase === "done" && refineResult && (
          <>
            {/* Compact output view & validation metadata bar (no duplicate copy button) */}
            <div
              className="flex h-[34px] shrink-0 items-center justify-between gap-2 border-b px-4"
              style={{
                background: "var(--bg-subtle)",
                borderColor: "var(--border)",
              }}
            >
              {showXmlToggle ? (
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
                    className="rounded px-2 py-0.2 text-[10.5px] font-medium cursor-pointer"
                    style={{
                      background:
                        outputView === "structured" ? "var(--bg-active)" : "transparent",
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
                    className="rounded px-2 py-0.2 font-mono text-[10.5px] font-medium cursor-pointer"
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
              ) : (
                <span
                  className="text-[11px] font-medium"
                  style={{ color: "var(--text-secondary)" }}
                >
                  精炼指令
                </span>
              )}

              <div className="flex items-center gap-2">
                <span
                  className="font-mono text-[10.5px] tabular-nums"
                  style={{ color: "var(--text-muted)" }}
                >
                  {refineResult.estimatedTokens.refinedPrompt}t
                </span>

                {refineResult.validation.valid ? (
                  <span
                    className="inline-flex items-center gap-1 rounded border px-1.5 py-0.2 font-mono text-[10px]"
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
                    className="inline-flex items-center gap-1 rounded border px-1.5 py-0.2 font-mono text-[10px]"
                    style={{
                      background: "var(--badge-warn-bg)",
                      borderColor: "var(--badge-warn-border)",
                      color: "var(--badge-warn-fg)",
                    }}
                    title={refineResult.validation.violations
                      .map((v) => v.message)
                      .join("\n")}
                  >
                    <AlertTriangle className="h-2.5 w-2.5" />
                    {refineResult.validation.violations.length}
                  </span>
                )}
              </div>
            </div>

            <div
              data-spotlight-scroll="true"
              className="tp-scroll min-h-0 flex-1 overflow-y-auto px-4 py-3.5"
            >
              <OutputPanel
                result={refineResult}
                viewMode={outputView}
                mode={promptMode}
              />
            </div>

            <footer
              className="flex h-[44px] shrink-0 items-center justify-between gap-2 border-t px-3.5"
              style={{ borderColor: "var(--border)" }}
            >
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => resetTaskState(true)}
                  className="tp-btn-subtle inline-flex h-[30px] items-center gap-1 rounded-md px-2 text-[11.5px] font-medium cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" />
                  重新输入
                </button>

                {canReturnToClarify && (
                  <button
                    type="button"
                    onClick={() => setPhase("clarifying")}
                    className="tp-btn-subtle inline-flex h-[30px] items-center gap-1 rounded-md px-2 text-[11.5px] font-medium cursor-pointer"
                  >
                    <SlidersHorizontal className="h-3 w-3" />
                    修改反问
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void handleCopyPrompt()}
                  className="tp-btn-ghost inline-flex h-[30px] items-center gap-1.5 rounded-md px-2.5 text-[11.5px] font-medium cursor-pointer"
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

                <button
                  type="button"
                  onClick={() => void handleWriteBack()}
                  className="tp-btn-primary inline-flex h-[30px] items-center gap-1.5 rounded-md px-3.5 text-[11.5px] font-medium cursor-pointer"
                  title="写入剪贴板、隐藏面板并自动贴回原窗口 (Ctrl+Shift+Enter)"
                >
                  <CornerUpLeft className="h-3.5 w-3.5" />
                  <span>{writeBackFeedback ?? "贴回原窗口 ↵"}</span>
                </button>
              </div>
            </footer>
          </>
        )}

        <SettingsDrawer
          open={settingsOpen}
          settings={settings}
          isDesktop
          desktopPrefs={desktopPrefs}
          onSaveDesktopPrefs={handleSaveDesktopPrefs}
          onClose={() => setSettingsOpen(false)}
          onSave={handleSaveSettings}
          onClear={handleClearSettings}
        />
      </div>
    </div>
  );
}
