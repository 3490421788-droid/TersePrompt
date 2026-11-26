# TersePrompt

**Context-aware prompt refinement engine for Coding Agents.**

TersePrompt 将开发者模糊的口语需求与本地代码库的轻量结构上下文结合，通过「先反问澄清关键工程边界 → 再输出极简 XML 工程指令」的两段式流程，减少 Coding Agent 盲目全仓搜索和多轮返工，实质性降低 Token 消耗。

---

## Architecture (Phase 1 – Phase 3)

采用“一核多壳”的 `pnpm` + TypeScript (ESM, strict) + Rust (Tauri v2) Monorepo 结构：

| Package / App | Name | 职责 |
| :--- | :--- | :--- |
| `packages/core` | `@terseprompt/core` | 轻量本地上下文扫描器（独立隔离在 `context/scanner.ts`）、两段式精炼引擎、Anti-Fluff 校验与原生 `fetch` OpenAI-Compatible 适配器；同时导出零 Node 依赖的 `@terseprompt/core/browser` 供 Web / Tauri 端直接复用 |
| `packages/mcp` | `@terseprompt/mcp` | 基于 `@modelcontextprotocol/sdk` 的 STDIO MCP Server，暴露 `analyze_intent` 与 `refine_prompt` 两个工具（带短 TTL 上下文缓存） |
| `packages/cli` | `@terseprompt/cli` (`tprompt`) | 本地终端调试工具，支持完整交互式澄清链路与 `--dry-run` 上下文快照/Token 估算模式 |
| `apps/web` | `@terseprompt/web` | 基于 React + Vite + Tailwind CSS 的纯静态 Web 工作台（默认黑曜石深色、支持浅色切换、50/50 可拖拽双栏、免 Key 交互式 Demo、BYOK 本地配置、浏览器本地文件夹内存扫描），平台能力收敛在 `src/platform/adapter.ts` |
| `apps/desktop` | `@terseprompt/desktop` | 基于 **Tauri v2** 的轻量桌面悬浮插件壳，零重复直接复用 `apps/web`，提供系统托盘常驻、全局热键（`Alt+Shift+P` / `Alt+Shift+O`）、剪贴板无痕抓词与一键贴回原窗口、以及 Rust 原生高速 `.gitignore` 本地工作区扫描 |

---

## Quick Start

### 1. 安装与构建

```bash
pnpm install
pnpm -r build
```

### 2. 运行测试与 MCP 冒烟验证

```bash
pnpm test
pnpm run test:mcp-smoke
```

### 3. 配置模型环境变量

复制 `.env.example` 中的变量到你的 Shell 或 MCP 配置中（兼容 OpenAI、Gemini OpenAI 接口、DeepSeek、OpenRouter 及本地 Ollama）：

```bash
# OpenAI / OpenRouter / DeepSeek / Gemini OpenAI-compatible
export TERSEPROMPT_API_KEY="sk-..."
export TERSEPROMPT_BASE_URL="https://api.openai.com/v1"
export TERSEPROMPT_MODEL="gpt-4o-mini"

# 本地 Ollama（localhost 无需 API Key）
# export TERSEPROMPT_BASE_URL="http://localhost:11434/v1"
# export TERSEPROMPT_MODEL="qwen2.5-coder:7b"
```

### 4. 使用 CLI 本地调试

```bash
# Dry-run：不调用 LLM，仅输出精简上下文快照与 Token 估算
pnpm cli "给登录加个限流" --cwd ./ --dry-run

# 交互式两段精炼（扫描上下文 -> 回答最多 3 个澄清问题 -> 输出极简 XML 指令）
pnpm cli "给登录加个限流" --cwd ./

# 自动采纳推荐默认值（适合脚本调用）
pnpm cli "给登录加个限流" --cwd ./ --yes
```

### 5. 启动纯静态 Web 体验版 (`apps/web`)

```bash
# 启动本地开发工作台（默认 http://localhost:5173）
pnpm dev:web

# 构建纯静态产物（输出至 apps/web/dist，零后端依赖）
pnpm build:web
```

