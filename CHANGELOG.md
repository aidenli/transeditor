# Changelog

## [0.1.0] - 2026-12-23

### Added
- Bidirectional side-by-side translation workspace (`WebviewPanel`) with 16 built-in languages and instant swap.
- Automatic local language detection with zero-request copy when both sides match, and immediate translation when switching languages.
- Paragraph-level incremental LRU caching so only modified paragraphs are re-translated.
- Safe sentence/word/surrogate-pair chunking and batch translation with progressive UI updates (retaining existing target translations while pending).
- Sentence-level dual-pane highlight sync with pixel-accurate horizontal scroll alignment and customizable highlight color (native picker, `#RRGGBB` input, 5 light presets, theme-aware opacity).
- Multi-tab workspace persisted in VS Code `globalState` with isolated background translations per tab.
- Unified in-panel settings dialog for OpenAI-compatible LLM endpoints (`Base URL`, `SecretStorage` API Key, `Model` with live `/models` fetcher, `System Prompt`, connection health check, default `disableThinking`, debounce delay, batch char limit, and unlimited `concurrency = 0` default).
- Status bar button, command palette entry, and editor context menu (`Send Selection to Translator`).
