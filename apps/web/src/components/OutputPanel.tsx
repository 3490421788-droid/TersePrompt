import type { ReactNode } from "react";
import type { PromptMode, RefineResult } from "@terseprompt/core/browser";

export type OutputViewMode = "structured" | "xml";

interface OutputPanelProps {
  result: RefineResult;
  viewMode: OutputViewMode;
  mode?: PromptMode;
}

function renderInlineFormatting(text: string): ReactNode {
  const regex = /\*\*([^*]+)\*\*|`([^`]+)`|<code>([\s\S]*?)<\/code>/gi;
  const parts: ReactNode[] = [];
  let lastIdx = 0;
  let key = 0;

  for (const match of text.matchAll(regex)) {
    const start = match.index ?? 0;
    if (start > lastIdx) {
      parts.push(text.slice(lastIdx, start));
    }
    if (match[1] !== undefined) {
      parts.push(
        <strong
          key={`b-${key++}`}
          className="font-semibold"
          style={{ color: "var(--text-primary)" }}
        >
          {match[1]}
        </strong>,
      );
    } else {
      const codeText = match[2] ?? match[3] ?? "";
      parts.push(
        <code
          key={`ic-${key++}`}
          className="rounded px-1 py-0.5 font-mono text-[12px]"
          style={{
            background: "var(--bg-subtle)",
            color: "var(--text-primary)",
          }}
        >
          {codeText}
        </code>,
      );
    }
    lastIdx = start + match[0].length;
  }

  if (lastIdx < text.length) {
    parts.push(text.slice(lastIdx));
  }
  return parts.length > 0 ? parts : text;
}

function renderXmlHighlighted(xmlText: string) {
  const lines = xmlText.split(/\r?\n/);
  return lines.map((line, index) => {
    const trimmed = line.trim();
    const isTagOnly = /^<\/?[a-z_]+>$/i.test(trimmed);
    const inlineTagMatch = /^(<[a-z_]+>)([\s\S]*)(<\/[a-z_]+>)$/i.exec(trimmed);

    if (isTagOnly) {
      return (
        <div key={index} style={{ color: "var(--xml-tag)" }}>
          {line}
        </div>
      );
    }

    if (inlineTagMatch) {
      return (
        <div key={index}>
          <span style={{ color: "var(--xml-tag)" }}>{inlineTagMatch[1]}</span>
          <span style={{ color: "var(--xml-body)" }}>{inlineTagMatch[2]}</span>
          <span style={{ color: "var(--xml-tag)" }}>{inlineTagMatch[3]}</span>
        </div>
      );
    }

    return (
      <div key={index} style={{ color: "var(--xml-body)" }}>
        {line || "\u00A0"}
      </div>
    );
  });
}

function splitFileAndNote(entry: string): { path: string; note?: string } {
  const match = /^([^\s(（]+)\s*(?:[(（]([^)）]+)[)）])?$/.exec(entry.trim());
  if (!match?.[1]) {
    return { path: entry.trim() };
  }
  return {
    path: match[1],
    note: match[2]?.trim(),
  };
}

/**
 * Clean human-friendly Markdown reader for `general` (日常) mode refined prompts.
 */
function renderGeneralMarkdown(markdown: string) {
  const blocks = markdown.trim().split(/\r?\n\s*\r?\n/);
  return (
    <div className="space-y-4">
      {blocks.map((block, bIdx) => {
        const lines = block
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l.length > 0);
        if (lines.length === 0) return null;

        let heading: string | null = null;
        let bodyLines = lines;

        const first = lines[0]!;
        const hashHeading = /^#{1,4}\s+(.+)$/.exec(first);
        const boldHeading = /^\*\*([^*]+)\*\*[:：]?$/.exec(first);
        if (hashHeading?.[1]) {
          heading = hashHeading[1].trim();
          bodyLines = lines.slice(1);
        } else if (boldHeading?.[1]) {
          heading = boldHeading[1].trim();
          bodyLines = lines.slice(1);
        }

        const isList =
          bodyLines.length > 0 &&
          bodyLines.every((l) => /^(?:[-*•]|\d+[.)])\s+/.test(l));

        return (
          <section
            key={`gb-${bIdx}`}
            className={heading ? "border-l pl-3.5" : undefined}
            style={heading ? { borderColor: "var(--border-hover)" } : undefined}
          >
            {heading && (
              <div
                className="mb-1.5 text-[12px] font-semibold tracking-[-0.01em]"
                style={{ color: "var(--text-primary)" }}
              >
                {heading}
              </div>
            )}

            {isList ? (
              <ul className="m-0 list-none space-y-1.5 p-0">
                {bodyLines.map((line, lIdx) => {
                  const content = line.replace(/^(?:[-*•]|\d+[.)])\s+/, "");
                  return (
                    <li
                      key={`gl-${lIdx}`}
                      className="flex items-start gap-2 text-[13.5px] leading-[1.7]"
                      style={{ color: "var(--xml-body)" }}
                    >
                      <span
                        className="mt-2.5 h-1 w-1 shrink-0 rounded-full"
                        style={{ background: "var(--text-muted)" }}
                      />
                      <span>{renderInlineFormatting(content)}</span>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <div className="space-y-1.5">
                {bodyLines.map((line, lIdx) => (
                  <p
                    key={`gp-${lIdx}`}
                    className="m-0 text-[13.5px] leading-[1.75]"
                    style={{ color: "var(--xml-body)" }}
                  >
                    {renderInlineFormatting(line)}
                  </p>
                ))}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

export function OutputPanel({
  result,
  viewMode,
  mode = "coding",
}: OutputPanelProps) {
  const effectiveMode: PromptMode = mode ?? result.mode ?? "coding";

  if (effectiveMode === "general") {
    return renderGeneralMarkdown(result.refinedPrompt);
  }

  const hasParsedSections =
    result.sections.task.length > 0 &&
    result.sections.acceptanceCriteria.length > 0;

  if (viewMode === "xml" || !hasParsedSections) {
    return (
      <pre
        className="m-0 overflow-x-auto whitespace-pre-wrap rounded-md border p-4 font-mono text-[12.5px] leading-[1.7]"
        style={{
          background: "var(--bg-surface)",
          borderColor: "var(--border)",
          color: "var(--xml-body)",
        }}
      >
        {renderXmlHighlighted(result.refinedPrompt)}
      </pre>
    );
  }

  return (
    <div className="space-y-5">
      {/* <task> */}
      <section
        className="border-l pl-3.5"
        style={{ borderColor: "var(--border-hover)" }}
      >
        <div
          className="mb-1.5 font-mono text-[11px] font-medium"
          style={{ color: "var(--xml-tag)" }}
        >
          task
        </div>
        <p
          className="m-0 text-[13.5px] leading-[1.7]"
          style={{ color: "var(--text-primary)" }}
        >
          {renderInlineFormatting(result.sections.task)}
        </p>
      </section>

      {/* <target_files> */}
      <section
        className="border-l pl-3.5"
        style={{ borderColor: "var(--border-hover)" }}
      >
        <div
          className="mb-2 font-mono text-[11px] font-medium"
          style={{ color: "var(--xml-tag)" }}
        >
          target_files
        </div>
        <div className="flex flex-wrap gap-1.5">
          {result.sections.targetFiles.map((item, idx) => {
            const { path, note } = splitFileAndNote(item);
            return (
              <span
                key={`${path}-${idx}`}
                className="inline-flex items-center gap-1.5 rounded border px-2 py-0.5 font-mono text-[11.5px]"
                style={{
                  background: "var(--bg-subtle)",
                  borderColor: "var(--border)",
                  color: "var(--text-primary)",
                }}
              >
                <span>{path}</span>
                {note && (
                  <span
                    className="font-sans text-[11px]"
                    style={{ color: "var(--text-muted)" }}
                  >
                    {note}
                  </span>
                )}
              </span>
            );
          })}
        </div>
      </section>

      {/* <constraints> */}
      <section
        className="border-l pl-3.5"
        style={{ borderColor: "var(--border-hover)" }}
      >
        <div
          className="mb-1.5 font-mono text-[11px] font-medium"
          style={{ color: "var(--xml-tag)" }}
        >
          constraints
        </div>
        <ul className="m-0 list-none space-y-1.5 p-0">
          {result.sections.constraints.map((line, idx) => (
            <li
              key={`c-${idx}`}
              className="flex items-start gap-2 text-[13px] leading-[1.65]"
              style={{ color: "var(--xml-body)" }}
            >
              <span
                className="mt-2 h-1 w-1 shrink-0 rounded-full"
                style={{ background: "var(--text-muted)" }}
              />
              <span>{renderInlineFormatting(line)}</span>
            </li>
          ))}
        </ul>
      </section>

      {/* <acceptance_criteria> */}
      <section
        className="border-l pl-3.5"
        style={{ borderColor: "var(--border-hover)" }}
      >
        <div
          className="mb-1.5 font-mono text-[11px] font-medium"
          style={{ color: "var(--xml-tag)" }}
        >
          acceptance_criteria
        </div>
        <ul className="m-0 list-none space-y-1.5 p-0">
          {result.sections.acceptanceCriteria.map((line, idx) => (
            <li
              key={`a-${idx}`}
              className="flex items-start gap-2 text-[13px] leading-[1.65]"
              style={{ color: "var(--xml-body)" }}
            >
              <span
                className="mt-2 h-1 w-1 shrink-0 rounded-full"
                style={{ background: "var(--dot-ok)" }}
              />
              <span>{renderInlineFormatting(line)}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
