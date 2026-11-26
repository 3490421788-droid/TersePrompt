import { CheckCircle2 } from "lucide-react";
import type {
  AnalyzeResult,
  ClarificationDimension,
  ClarificationQuestion,
} from "@terseprompt/core/browser";

export interface QuestionSelectionState {
  selectedOptionId: string;
  customText: string;
}

interface ClarificationPanelProps {
  analysis: AnalyzeResult;
  selections: Record<string, QuestionSelectionState>;
  isRefining: boolean;
  onSelectOption: (questionId: string, optionId: string) => void;
  onCustomChange: (questionId: string, text: string) => void;
}

const DIMENSION_LABELS: Record<ClarificationDimension, string> = {
  scope: "scope",
  compatibility: "compatibility",
  error_handling: "error_handling",
  tech_choice: "tech_choice",
  acceptance: "acceptance",
  security: "security",
  other: "other",
};

function QuestionRow({
  index,
  question,
  selection,
  disabled,
  onSelect,
  onCustomChange,
}: {
  index: number;
  question: ClarificationQuestion;
  selection: QuestionSelectionState;
  disabled: boolean;
  onSelect: (optionId: string) => void;
  onCustomChange: (text: string) => void;
}) {
  const usingCustom = selection.customText.trim().length > 0;

  return (
    <div
      className="space-y-2.5 border-t pt-4 first:border-t-0 first:pt-0"
      style={{ borderColor: "var(--border)" }}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="m-0 text-[13px] font-medium leading-snug">
          <span
            className="mr-2 font-mono text-[11px] tabular-nums"
            style={{ color: "var(--text-muted)" }}
          >
            0{index + 1}
          </span>
          {question.question}
        </p>
        <span
          className="rounded border px-1.5 py-0.5 font-mono text-[10px]"
          style={{
            background: "var(--bg-subtle)",
            borderColor: "var(--border)",
            color: "var(--text-muted)",
          }}
        >
          {DIMENSION_LABELS[question.dimension] ?? question.dimension}
        </span>
      </div>

      <div className="space-y-1.5" role="radiogroup" aria-label={question.question}>
        {question.options.map((opt) => {
          const isSelected = !usingCustom && selection.selectedOptionId === opt.id;
          const isRecommended = opt.id === question.defaultOption || opt.recommended;
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={isSelected}
              disabled={disabled}
              onClick={() => onSelect(opt.id)}
              className="flex w-full items-start gap-2.5 rounded-md border px-3 py-2 text-left text-xs transition-colors cursor-pointer disabled:opacity-50"
              style={{
                background: isSelected ? "var(--bg-active)" : "transparent",
                borderColor: isSelected ? "var(--border-strong)" : "var(--border)",
                color: isSelected ? "var(--text-primary)" : "var(--text-secondary)",
              }}
            >
              <span
                className="mt-1 flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-full border"
                style={{
                  borderColor: isSelected
                    ? "var(--text-primary)"
                    : "var(--border-hover)",
                }}
              >
                {isSelected && (
                  <span
                    className="h-1.5 w-1.5 rounded-full"
                    style={{ background: "var(--text-primary)" }}
                  />
                )}
              </span>

              <span className="flex-1 leading-relaxed">
                <span
                  className="mr-1.5 font-mono text-[11px]"
                  style={{ color: "var(--text-muted)" }}
                >
                  {opt.id}.
                </span>
                {opt.label}
                {isRecommended && (
                  <span
                    className="ml-2 inline-block rounded px-1.5 py-0.5 font-mono text-[10px]"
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
        value={selection.customText}
        disabled={disabled}
        onChange={(e) => onCustomChange(e.target.value)}
        placeholder="自定义补充（可选，输入后覆盖上方选项）"
        className="w-full rounded-md border px-3 py-1.5 text-xs transition-colors"
        style={{
          background: "transparent",
          borderColor: usingCustom ? "var(--border-strong)" : "var(--border)",
          color: "var(--text-primary)",
        }}
      />
    </div>
  );
}

export function ClarificationPanel({
  analysis,
  selections,
  isRefining,
  onSelectOption,
  onCustomChange,
}: ClarificationPanelProps) {
  return (
    <div className="space-y-4">
      <div className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {!analysis.needsClarification ? (
              <span
                className="inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[11px] font-medium"
                style={{
                  background: "var(--badge-ok-bg)",
                  borderColor: "var(--badge-ok-border)",
                  color: "var(--badge-ok-fg)",
                }}
              >
                <CheckCircle2 className="h-3 w-3" />
                需求已足够明确，已跳过反问
              </span>
            ) : (
              <span
                className="inline-flex items-center gap-1.5 text-xs font-medium"
                style={{ color: "var(--text-primary)" }}
              >
                <span
                  className="h-1.5 w-1.5 rounded-full"
                  style={{ background: "var(--dot-warn)" }}
                />
                需澄清 {analysis.questions.length} 项工程边界
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 text-[11px] tabular-nums">
            <span style={{ color: "var(--text-muted)" }}>模糊度</span>
            <span
              className="font-mono font-medium"
              style={{ color: "var(--text-secondary)" }}
            >
              {analysis.ambiguityScore.toFixed(2)}
            </span>
          </div>
        </div>

        <p
          className="m-0 text-xs leading-relaxed"
          style={{ color: "var(--text-secondary)" }}
        >
          {analysis.reasoning}
        </p>

        {analysis.suggestedTargetFiles.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {analysis.suggestedTargetFiles.map((file) => (
              <code
                key={file}
                className="rounded border px-1.5 py-0.5 font-mono text-[11px]"
                style={{
                  background: "var(--bg-subtle)",
                  borderColor: "var(--border)",
                  color: "var(--text-secondary)",
                }}
              >
                {file}
              </code>
            ))}
          </div>
        )}
      </div>

      {analysis.needsClarification && analysis.questions.length > 0 && (
        <div
          className="space-y-4 border-t pt-4"
          style={{ borderColor: "var(--border)" }}
        >
          {analysis.questions.map((q, idx) => (
            <QuestionRow
              key={q.id}
              index={idx}
              question={q}
              selection={
                selections[q.id] ?? {
                  selectedOptionId: q.defaultOption,
                  customText: "",
                }
              }
              disabled={isRefining}
              onSelect={(optId) => onSelectOption(q.id, optId)}
              onCustomChange={(txt) => onCustomChange(q.id, txt)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
