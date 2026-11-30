## Summary
Briefly describe what this PR changes and why.

## Changes
- ...

## Verification Checklist
- [ ] `pnpm -r typecheck` passed
- [ ] `pnpm test` passed
- [ ] `pnpm --filter @terseprompt/web build` passed
- [ ] `pnpm run test:mcp-smoke` passed
- [ ] If Rust changed: `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`, and `cargo test` passed
- [ ] Confirmed no `.env`, API keys, or local paths are included in the diff
