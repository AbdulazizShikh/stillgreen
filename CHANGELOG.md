# Changelog

## 0.1.1 - 2026-12-14

- Submodules and nested repositories are part of the fingerprint, instead of making every check `unknown`.
- Fixed: on Windows, parallel runs of the same check could fail with exit code 125.
- `init --claude --local` adds a hook that starts Node directly, which avoids the slow npm launcher on Windows.

## 0.1.0 - 2026-12-14

- First version: `run`, `status`, `init` and the agent hook.
