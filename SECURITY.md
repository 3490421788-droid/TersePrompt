# Security Policy

## Reporting a Vulnerability

If you discover a security vulnerability in **TersePrompt** (for example, sensitive file leakage in the local workspace scanner, clipboard handling flaws, or credential exposure), please **do not** open a public issue with exploit details.

Instead, report it privately via **GitHub Security Advisories**:

- Open the repository's **Security → Advisories → Report a vulnerability** page:
  `https://github.com/3490421788-droid/TersePrompt/security/advisories/new`

Please include:
- Affected component (`@terseprompt/core`, `@terseprompt/cli`, `@terseprompt/mcp`, `@terseprompt/web`, or `@terseprompt/desktop`)
- Reproduction steps or minimal proof of concept
- Potential impact and suggested fix (if any)

We will acknowledge reports within 72 hours and coordinate a fix before public disclosure.

## Security & Privacy Model

- **BYOK Local-Only Keys**: API keys entered in the Web or Desktop UI are stored strictly in local `localStorage` and sent directly to the OpenAI-compatible endpoint you configure—never through any TersePrompt relay server.
- **No Secret Bundling**: Local `.env` files are excluded from Git and never bundled into Web static builds or Tauri installers.
- **Strict Scanner Filtering**: Both the TypeScript (`packages/core`) and Rust (`apps/desktop`) workspace scanners honor `.gitignore` and hard-block sensitive files (`.env*`, `*.pem`, `*.key`, `*.p12`, `id_rsa`, credential files), scrubbing sensitive paths from `git status` / `git diff --stat` summaries as well.
- **Stealth Clipboard Restore**: Global text grab (`Alt+Shift+O` / `Alt+Shift+0`) backs up and immediately restores your original clipboard text.
