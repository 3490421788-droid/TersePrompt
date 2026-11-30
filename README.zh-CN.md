<div align="center">

<img src="./apps/web/public/favicon.svg" alt="TersePrompt Logo" width="64" height="64" />

# TersePrompt

**将模糊口语提纯为高信噪比指令——同时面向日常 AI 助手与 Coding Agent。**

[English](./README.md) | 简体中文

[![License: MIT](https://img.shields.io/badge/License-MIT-zinc.svg)](./LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-ESM%20Strict-3178C6.svg)](https://www.typescriptlang.org/)
[![Tauri v2](https://img.shields.io/badge/Tauri-v2-24C8DB.svg)](https://v2.tauri.app/)

</div>

---

**TersePrompt** 采用**「先澄清关键边界 → 再输出极简可执行指令」**的两段式引擎：当需求存在真实歧义时，最多提出 3 个带推荐默认项的精炼选择题；当指令已经足够明确时（`ambiguityScore < 0.55`），自动跳过反问直接提纯，杜绝角色扮演废话、占位符和低效返工。

## 核心特性

- **「日常 / 开发」双模式一键滑块切换**
  - **日常模式（`general`）**：专为写作、调研、安全系统操作与通用 AI 提问设计。彻底隐藏代码库和开发控件，不注入项目上下文，仅针对真实日常边界反问（`目标`、`受众`、`格式`、`安全`、`语气`），最终输出普通人一眼看懂的紧凑自然语言 Markdown（**120–240 tokens**，零 XML 标签）。
  - **开发模式（`coding`）**：结合本地仓库轻量目录树、技术栈与 Git 摘要，澄清高影响工程边界（`scope`、`compatibility`、`error_handling`、`tech_choice`、`acceptance`、`security`），编译为专为 Coding Agent 优化的无废话结构化 XML（`<task>`、`<target_files>`、`<constraints>`、`<acceptance_criteria>`）。
- **可拖动桌面悬浮球 + 无边框 Spotlight 浮窗（`apps/desktop`，Tauri v2）**
  - 常驻 `48×48` 黑曜石悬浮球（支持多屏与 100%–150% DPI 越界钳制、重启记住位置），单击弹出无边框 `640px` 单列 Spotlight 浮窗（记忆上次关闭位置并按内容平滑自适应高度）。
  - **无痕抓词（`Alt+Shift+O` / `Alt+Shift+0`）**：在任意应用选中文字即可抓进浮窗，自动备份并在抓取后立刻还原你原来的剪贴板。
  - **一键贴回原窗口（`Ctrl+Shift+Enter`）**：写入剪贴板、隐藏浮窗并精准把焦点交还给原窗口（Rust 侧按 PID 严格过滤自身悬浮球与主窗），自动粘贴到原输入框。
- **Anti-Fluff 去废话校验**：强制拦截「你是一位拥有 20 年经验的资深专家」类角色扮演废话、`[请填写]` / `[TODO]` 占位符、寒暄开场白以及日常模式下泄露的 XML 标签，违规自动重试纠偏。
- **一核多壳**：同一核心引擎同时驱动 Tauri v2 桌面端、纯静态 Web 工作台、STDIO MCP Server 与终端 CLI。

---

## 视觉预览

> 正式发版前可将截图与录屏放入 `docs/assets/` 目录并替换下方说明：
> - `docs/assets/spotlight-coding.png` — 开发模式 `640px` 无边框 Spotlight 浮窗
> - `docs/assets/spotlight-general.png` — 日常模式自然语言提纯视图
> - `docs/assets/floating-orb-workflow.gif` — 悬浮球 / 无痕抓词 → 澄清 → 一键贴回原窗口演示
> - `docs/assets/web-workbench.png` — 纯静态 Web 双栏工作台（深浅双主题）

---

## 真实前后对比示例

### 1. 日常模式（`general`）— 安全系统操作

**原始口语输入：**
> `我想清理一下C盘，但是不想做高危操作`

**Stage 1 — 日常安全边界反问（`ambiguityScore: 0.62`，`suggestedTargetFiles: []`）：**
1. `(安全)` 你希望清理到什么程度？ → **A. 只做完全安全的：临时文件、回收站、系统自带磁盘清理、卸载不用的小软件** *（推荐）*
2. `(格式)` 你希望以什么形式呈现清理方案？ → **A. 分步骤操作指南（含每步预计释放空间与注意事项）** *（推荐）*
3. `(目标)` 这次清理有没有具体目标？ → **A. 没有硬性目标，腾出一些空间、电脑更流畅即可** *（推荐）*

**Stage 2 — 最终自然语言指令（约 213 tokens，`Anti-Fluff PASS`，无 XML）：**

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

### 2. 开发模式（`coding`）— 本地仓库感知任务

**原始口语输入：**
> `给 CLI 加一个把最终结果自动复制到剪贴板的开关`

**Stage 1 — 工程边界澄清（`ambiguityScore: 0.62`）：**
1. `(tech_choice)` 剪贴板写入采用哪种方案？ → **A. 在 `@terseprompt/cli` 新增 `clipboardy`（ESM 开箱即用）** *（推荐）*
2. `(compatibility)` 参数命名与默认行为？ → **A. 默认关闭，显式传 `--copy` 开启** *（推荐）*
3. `(error_handling)` 无剪贴板环境复制失败如何处理？ → **A. 静默降级：stderr 输出单行警告，stdout 与退出码 0 不变** *（推荐）*

**Stage 2 — 极简 XML 工程指令（`Anti-Fluff PASS`）：**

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

## 快速开始

### 环境准备

- **Node.js** `>= 20` 与 **pnpm**（`corepack enable`）
- **Rust** 稳定版工具链（仅本地构建 Tauri v2 桌面端时需要）

```bash
git clone https://github.com/3490421788-droid/TersePrompt.git
cd TersePrompt
pnpm install
pnpm -r build
```

### 1. 桌面悬浮端（`apps/desktop` — 悬浮球 + Spotlight）

```bash
# 开发模式拉起悬浮球、无边框 Spotlight 浮窗与系统托盘
pnpm desktop:dev

# 打包发布版桌面安装包（产出至 apps/desktop/src-tauri/target/release/bundle）
pnpm desktop:build
```

**桌面端快捷键一览：**

| 快捷键 | 功能 |
| :--- | :--- |
| `Alt + Shift + P` | 全局唤起 / 隐藏 Spotlight 浮窗 |
| `Alt + Shift + O` / `Alt + Shift + 0` | 无痕抓取当前应用选中文本并填入浮窗（自动还原原剪贴板） |
| `Ctrl + Enter` | 分析需求（澄清态直接按当前选择生成） |
| `Ctrl + Shift + Enter` | 复制、隐藏浮窗并自动贴回上一个活动窗口 |
| `Esc` | 隐藏 Spotlight 浮窗（悬浮球留在桌面待命） |

### 2. 纯静态 Web 工作台（`apps/web`）

```bash
# 启动本地开发工作台（默认 http://localhost:5173）
pnpm dev:web

# 构建纯静态产物（apps/web/dist，零后端依赖，可直接部署至 GitHub Pages / Cloudflare Pages / Vercel）
pnpm build:web
```

- **免 Key Demo 模式**：打开即用，内置 3 个日常高频样例与 3 个开发样例，零配置体验完整流程。
- **BYOK 直连模型**：点击右上角「设置」选择预设（DeepSeek / Gemini / OpenAI / OpenRouter / 本地 Ollama）填入 Key 即可直连。

### 3. 本地终端 CLI（`tprompt`）

复制 `.env.example` 为 `.env` 或在终端导出 `TERSEPROMPT_API_KEY`、`TERSEPROMPT_BASE_URL`、`TERSEPROMPT_MODEL`：

```bash
# Dry-run：不调用模型，仅查看精简上下文快照与 Token 估算
pnpm cli "给登录加个限流" --cwd ./ --dry-run

# 开发模式交互式两段提纯（默认）
pnpm cli "给登录加个限流" --cwd ./

# 日常模式提纯（跳过本地目录扫描，输出自然语言 Markdown）
pnpm cli "我想清理一下C盘，但是不想做高危操作" --mode general

# 自动采纳推荐默认项（适合脚本调用）
pnpm cli "我想清理一下C盘，但是不想做高危操作" -m general --yes
```

### 4. MCP Server 接入（`@terseprompt/mcp`）

先运行 `pnpm -r build` 生成 `packages/mcp/dist/index.js`，再按客户端配置以下 JSON（将 `/ABSOLUTE/PATH/TO/TersePrompt` 替换为你的本地绝对路径）：

**Antigravity (`mcp_config.json`) / Claude Desktop (`claude_desktop_config.json`) / Codex JSON：**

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

**暴露的 MCP 工具：**
- `analyze_intent({ rawPrompt, mode?, workspacePath?, maxDepth?, maxFiles? })`：评估模糊度并返回最多 3 个澄清问题（`mode` 可选 `"coding"` 默认或 `"general"`）。
- `refine_prompt({ rawPrompt, mode?, workspacePath?, clarifications?, maxDepth?, maxFiles? })`：编译为极简 XML（开发模式）或自然语言 Markdown（日常模式），附带 Token 与 Anti-Fluff 校验状态。

---

## 隐私与安全声明

- **BYOK 仅存本地、直连模型接口**：在 Web 端与桌面端填写的 API Key 仅保存在本机 `localStorage`，请求直接发往你自己配置的模型接口，**不经过任何中转服务器，也不收集遥测数据**。
- **本地工作区严格过滤**：TypeScript 与 Rust 两端目录扫描器均严格遵守 `.gitignore`，自动跳过 `node_modules`、`.git`、`dist`、锁文件与二进制资源，并对 `.env*`、`*.pem`、`*.key`、`*.p12`、`id_rsa` 及服务账号凭证做**强拦截**（同时从 `git status` / `git diff --stat` 中剔除），源码永不上传第三方服务器。
- **不打包本地密钥**：本地 `.env` 已被 `.gitignore` 忽略，绝不会被打进 Web 静态产物或 Tauri 发布安装包。
- **无痕剪贴板保护**：全局抓词（`Alt+Shift+O` / `Alt+Shift+0`）会先备份原剪贴板文本，抓取完成后立刻还原。

安全漏洞反馈方式请见 [SECURITY.md](./SECURITY.md)。

---

## 架构概览

采用“一核多壳”的 `pnpm` + TypeScript (ESM, strict) + Rust (Tauri v2) Monorepo 结构：

| 包 / 应用 | 包名 | 职责 |
| :--- | :--- | :--- |
| `packages/core` | `@terseprompt/core` | 双模式（`coding` / `general`）精炼引擎、Anti-Fluff 校验、原生 `fetch` OpenAI-Compatible 适配器、本地仓库扫描器及零 Node 依赖的 `@terseprompt/core/browser` 入口 |
| `packages/mcp` | `@terseprompt/mcp` | STDIO MCP Server，暴露 `analyze_intent` 与 `refine_prompt` 工具（带短 TTL 上下文缓存） |
| `packages/cli` | `@terseprompt/cli` | 本地终端命令行工具（`tprompt`），支持 `--mode coding\|general`、`--dry-run` 与 `--yes` |
| `apps/web` | `@terseprompt/web` | React 19 + Vite 8 + Tailwind v4 纯静态工作台（浏览器为双栏工作台；Tauri 下按需懒加载 Spotlight 浮窗与仅 ~3.5 kB 的独立悬浮球分包） |
| `apps/desktop` | `@terseprompt/desktop` | Tauri v2 桌面壳，零复制复用 `apps/web`，提供系统托盘、PID 过滤前台追踪、全局快捷键及 Rust `ignore` 原生高速扫描 |

---

## 参与贡献与开源协议

欢迎提交 Issue 与 PR，本地验证命令与开发约定请见 [CONTRIBUTING.md](./CONTRIBUTING.md)。

本项目基于 [MIT License](./LICENSE) 开源。
