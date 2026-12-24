# Knowledge: toolchain

<!-- Managed by scripts/memory/mem.py (knowledge add/remove, prune). One verified fact per line. -->

- [K-a550b1] System python3 is /usr/bin/python3 3.9.6; Agent OS scripts must stay stdlib-only and 3.9-compatible (run them with python3 -I). — source: command -v python3; python3 --version (2026-12-22) (verified 2026-12-22)
- [K-a00a51] The claude CLI is not on PATH; the bundled binary lives in the VS Code extension (anthropic.claude-code-<version>-darwin-arm64/resources/native-binary/claude); bot-adapter/runner.py finds it or uses AGENT_OS_CLAUDE_BIN. — source: command -v claude (not found); ls of the extension binary, version 2.1.353 (verified 2026-12-22)
