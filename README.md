# TransEditor

A lightweight, bidirectional real-time translation workspace inside VS Code powered by any OpenAI-compatible Large Language Model (BYOK).

[English](#features) · [中文说明](#中文说明)

---

## Features

- **Bidirectional Side-by-Side Editing**: Edit either the left or right pane; the opposite pane translates automatically with configurable debounce (`1000ms` default) and IME composition safety. Press `Ctrl+Enter` / `Cmd+Enter` to translate immediately.
- **Auto Language Detection & Same-Language Copy**: Zero-dependency local detection for 16 languages. If both sides match, TransEditor copies directly with zero API calls; switch either language dropdown to translate immediately.
- **Incremental Paragraph Caching**: Splits documents by paragraph and caches translations in an in-memory LRU cache keyed by endpoint, model, prompt, and languages. Editing one paragraph only translates that paragraph.
- **Automatic Chunking & Unlimited Concurrency**: Oversized documents are split safely along sentence, word, and UTF-16 surrogate-pair boundaries, batched automatically, and dispatched concurrently (`concurrency = 0` means unlimited by default) while preserving existing translations on the target side during updates.
- **Sentence Highlight Sync & Horizontal Scroll Alignment**: Click or navigate to any sentence in either pane to highlight the corresponding sentence(s) on the other side and smoothly align them to the same vertical viewport position. Customize the highlight color with a native color picker, `#RRGGBB` input, or light presets.
- **Multi-Tab Workspace**: Maintain up to 20 persisted translation tabs with isolated background translation tasks.
- **Unified Settings Dialog & Live Diagnostics**: Configure `Base URL`, `API Key` (encrypted in VS Code `SecretStorage`, never written to `settings.json`), `Model` (with one-click **Fetch Models**), `System Prompt`, **Disable Thinking** (enabled by default with HTTP 400 fallback), and run a live **Test Connection** check before saving.

## Supported Languages

Simplified Chinese (`zh-Hans`), Traditional Chinese (`zh-Hant`), English (`en`), Japanese (`ja`), Korean (`ko`), French (`fr`), German (`de`), Spanish (`es`), Russian (`ru`), Portuguese (`pt`), Italian (`it`), Arabic (`ar`), Vietnamese (`vi`), Thai (`th`), Indonesian (`id`), Dutch (`nl`).

## Quick Start

1. Click **`TransEditor`** in the bottom-right status bar, or run `TransEditor: Open Translator` from the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`).
2. Click **`设置` (Settings)** in the top bar.
3. Enter your OpenAI-compatible **Base URL** (e.g. `https://api.openai.com/v1`, DeepSeek, OpenRouter, Ollama, or a local gateway), **API Key**, and **Model** (or click **拉取模型 / Fetch Models**).
4. Click **测试连接 (Test Connection)** to verify, then click **保存 (Save)**.
5. You can also select any text in an editor and choose **`TransEditor: Send Selection to Translator`** from the context menu.

## Extension Settings

| Setting | Default | Description |
| :--- | :--- | :--- |
| `transeditor.llm.baseUrl` | `"https://api.openai.com/v1"` | Base URL of your OpenAI-compatible chat completions API |
| `transeditor.llm.model` | `"gpt-4o-mini"` | Model ID sent to the API |
| `transeditor.llm.systemPrompt` | Built-in precise prompt | System prompt controlling translation style |
| `transeditor.llm.disableThinking` | `true` | Send disable-thinking parameters to compatible reasoning models (auto-falls back on HTTP 400) |
| `transeditor.llm.maxCharsPerBatch` | `3000` | Maximum characters per translation batch (`500`–`12000`) |
| `transeditor.debounceMs` | `1000` | Wait time after typing stops before translating (`300`–`5000` ms) |
| `transeditor.concurrency` | `0` | Maximum concurrent batches (`0` = unlimited, up to `50`) |
| `transeditor.ui.highlightColor` | `"#FDE68A"` | Sentence sync highlight color in `#RRGGBB` format |

> Your LLM API Key is stored securely via VS Code `SecretStorage` rather than plaintext `settings.json`.

---

## 中文说明

**TransEditor** 是一款轻量、零第三方运行时依赖的 VS Code 双向实时翻译插件，支持接入任意 OpenAI 兼容大语言模型（OpenAI、DeepSeek、通义、OpenRouter、Ollama 或本地网关）。

### 核心特性
- **左右无主次边改边译**：任一侧修改文本，对侧自动防抖翻译（默认 `1000ms`，屏蔽输入法未上屏状态，`Ctrl+Enter` 立即翻译）；每栏提供一键复制与清空，中间 `⇄` 互换语言与文本。
- **自动检测语言 + 同语纯复制**：内置 16 国语言本地零消耗检测；左右语言一致时不调大模型直接纯复制，切换任一侧语言后立即翻译。
- **段落级增量缓存 & 超长自动分批**：只翻译发生变化的段落；超长文本按句界与 UTF-16 安全边界自动分批并支持不限并发（默认 `0`）；翻译进行中保留对侧旧译文并展示目标侧加载动效。
- **句子联动高亮 + 同水平滚动**：点击或键盘定位任意句子，双侧联动高亮对应句子并将对侧平滑滚动到同一水平位置；内置浅暖黄 `#FDE68A` 默认配色及系统色盘 / `#XXXXXX` 自定义。
- **多 Tab 持久化记录**：支持最多 20 个独立标签页，后台翻译按 Tab 隔离互不串台，重启 VS Code 自动恢复。
- **统一配置弹窗**：同屏配置接口地址、加密 API Key（`SecretStorage`）、一键拉取模型列表、测试连接、默认关闭思考、防抖与并发参数。

## License

[MIT](LICENSE) © 2026 aidenli
