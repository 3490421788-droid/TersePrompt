import type { PromptMode } from "@terseprompt/core/browser";

interface ModeSegmentedControlProps {
  value: PromptMode;
  onChange: (next: PromptMode) => void;
  compact?: boolean;
  disabled?: boolean;
}

const MODE_OPTIONS: Array<{ value: PromptMode; label: string; title: string }> = [
  {
    value: "general",
    label: "日常",
    title: "日常模式：写作、调研、系统操作与通用 AI 提问（不注入代码上下文，输出自然语言）",
  },
  {
    value: "coding",
    label: "开发",
    title: "开发模式：支持代码库扫描与结构化 XML 工程指令",
  },
];

/**
 * Restrained obsidian capsule segmented slider (`日常 | 开发`).
 * Adapts to both dark & light themes and stays compact inside the 640px Spotlight top bar.
 */
export function ModeSegmentedControl({
  value,
  onChange,
  compact = false,
  disabled = false,
}: ModeSegmentedControlProps) {
  const activeIndex = value === "coding" ? 1 : 0;

  return (
    <div
      role="radiogroup"
      aria-label="切换日常或开发模式"
      className={`relative inline-grid shrink-0 grid-cols-2 items-center rounded-full border p-[2px] select-none ${
        compact ? "h-[24px] w-[86px]" : "h-[28px] w-[100px]"
      } ${disabled ? "opacity-55" : ""}`}
      style={{
        background: "var(--bg-subtle)",
        borderColor: "var(--border)",
      }}
    >
      {/* Smooth sliding high-contrast pill thumb */}
      <span
        aria-hidden="true"
        className="pointer-events-none absolute top-[2px] bottom-[2px] left-[2px] w-[calc(50%-2px)] rounded-full transition-transform duration-200 ease-out"
        style={{
          background: "var(--cta-bg)",
          transform: activeIndex === 1 ? "translateX(100%)" : "translateX(0%)",
        }}
      />

      {MODE_OPTIONS.map((opt) => {
        const selected = value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            title={opt.title}
            onClick={() => {
              if (!disabled && opt.value !== value) {
                onChange(opt.value);
              }
            }}
            className={`relative z-10 inline-flex h-full items-center justify-center whitespace-nowrap rounded-full font-medium transition-colors cursor-pointer disabled:cursor-not-allowed ${
              compact ? "text-[11px]" : "text-[11.5px]"
            }`}
            style={{
              color: selected ? "var(--cta-fg)" : "var(--text-secondary)",
            }}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
