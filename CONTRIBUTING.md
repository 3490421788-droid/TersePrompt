# Contributing to TersePrompt

Thanks for your interest in contributing to **TersePrompt**! We keep contributions focused, well-tested, and respectful of the "one core, multiple shells" architecture.

## Prerequisites

- **Node.js** `>= 20`
- **pnpm** `11.x` (via Corepack: `corepack enable`)
- **Rust** stable toolchain + platform prerequisites (only required if modifying `apps/desktop/src-tauri`):
  - Windows: Visual Studio Build Tools (Desktop development with C++ + Windows 10/11 SDK) & WebView2
  - macOS: Xcode Command Line Tools

## Local Development

```bash
# Install workspace dependencies
pnpm install

# Build all TypeScript packages (core, cli, mcp, web)
pnpm -r build

# Start pure static Web workbench (http://localhost:5173)
pnpm dev:web

# Start Tauri v2 desktop floating orb + Spotlight panel
pnpm desktop:dev
```

## Verification Before Opening a PR

Run all checks locally before submitting changes:

```bash
# Typecheck all TypeScript packages
pnpm -r typecheck

# Run full Vitest suite
pnpm test

# Verify pure static Web bundle
pnpm --filter @terseprompt/web build

# Verify MCP STDIO handshake & tool schemas
pnpm run test:mcp-smoke
```

If you touched Rust files under `apps/desktop/src-tauri`:

```bash
cd apps/desktop/src-tauri
cargo fmt --check
cargo clippy --all-targets -- -D warnings
cargo test
```

## Architecture Guidelines

- Keep `@terseprompt/core/browser` 100% free of Node.js built-ins so `apps/web` stays deployable as a pure static site.
- Never statically import Tauri-only APIs in `apps/web`; isolate runtime bridges inside `apps/web/src/platform/adapter.ts`.
- Never commit `.env` files, real API keys, or local build artifacts.
- Keep `coding` mode's tuned prompt templates, `ambiguityScore < 0.55` gate, and existing unit tests green.
