import { useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FolderOpen,
  RefreshCw,
  X,
} from "lucide-react";
import {
  formatProjectContextForPrompt,
  type ProjectContext,
} from "@terseprompt/core/browser";
import {
  buildContextFromDirectoryEntries,
  buildContextFromManualText,
} from "../context/browser-context";
import type { AttachedContextState } from "../context/context-state";
import type { PlatformAdapter, RecentWorkspace } from "../platform/adapter";

interface ContextPanelProps {
  platform: PlatformAdapter;
  contextState: AttachedContextState;
  boundWorkspacePath?: string | null;
  recentWorkspaces?: RecentWorkspace[];
  onAttachContext: (
    ctx: ProjectContext,
    source: "folder" | "manual",
    label?: string,
    nativePath?: string | null,
  ) => void;
  onRemoveRecentWorkspace?: (path: string) => void;
  onToggleEnabled: () => void;
  onClearContext: () => void;
}

type InputTab = "folder" | "manual";

export function ContextPanel({
  platform,
  contextState,
  boundWorkspacePath = null,
  recentWorkspaces = [],
  onAttachContext,
  onRemoveRecentWorkspace,
  onToggleEnabled,
  onClearContext,
}: ContextPanelProps) {
  const [expanded, setExpanded] = useState(false);
  const [activeTab, setActiveTab] = useState<InputTab>("folder");
  const [manualText, setManualText] = useState("");
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const { context: projectContext, source, label, enabled } = contextState;
  const isDisabledState = Boolean(projectContext && !enabled);
  const canNativeScan = Boolean(
    platform.isDesktop && platform.pickWorkspaceDirectory && platform.scanWorkspacePath,
  );

  async function scanNativeDirectory(dirPath: string) {
    if (!platform.scanWorkspacePath) return;
    setScanning(true);
    setScanError(null);
    try {
      const ctx = await platform.scanWorkspacePath(dirPath);
      onAttachContext(ctx, "folder", ctx.rootName, ctx.rootPath || dirPath);
      setShowPreview(false);
    } catch (err) {
      setScanError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
    }
  }

  async function handlePickFolderClick() {
    if (canNativeScan && platform.pickWorkspaceDirectory) {
      setScanError(null);
      try {
        const selected = await platform.pickWorkspaceDirectory();
        if (selected) {
          await scanNativeDirectory(selected);
        }
      } catch (err) {
        setScanError(err instanceof Error ? err.message : String(err));
      }
      return;
    }

    fileInputRef.current?.click();
  }

  async function handleFolderSelected(e: React.ChangeEvent<HTMLInputElement>) {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;

    setScanning(true);
    setScanError(null);
    try {
      const entries = platform.fromFileList(fileList);
      const ctx = await buildContextFromDirectoryEntries(entries);
      onAttachContext(ctx, "folder", ctx.rootName, null);
      setShowPreview(false);
    } catch (err) {
      setScanError(err instanceof Error ? err.message : String(err));
    } finally {
      setScanning(false);
      e.target.value = "";
    }
  }

  function handleManualTextChange(nextText: string) {
    setManualText(nextText);
    setScanError(null);
    if (!nextText.trim()) {
      onClearContext();
      setShowPreview(false);
      return;
    }
    const ctx = buildContextFromManualText(nextText);
    onAttachContext(ctx, "manual", ctx.rootName, null);
  }

  function handleClearClick(e: React.MouseEvent) {
    e.stopPropagation();
    setManualText("");
    setScanError(null);
    setShowPreview(false);
    onClearContext();
  }

  function handleToggleClick(e: React.MouseEvent) {
    e.stopPropagation();
    onToggleEnabled();
  }

  function handleRefreshClick(e: React.MouseEvent) {
    e.stopPropagation();
    if (boundWorkspacePath && !scanning) {
      void scanNativeDirectory(boundWorkspacePath);
    }
  }

  const compactSummary = projectContext
    ? `${label ?? projectContext.rootName} · ${projectContext.files.length} 文件 · ~${projectContext.estimatedTokens}t`
    : "未附加";

  return (
    <section
      className="shrink-0 border-t"
      style={{ borderColor: "var(--border)" }}
    >
      <div
        className="flex h-10 items-center justify-between gap-2 px-3.5 min-[1100px]:px-5 transition-opacity"
        style={{ opacity: isDisabledState ? 0.55 : 1 }}
      >
        <button
          type="button"
          onClick={() => setExpanded((prev) => !prev)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left cursor-pointer"
          aria-expanded={expanded}
        >
          {expanded ? (
            <ChevronDown
              className="h-3.5 w-3.5 shrink-0"
              style={{ color: "var(--text-muted)" }}
            />
          ) : (
            <ChevronRight
              className="h-3.5 w-3.5 shrink-0"
              style={{ color: "var(--text-muted)" }}
            />
          )}
          <span
            className="shrink-0 text-xs font-medium"
            style={{ color: "var(--text-secondary)" }}
          >
            项目上下文
          </span>
          <span
            className="truncate font-mono text-[11px] tabular-nums"
            style={{
              color:
                projectContext && enabled
                  ? "var(--text-primary)"
                  : "var(--text-muted)",
              textDecoration: isDisabledState ? "line-through" : undefined,
            }}
          >
            {compactSummary}
          </span>
          {isDisabledState && (
            <span
              className="shrink-0 rounded border px-1 py-0.2 font-mono text-[10px]"
              style={{
                borderColor: "var(--border)",
                color: "var(--text-muted)",
              }}
            >
              已停用
            </span>
          )}
          {projectContext && enabled && source === "demo" && (
            <span
              className="shrink-0 rounded border px-1 py-0.2 font-mono text-[10px]"
              style={{
                borderColor: "var(--border)",
                color: "var(--text-muted)",
              }}
            >
              示例
            </span>
          )}
        </button>

        {projectContext && (
          <div className="flex items-center gap-1 shrink-0">
            {expanded && (
              <button
                type="button"
                onClick={() => setShowPreview((p) => !p)}
                className="tp-btn-subtle rounded px-1.5 py-0.5 text-[11px] cursor-pointer"
              >
                {showPreview ? "收起" : "快照"}
              </button>
            )}

            {canNativeScan && boundWorkspacePath && source === "folder" && (
              <button
                type="button"
                disabled={scanning}
                onClick={handleRefreshClick}
                className="tp-btn-subtle inline-flex h-6 w-6 items-center justify-center rounded cursor-pointer disabled:opacity-50"
                title="一键重新扫描当前工作区（同步最新文件与 Git 状态）"
                aria-label="刷新工作区快照"
              >
                <RefreshCw
                  className={`h-3 w-3 ${scanning ? "animate-spin" : ""}`}
                />
              </button>
            )}

            <button
              type="button"
              role="switch"
              aria-checked={enabled}
              aria-label={enabled ? "停用项目上下文" : "启用项目上下文"}
              title={
                enabled
                  ? "点击临时停用上下文（本次分析不发送项目结构）"
                  : "点击重新启用已附加的项目上下文"
              }
              onClick={handleToggleClick}
              className="relative inline-flex h-4 w-7 shrink-0 items-center rounded-full border transition-colors cursor-pointer"
              style={{
                background: enabled ? "var(--cta-bg)" : "var(--bg-subtle)",
                borderColor: enabled ? "var(--cta-bg)" : "var(--border-hover)",
              }}
            >
              <span
                className="inline-block h-2.5 w-2.5 rounded-full transition-transform"
                style={{
                  background: enabled ? "var(--cta-fg)" : "var(--text-muted)",
                  transform: enabled ? "translateX(13px)" : "translateX(2px)",
                }}
              />
            </button>

            <button
              type="button"
              onClick={handleClearClick}
              className="tp-btn-subtle inline-flex h-6 w-6 items-center justify-center rounded cursor-pointer"
              title="清空项目上下文"
              aria-label="清空项目上下文"
            >
              <X className="h-3 w-3" />
            </button>
          </div>
        )}
      </div>

      {expanded && (
        <div
          className="tp-scroll max-h-[260px] space-y-2.5 overflow-y-auto border-t px-3.5 py-3 min-[1100px]:px-5"
          style={{
            background: "var(--bg-subtle)",
            borderColor: "var(--border)",
          }}
        >
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setActiveTab("folder")}
              className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer"
              style={{
                background: activeTab === "folder" ? "var(--bg-active)" : "transparent",
                borderColor:
                  activeTab === "folder" ? "var(--border-hover)" : "transparent",
                color:
                  activeTab === "folder"
                    ? "var(--text-primary)"
                    : "var(--text-muted)",
              }}
            >
              <FolderOpen className="h-3 w-3" />
              {canNativeScan ? "本地工作区（原生扫描）" : "选择本地文件夹"}
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("manual")}
              className="inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer"
              style={{
                background: activeTab === "manual" ? "var(--bg-active)" : "transparent",
                borderColor:
                  activeTab === "manual" ? "var(--border-hover)" : "transparent",
                color:
                  activeTab === "manual"
                    ? "var(--text-primary)"
                    : "var(--text-muted)",
              }}
            >
              <FileCode2 className="h-3 w-3" />
              粘贴目录树
            </button>
          </div>

          {activeTab === "folder" ? (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                {!canNativeScan && (
                  <input
                    ref={fileInputRef}
                    type="file"
                    webkitdirectory=""
                    multiple
                    onChange={handleFolderSelected}
                    className="hidden"
                  />
                )}
                <span
                  className="text-xs leading-relaxed"
                  style={{ color: "var(--text-secondary)" }}
                >
                  自动过滤 <code className="font-mono text-[11px]">node_modules</code>、
                  <code className="font-mono text-[11px]">.git</code>、
                  <code className="font-mono text-[11px]">dist</code> 与{" "}
                  <code className="font-mono text-[11px]">.env*</code>
                  {canNativeScan ? "，并提取技术栈与 Git 摘要。" : "，提取目录树与清单。"}
                </span>
                <button
                  type="button"
                  disabled={scanning}
                  onClick={() => void handlePickFolderClick()}
                  className="tp-btn-ghost inline-flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium cursor-pointer disabled:opacity-50"
                >
                  <FolderOpen className="h-3.5 w-3.5" />
                  {scanning ? "扫描中..." : "选择目录"}
                </button>
              </div>

              {canNativeScan && recentWorkspaces.length > 0 && (
                <div className="space-y-1.5">
                  <div
                    className="text-[10.5px] font-medium"
                    style={{ color: "var(--text-muted)" }}
                  >
                    最近绑定工作区
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {recentWorkspaces.map((item) => {
                      const isBound =
                        boundWorkspacePath?.toLowerCase() === item.path.toLowerCase();
                      return (
                        <div
                          key={item.path}
                          className="inline-flex max-w-full items-center rounded border text-[11px]"
                          style={{
                            background: isBound ? "var(--bg-active)" : "var(--bg-canvas)",
                            borderColor: isBound
                              ? "var(--border-strong)"
                              : "var(--border)",
                          }}
                        >
                          <button
                            type="button"
                            disabled={scanning}
                            onClick={() => void scanNativeDirectory(item.path)}
                            className="truncate px-2 py-0.5 font-mono text-[11px] cursor-pointer disabled:opacity-50"
                            style={{
                              color: isBound
                                ? "var(--text-primary)"
                                : "var(--text-secondary)",
                            }}
                            title={item.path}
                          >
                            {item.name}
                          </button>
                          {onRemoveRecentWorkspace && (
                            <button
                              type="button"
                              onClick={() => onRemoveRecentWorkspace(item.path)}
                              className="px-1 py-0.5 cursor-pointer"
                              style={{ color: "var(--text-muted)" }}
                              aria-label={`移除最近工作区 ${item.name}`}
                            >
                              <X className="h-2.5 w-2.5" />
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <textarea
              value={manualText}
              onChange={(e) => handleManualTextChange(e.target.value)}
              rows={4}
              placeholder="直接粘贴目录树或 `tprompt --dry-run` 输出，粘贴后自动解析生效..."
              spellCheck={false}
              className="tp-scroll w-full resize-none rounded-md border p-2.5 font-mono text-[11px] leading-relaxed"
              style={{
                background: "var(--bg-canvas)",
                borderColor: "var(--border)",
                color: "var(--text-primary)",
              }}
            />
          )}

          {scanError && (
            <p className="m-0 text-xs" style={{ color: "var(--danger-fg)" }}>
              解析失败：{scanError}
            </p>
          )}

          {showPreview && projectContext && (
            <pre
              className="tp-scroll m-0 max-h-36 overflow-auto rounded-md border p-2.5 font-mono text-[11px] leading-relaxed"
              style={{
                background: "var(--bg-canvas)",
                borderColor: "var(--border)",
                color: "var(--text-secondary)",
              }}
            >
              {formatProjectContextForPrompt(projectContext)}
            </pre>
          )}

          <p
            className="m-0 text-[11px] tabular-nums"
            style={{ color: "var(--text-muted)" }}
          >
            {canNativeScan ? "本地 Rust 原生扫描，绝不上传源码" : "仅在浏览器本地解析，不上传源码"}
            {projectContext && projectContext.excludedSummary.excludedSensitive > 0
              ? ` · 已拦截 ${projectContext.excludedSummary.excludedSensitive} 个敏感文件`
              : ""}
          </p>
        </div>
      )}
    </section>
  );
}
