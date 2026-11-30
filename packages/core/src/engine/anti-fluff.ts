import type {
  AntiFluffValidationResult,
  AntiFluffViolation,
  PromptMode,
  RefinedPromptSections,
} from "../types.js";
import { stripReasoningBlocks } from "../llm/provider.js";

export const REQUIRED_XML_TAGS = [
  "task",
  "target_files",
  "constraints",
  "acceptance_criteria",
] as const;

const FORBIDDEN_GENERAL_XML_TAG_PATTERN =
  /<\/?(?:task|target_files|constraints|acceptance_criteria|project_context|directory_tree|tech_stack|raw_request|clarifications)\b[^>]*>/i;

const PERSONA_FLUFF_PATTERNS: RegExp[] = [
  /你是一位.{0,20}(专家|架构师|工程师|开发者|大师|顾问|导师|作家|编辑|规划师|老师)/i,
  /你是一个.{0,20}(专家|架构师|工程师|开发者|大师|顾问|导师|作家|编辑|规划师|老师)/i,
  /请你?扮演.{0,24}/i,
  /作为一名?.{0,16}(资深|顶级|世界级|高级|专业).{0,12}(专家|架构师|工程师|开发者|顾问|作家|编辑)/i,
  /拥有\s*\d+\s*\+?\s*年.{0,12}(经验|开发|实战|架构|写作|咨询)/i,
  /资深架构师|世界级工程师|顶级架构师/i,
  /\byou are an?\s+(senior|expert|experienced|world-class|veteran|seasoned|principal|master|elite)\b[^.\n]{0,60}/i,
  /\bact as an?\s+[^.\n]{0,50}/i,
  /\bpretend to be\s+[^.\n]{0,50}/i,
  /\bwith\s+\d+\+?\s+years?\s+of\s+(experience|expertise)\b/i,
  /\bas a (senior|principal|staff|lead|expert)\s+(software\s+)?(engineer|architect|developer|writer|consultant|advisor)\b/i,
];

const BRACKET_PLACEHOLDER_PATTERNS: RegExp[] = [
  /\[\s*(?:请在此填写|请填写|在此填写|待填写|待补充|请补充|填入|替换为此|此处填写|填写你的|你的[^\]\n]{1,20})[^\]\n]*\]/g,
  /<\s*(?:请在此填写|请填写|待补充|待填写|在此填写)[^>\n]*>/g,
  /\[\s*(?:TODO|TBD|FIXME)\b[^\]\n]*\]/gi,
  /\[\s*(?:INSERT|FILL\s+IN|PLACEHOLDER|REPLACE\s+WITH|ENTER\s+YOUR)\b[^\]\n]*\]/gi,
  /\[\s*YOUR[_ ][A-Z0-9_ -]{2,40}\s*\]/g,
];

const PREAMBLE_OR_SIGNOFF_PATTERNS: RegExp[] = [
  /好的[，,。！!]?\s*以下(是|为)/i,
  /当然[，,。！!]?\s*以下/i,
  /希望这对你(有|有所)帮助/i,
  /如有(任何)?(其他)?(问题|需要)/i,
  /\bhere is (?:the|your)\s+(?:refined|optimized|final)\s+prompt\b/i,
  /\b(?:hope this helps|let me know if you need)\b/i,
];

function extractTagContent(prompt: string, tag: string): string | null {
  const regex = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i");
  const match = regex.exec(prompt);
  return match?.[1] ?? null;
}

function splitListLines(sectionText: string): string[] {
  return sectionText
    .split(/\r?\n/)
    .map((line) => line.trim().replace(/^[-*•]\s+/, "").replace(/^\d+[.)]\s+/, "").trim())
    .filter((line) => line.length > 0);
}

/**
 * Strips `<think>` blocks and outer markdown fences around refined output.
 * Intentionally preserves actual text content so Anti-Fluff validation catches real violations.
 */
export function sanitizeRefinedPrompt(raw: string): string {
  let cleaned = stripReasoningBlocks(raw).trim();

  const fullFenceMatch = /^```(?:xml|markdown|md|txt)?\s*\r?\n([\s\S]*?)\r?\n```$/i.exec(cleaned);
  if (fullFenceMatch?.[1]) {
    cleaned = fullFenceMatch[1].trim();
  }

  return cleaned;
}

/**
 * Parses the structured XML blocks from a refined coding prompt.
 */
export function extractXmlSections(prompt: string): RefinedPromptSections {
  const taskRaw = extractTagContent(prompt, "task") ?? "";
  const targetFilesRaw = extractTagContent(prompt, "target_files") ?? "";
  const constraintsRaw = extractTagContent(prompt, "constraints") ?? "";
  const acceptanceRaw = extractTagContent(prompt, "acceptance_criteria") ?? "";

  return {
    task: taskRaw.trim(),
    targetFiles: splitListLines(targetFilesRaw),
    constraints: splitListLines(constraintsRaw),
    acceptanceCriteria: splitListLines(acceptanceRaw),
  };
}

