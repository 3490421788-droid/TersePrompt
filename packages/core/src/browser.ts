/**
 * Platform-agnostic entry point for @terseprompt/core.
 * Contains zero Node.js filesystem or STDIO dependencies so Web / Tauri shells
 * can directly reuse the prompt templates, engine, LLM adapter, and formatters.
 */

export * from "./types.js";
export * from "./context/security.js";
export * from "./context/tech-stack.js";
export * from "./context/formatter.js";
export * from "./llm/provider.js";
export * from "./engine/anti-fluff.js";
export * from "./engine/heuristics.js";
export * from "./engine/prompts.js";
export * from "./engine/refiner.js";
