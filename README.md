<div align="center">

<img src="./apps/web/public/favicon.svg" alt="TersePrompt Logo" width="64" height="64" />

# TersePrompt

**Distill vague ideas into high-signal prompts — for both everyday AI assistants and Coding Agents.**

English | [简体中文](./README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-zinc.svg)](./LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-ESM%20Strict-3178C6.svg)](https://www.typescriptlang.org/)
[![Tauri v2](https://img.shields.io/badge/Tauri-v2-24C8DB.svg)](https://v2.tauri.app/)

</div>

---

**TersePrompt** turns messy, colloquial requests into crisp, unambiguous prompts through a two-stage workflow: **clarify genuine high-impact boundaries first (at most 3 short multiple-choice questions with recommended defaults), then compile into a terse, fluff-free instruction**—skipping questions automatically whenever your input is already clear (`ambiguityScore < 0.55`).

## Highlights

- **Dual-Mode Segmented Switch (`General` | `Coding`)**
  - **General Mode (`日常`)**: Built for writing, research, safe OS tasks, and everyday AI Q&A. Hides all developer clutter, ignores repository context, asks practical everyday boundary questions (`goal`, `audience`, `format`, `safety`, `tone`), and outputs clean, compact natural-language Markdown (**120–240 tokens**, zero XML tags).
  - **Coding Mode (`开发`)**: Scans your local repository structure (`.gitignore`-aware, zero secret leakage), clarifies engineering boundaries (`scope`, `compatibility`, `error_handling`, `tech_choice`, `acceptance`, `security`), and compiles ultra-terse structured XML (`<task>`, `<target_files>`, `<constraints>`, `<acceptance_criteria>`) tailored to Coding Agents.
- **Floating Orb + Frameless Spotlight Desktop App (`apps/desktop`, Tauri v2)**
  - Draggable `48×48` obsidian floating orb (remembers position across restarts and multi-monitor/DPI setups) paired with a frameless `640px` single-column Spotlight panel that remembers its last closed coordinates and adapts height smoothly.
  - **Stealth Text Grab (`Alt+Shift+O` / `Alt+Shift+0`)**: Grabs selected text from any app, backs up your clipboard first, and immediately restores it so your clipboard is never polluted.
  - **One-Click Write-Back (`Ctrl+Shift+Enter`)**: Copies the refined prompt, hides the floating pane, returns focus cleanly to your previous app (filtering out TersePrompt's own PID windows), and pastes it straight into the active input box.
- **Anti-Fluff Engine**: Hard-blocks roleplay filler (*"You are a senior expert with 20 years of experience..."*), unfilled `[TODO]` / `[请填写]` placeholders, conversational preamble/sign-off, and leaked XML tags in General mode—with automatic single-pass retry on violation.
- **One Core, Four Delivery Shells**: Desktop floating app (Tauri v2), pure static Web workbench (`apps/web`), STDIO MCP Server (`@terseprompt/mcp`), and CLI (`tprompt`).

---

## Visual Preview

> Place screenshots and recordings under `docs/assets/` before publishing your first release:
> - `docs/assets/spotlight-coding.png` — Frameless 640px Spotlight panel in Coding mode
> - `docs/assets/spotlight-general.png` — General mode natural-language refinement
> - `docs/assets/floating-orb-workflow.gif` — Stealth grab (`Alt+Shift+O`) → clarify → write-back (`Ctrl+Shift+Enter`)
> - `docs/assets/web-workbench.png` — Pure static dual-pane Web workbench (dark & light themes)

---

## Real Before / After Examples

### 1. General Mode (`日常`) — Everyday Safe Task

**Raw input:**
> `我想清理一下C盘，但是不想做高危操作`

**Stage 1 — Everyday boundary clarification (`ambiguityScore: 0.62`, `suggestedTargetFiles: []`):**
1. `(safety)` 你希望清理到什么程度？ → **A. 只做完全安全的：临时文件、回收站、系统自带磁盘清理、卸载不用的小软件** *(Recommended)*
2. `(format)` 你希望以什么形式呈现清理方案？ → **A. 分步骤操作指南（含每步预计释放空间与注意事项）** *(Recommended)*
3. `(goal)` 这次清理有没有具体目标？ → **A. 没有硬性目标，腾出一些空间、电脑更流畅即可** *(Recommended)*

**Stage 2 — Refined Natural-Language Prompt (~213 tokens, `Anti-Fluff PASS`, zero XML):**

```markdown
**目标**
给一份 Windows C 盘安全清理的分步骤指南，让普通用户能照着做；不追求极限释放，只要安全腾出空间、让电脑更流畅即可。

**要求与边界**
- 只做完全安全的操作：清理临时文件、清空回收站、使用系统自带磁盘清理、卸载不用的小软件。
- 不做高风险操作：不删除系统文件夹、Program Files、用户文档，不修改注册表，不使用来源不明的清理工具，不关闭系统服务。
- 每一步写清操作路径、具体点击位置、预计释放空间与注意事项；不同 Windows 版本菜单名称有差异时简要注明。

**输出格式**
按低风险、高收益排序输出编号步骤，每步包含：做什么、怎么做、预计释放、注意；最后附总预计释放空间和安全检查清单。
```

### 2. Coding Mode (`开发`) — Repository-Aware Engineering Task

**Raw input:**
> `给 CLI 加一个把最终结果自动复制到剪贴板的开关`

**Stage 1 — Engineering clarification (`ambiguityScore: 0.62`):**
1. `(tech_choice)` 剪贴板写入方案？ → **A. 在 `@terseprompt/cli` 新增 `clipboardy`（ESM 开箱即用）** *(Recommended)*
2. `(compatibility)` 参数命名与默认行为？ → **A. 默认关闭，显式传 `--copy` 开启** *(Recommended)*
3. `(error_handling)` 无剪贴板环境失败如何处理？ → **A. 静默降级：stderr 输出单行警告，stdout 与退出码 0 不变** *(Recommended)*

**Stage 2 — Refined XML Engineering Instruction (`Anti-Fluff PASS`):**

```xml
<task>为 @terseprompt/cli 增加剪贴板复制开关（默认关闭，传 `--copy` 开启），将最终输出结果写入系统剪贴板；复制不可用时向 stderr 输出单行警告并静默降级，stdout 与退出码 0 不变。</task>

<target_files>
- packages/cli/src/args.ts (参数解析)
- packages/cli/src/index.ts (复制与降级)
- packages/cli/package.json (新增 clipboardy)
- packages/cli/tests/args.test.ts (参数单测)
</target_files>

<constraints>
- 仅在 `@terseprompt/cli` 添加 `clipboardy` 依赖，直接使用 ESM 入口，不改 core/mcp。
- 仅复制最终结果主体，不复制进度日志与 stderr 输出。
- 同步更新 CLI help 文本说明新参数。
</constraints>

<acceptance_criteria>
- `packages/cli/tests/args.test.ts` 覆盖默认关闭与显式 `--copy` 解析分支。
- 剪贴板可用时正确写入；不可用时仅输出单行 stderr 警告且退出码为 0。
- `pnpm test`、`pnpm typecheck`、`pnpm build` 全部通过。
</acceptance_criteria>
```

---

## Quick Start

### Prerequisites

- **Node.js** `>= 20` and **pnpm** (`corepack enable`)
- **Rust** stable toolchain (only needed for building the Tauri v2 desktop app locally)

```bash
git clone https://github.com/3490421788-droid/TersePrompt.git
cd TersePrompt
pnpm install
pnpm -r build
```

### 1. Desktop App (`apps/desktop` — Floating Orb + Spotlight)

```bash
# Development mode (launches floating orb + frameless Spotlight + system tray)
pnpm desktop:dev

# Production installer bundle (output in apps/desktop/src-tauri/target/release/bundle)
pnpm desktop:build
```

**Desktop Shortcuts:**

| Shortcut | Action |
| :--- | :--- |
| `Alt + Shift + P` | Toggle Spotlight panel globally (focus or hide) |
| `Alt + Shift + O` / `Alt + Shift + 0` | Stealth-grab selected text from any app into Spotlight (preserves your clipboard) |
| `Ctrl + Enter` | Analyze request (or generate from selections in Stage 1) |
| `Ctrl + Shift + Enter` | Write refined prompt back and auto-paste into the previous active window |
| `Esc` | Hide Spotlight panel (floating orb stays docked on screen) |

### 2. Pure Static Web Workbench (`apps/web`)

```bash
# Local dev workbench (http://localhost:5173)
pnpm dev:web

# Static production build (apps/web/dist — deployable to GitHub Pages / Cloudflare Pages / Vercel)
pnpm build:web
```

- **Zero-Key Demo Mode**: Works immediately out of the box with 3 built-in Coding samples and 3 General samples.
- **BYOK Direct Connection**: Open **Settings** to configure DeepSeek, Gemini (OpenAI-compatible), OpenAI, OpenRouter, or local Ollama (`http://localhost:11434/v1`, no key required).

### 3. CLI (`tprompt`)

Copy `.env.example` to `.env` (or export `TERSEPROMPT_API_KEY`, `TERSEPROMPT_BASE_URL`, `TERSEPROMPT_MODEL` in your shell):

```bash
# Dry-run context scan & token estimate without calling an LLM
pnpm cli "给登录加个限流" --cwd ./ --dry-run

# Interactive coding-mode refinement (default)
pnpm cli "给登录加个限流" --cwd ./

# General everyday mode (skips workspace scanning, outputs clean Markdown)
pnpm cli "我想清理一下C盘，但是不想做高危操作" --mode general

# Auto-accept recommended clarification defaults (great for scripts)
pnpm cli "我想清理一下C盘，但是不想做高危操作" -m general --yes
```

### 4. MCP Server (`@terseprompt/mcp`)

Build once with `pnpm -r build`, then add the following entry to your MCP client configuration (replace `/ABSOLUTE/PATH/TO/TersePrompt` with your local clone path):

**Antigravity (`mcp_config.json`) / Claude Desktop (`claude_desktop_config.json`) / Codex JSON:**

```json
{
  "mcpServers": {
    "terseprompt": {
      "command": "node",
      "args": ["/ABSOLUTE/PATH/TO/TersePrompt/packages/mcp/dist/index.js"],
      "env": {
        "TERSEPROMPT_API_KEY": "sk-your-api-key",
        "TERSEPROMPT_BASE_URL": "https://api.openai.com/v1",
        "TERSEPROMPT_MODEL": "gpt-4o-mini"
      }
    }
  }
}
```

**Exposed MCP Tools:**
- `analyze_intent({ rawPrompt, mode?, workspacePath?, maxDepth?, maxFiles? })` — Assesses ambiguity and returns up to 3 structured clarification questions (`mode`: `"coding"` default or `"general"`).
- `refine_prompt({ rawPrompt, mode?, workspacePath?, clarifications?, maxDepth?, maxFiles? })` — Compiles the final terse XML (`coding`) or natural Markdown (`general`) prompt with token breakdown and Anti-Fluff status.

---

## Privacy & Security

- **Local-Only BYOK Storage**: API keys configured in Web or Desktop are stored strictly in local `localStorage` and sent directly from your machine to the model provider you choose. TersePrompt has **zero backend proxy or telemetry servers**.
- **Strict Repository Boundary**: Both TypeScript and Rust local workspace scanners strictly honor `.gitignore`, skip `node_modules`/`.git`/`dist`/lockfiles/binaries, and **hard-block sensitive files** (`.env*`, `*.pem`, `*.key`, `*.p12`, `id_rsa`, service-account JSONs) from both directory trees and `git status`/`git diff --stat` summaries. Your source code is never uploaded to any third-party service.
- **No Secret Bundling**: Local `.env` files are gitignored and never packaged into static Web assets or Tauri release installers.
- **Stealth Clipboard Handling**: Global grab (`Alt+Shift+O` / `Alt+Shift+0`) backs up your existing clipboard text and restores it immediately after reading the selection.

See [SECURITY.md](./SECURITY.md) for vulnerability reporting guidelines.

---

## Architecture

TersePrompt uses a **"One Core, Multiple Shells"** `pnpm` + TypeScript (ESM, strict) + Rust (Tauri v2) Monorepo:

| Package / App | Name | Role |
| :--- | :--- | :--- |
| `packages/core` | `@terseprompt/core` | Dual-mode (`coding` / `general`) refinement engine, Anti-Fluff validator, OpenAI-compatible `fetch` adapter, local workspace scanner, and zero-Node `@terseprompt/core/browser` export |
| `packages/mcp` | `@terseprompt/mcp` | STDIO MCP Server exposing `analyze_intent` & `refine_prompt` with short-TTL workspace caching |
| `packages/cli` | `@terseprompt/cli` | Local terminal CLI (`tprompt`) supporting `--mode coding\|general`, `--dry-run`, and `--yes` |
| `apps/web` | `@terseprompt/web` | Pure static React 19 + Vite 8 + Tailwind v4 workbench (dual-pane in browsers, code-split Spotlight & 3.5 kB Floating Orb in Tauri) |
| `apps/desktop` | `@terseprompt/desktop` | Tauri v2 desktop shell reusing `apps/web` with zero React duplication, system tray, PID-filtered focus tracking, global hotkeys, and native Rust `ignore` workspace scanning |

---

## Contributing & License

Contributions are welcome! See [CONTRIBUTING.md](./CONTRIBUTING.md) for local verification commands and architecture guidelines.

Licensed under the [MIT License](./LICENSE).