- **免 Key 体验**：打开即工作台，点击内置的 3 个样例即可体验完整“反问澄清 → 精炼 XML → 一键复制”流程。
- **BYOK 直连**：点击右上角“模型设置”选择预设（DeepSeek / Gemini / OpenAI / OpenRouter / 本地 Ollama）并填入 API Key（仅存当前浏览器 `localStorage`，直连模型接口）。
- **本地上下文**：支持直接粘贴 `tprompt --dry-run` 摘要，或在浏览器选择本地项目目录（纯内存提取目录树与依赖清单，自动过滤 `node_modules`/`.git`/`dist`/`.env*`，绝不上传文件）。

### 6. 启动桌面悬浮插件 (`apps/desktop`, Tauri v2)

```bash
# 开发模式拉起置顶悬浮窗与系统托盘（自动复用 apps/web）
pnpm desktop:dev

# 打包发布版桌面安装包（产出至 apps/desktop/src-tauri/target/release/bundle）
pnpm desktop:build
```

- **全局快捷键**：
  - `Alt + Shift + P`：全局唤起 / 隐藏浮窗（若已聚焦则隐藏）
  - `Alt + Shift + O`：无痕抓取当前活动窗口选中的文本并唤起浮窗（自动备份并还原原剪贴板文本）
  - `Ctrl + Shift + Enter`：一键将精炼 XML 贴回上一个活动窗口（失败时安全保留在剪贴板）
  - `Esc` / 关闭按钮：隐藏至系统托盘（托盘左键切换显示/隐藏，右键支持置顶切换与退出）
- **原生工作区扫描**：在桌面端点击「选择目录」调用系统原生选择器，通过 Rust `ignore` crate 毫秒级提取 `.gitignore` 过滤后的项目树、技术栈与 Git 摘要，并缓存最近 5 个工作区支持一键切换与刷新。

---

## MCP Server 接入配置

先执行 `pnpm -r build` 生成 `packages/mcp/dist/index.js`，然后按客户端配置以下 JSON（将 `/ABSOLUTE/PATH/TO/TersePrompt` 替换为你的本地绝对路径）。

### Antigravity (`mcp_config.json`)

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

### Claude Desktop (`claude_desktop_config.json`)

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

### Codex (`~/.codex/config.toml` 或 MCP JSON 导入)

若通过支持 JSON 的 MCP 配置导入（如 Codex IDE 扩展）：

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

或写入 Codex CLI `~/.codex/config.toml`：

```toml
[mcp_servers.terseprompt]
command = "node"
args = ["/ABSOLUTE/PATH/TO/TersePrompt/packages/mcp/dist/index.js"]

[mcp_servers.terseprompt.env]
TERSEPROMPT_API_KEY = "sk-your-api-key"
TERSEPROMPT_BASE_URL = "https://api.openai.com/v1"
TERSEPROMPT_MODEL = "gpt-4o-mini"
```

---

## MCP Tools 说明

1. **`analyze_intent`**
   - 输入：`rawPrompt`（必填）、`workspacePath`（可选）、`maxDepth`（可选）、`maxFiles`（可选）
   - 输出：模糊度评估、真实候选文件路径与最多 3 个带选项和推荐默认值的澄清问题（信息已充分时直接返回 `needsClarification: false`）。
2. **`refine_prompt`**
   - 输入：`rawPrompt`（必填）、`workspacePath`（可选）、`clarifications`（可选键值问答映射）、`maxDepth`（可选）、`maxFiles`（可选）
   - 输出：无角色扮演废话、无方括号占位符的结构化 XML 工程指令（`<task>`、`<target_files>`、`<constraints>`、`<acceptance_criteria>`）以及上下文与 Token 摘要。

---

## Security & Context Boundaries

- 严格遵守根目录与子目录 `.gitignore` 规则。
- 默认排除 `node_modules`、`.git`、`dist`、锁文件与二进制资源。
- 内置敏感文件强拦截（优先级高于 `.gitignore`）：`.env*`、`*.pem`、`*.key`、`*.p12`、`id_rsa`、服务账号凭证等永不进入目录树，且会自动从 `git status` / `git diff --stat` 输出中剔除。