/**
 * Validates a refined prompt against TersePrompt Anti-Fluff rules for the given mode:
 * - `coding` (default): no persona fluff, no bracket placeholders, required XML blocks non-empty, no preamble/sign-off outside XML.
 * - `general`: no persona fluff, no bracket placeholders, no leaked code-style XML tags, no conversational preamble/sign-off.
 */
export function validateRefinedPrompt(
  prompt: string,
  mode: PromptMode = "coding",
): AntiFluffValidationResult {
  const violations: AntiFluffViolation[] = [];
  const trimmed = prompt.trim();

  // 1. Persona / roleplay fluff (shared across both modes)
  for (const pattern of PERSONA_FLUFF_PATTERNS) {
    const match = pattern.exec(trimmed);
    if (match) {
      violations.push({
        code: "PERSONA_FLUFF",
        message: `Detected forbidden roleplay/persona fluff: "${match[0]}"`,
        match: match[0],
      });
      break;
    }
  }

  // 2. Bracket placeholders (shared across both modes)
  const seenPlaceholders = new Set<string>();
  for (const pattern of BRACKET_PLACEHOLDER_PATTERNS) {
    for (const match of trimmed.matchAll(pattern)) {
      const token = match[0];
      if (!seenPlaceholders.has(token)) {
        seenPlaceholders.add(token);
        violations.push({
          code: "BRACKET_PLACEHOLDER",
          message: `Detected forbidden unfilled placeholder: "${token}"`,
          match: token,
        });
      }
    }
  }

  if (mode === "general") {
    // 3g. Forbid leaked code-style XML tags in general mode
    const xmlMatch = FORBIDDEN_GENERAL_XML_TAG_PATTERN.exec(trimmed);
    if (xmlMatch) {
      violations.push({
        code: "UNEXPECTED_XML_TAG",
        message: `General mode must output natural Markdown without code XML tags: "${xmlMatch[0]}"`,
        match: xmlMatch[0],
      });
    }

    // 4g. Conversational preamble or sign-off on opening/closing lines
    const lines = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);
    const edgeText =
      lines.length <= 2
        ? lines.join("\n")
        : [lines[0], lines[lines.length - 1]].join("\n");

    if (edgeText) {
      for (const pattern of PREAMBLE_OR_SIGNOFF_PATTERNS) {
        const match = pattern.exec(edgeText);
        if (match) {
          violations.push({
            code: "PREAMBLE_OR_SIGNOFF",
            message: `Detected conversational filler: "${match[0]}"`,
            match: match[0],
          });
          break;
        }
      }
    }

    return {
      valid: violations.length === 0 && trimmed.length > 0,
      violations,
    };
  }

  // 3c. Required XML tags and non-empty critical sections (coding mode)
  for (const tag of REQUIRED_XML_TAGS) {
    const content = extractTagContent(trimmed, tag);
    if (content === null) {
      violations.push({
        code: "MISSING_XML_TAG",
        message: `Missing required XML section <${tag}>...</${tag}>`,
        match: `<${tag}>`,
      });
    } else if (content.trim().length === 0) {
      violations.push({
        code: "EMPTY_XML_SECTION",
        message: `XML section <${tag}> must not be empty`,
        match: `<${tag}>`,
      });
    }
  }

  // 4c. Conversational preamble or sign-off outside XML blocks (coding mode)
  const firstTagIdx = trimmed.indexOf("<task");
  const lastCloseTagMatch = /<\/[a-z_]+>\s*$/i.exec(trimmed);
  const leadingProse = firstTagIdx > 0 ? trimmed.slice(0, firstTagIdx).trim() : "";
  const lastCloseIdx = trimmed.lastIndexOf("</");
  const lastCloseEnd = lastCloseIdx >= 0 ? trimmed.indexOf(">", lastCloseIdx) : -1;
  const trailingProse =
    lastCloseEnd >= 0 && !lastCloseTagMatch ? trimmed.slice(lastCloseEnd + 1).trim() : "";

  const outsideText = [leadingProse, trailingProse].filter(Boolean).join("\n");
  if (outsideText) {
    for (const pattern of PREAMBLE_OR_SIGNOFF_PATTERNS) {
      const match = pattern.exec(outsideText);
      if (match) {
        violations.push({
          code: "PREAMBLE_OR_SIGNOFF",
          message: `Detected conversational filler outside XML blocks: "${match[0]}"`,
          match: match[0],
        });
        break;
      }
    }
  }

  return {
    valid: violations.length === 0,
    violations,
  };
}
