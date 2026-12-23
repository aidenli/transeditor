import { randomBytes } from 'node:crypto';
import type { Webview } from 'vscode';
import { isValidHexColor, normalizeHexColor } from '../highlightColor';
import { findAlignedSentences, splitParagraphSentences } from '../translator/sentenceAlign';
import { LANGUAGES } from '../translator/types';

export function renderWebviewHtml(webview: Webview): string {
  const nonce = randomBytes(16).toString('base64');
  const languageOptions = LANGUAGES.map(
    (language) => `<option value="${language.code}">${language.label}</option>`,
  ).join('');
  // Inline pure helpers so the webview and extension share one implementation.
  const sharedScript = [
    splitParagraphSentences,
    findAlignedSentences,
    isValidHexColor,
    normalizeHexColor,
  ]
    .map((fn) => fn.toString())
    .join('\n');

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource}; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}';">
  <title>TransEditor</title>
  <style nonce="${nonce}">
    * { box-sizing: border-box; }
    html, body { height: 100%; margin: 0; padding: 0; }
    body {
      display: flex;
      flex-direction: column;
      overflow: hidden;
      color: var(--vscode-foreground, var(--vscode-editor-foreground, #cccccc));
      background: var(--vscode-editor-background, #1e1e1e);
      font-family: var(--vscode-font-family, sans-serif);
      font-size: var(--vscode-font-size, 13px);
    }
    [hidden] { display: none !important; }
    .visually-hidden {
      position: absolute;
      width: 1px;
      height: 1px;
      margin: -1px;
      padding: 0;
      overflow: hidden;
      clip-path: inset(50%);
      white-space: nowrap;
      border: 0;
    }
    .topbar {
      flex: 0 0 auto;
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
      padding: 6px 10px;
      border-bottom: 1px solid var(--vscode-panel-border, var(--vscode-widget-border, #3c3c3c));
      background: var(--vscode-editorGroupHeader-tabsBackground, var(--vscode-sideBar-background, transparent));
    }
    .brand {
      font-weight: 600;
      letter-spacing: 0.02em;
      white-space: nowrap;
    }
    .chip {
      font-size: 11px;
      padding: 2px 7px;
      border-radius: 10px;
      white-space: nowrap;
      color: var(--vscode-descriptionForeground, #9d9d9d);
      border: 1px solid var(--vscode-panel-border, var(--vscode-widget-border, #3c3c3c));
    }
    .chip-warning {
      color: var(--vscode-editorWarning-foreground, #cca700);
      border-color: var(--vscode-editorWarning-foreground, #cca700);
    }
    .control {
      font-family: inherit;
      font-size: 12px;
      padding: 3px 6px;
      border-radius: 3px;
      max-width: 100%;
      color: var(--vscode-dropdown-foreground, var(--vscode-input-foreground, inherit));
      background: var(--vscode-dropdown-background, var(--vscode-input-background, transparent));
      border: 1px solid var(--vscode-dropdown-border, var(--vscode-input-border, transparent));
    }
    .btn {
      font-family: inherit;
      font-size: 12px;
      line-height: 1.4;
      padding: 3px 9px;
      border-radius: 3px;
      cursor: pointer;
      white-space: nowrap;
      color: var(--vscode-button-secondaryForeground, var(--vscode-button-foreground, #ffffff));
      background: var(--vscode-button-secondaryBackground, var(--vscode-button-background, #0e639c));
      border: 1px solid var(--vscode-button-border, transparent);
    }
    .btn:hover {
      background: var(--vscode-button-secondaryHoverBackground, var(--vscode-button-hoverBackground, #1177bb));
    }
    .btn:active { opacity: 0.85; }
    .btn-small { padding: 2px 7px; font-size: 11px; }
    .control:focus-visible, .btn:focus-visible, .swap-btn:focus-visible {
      outline: 1px solid var(--vscode-focusBorder, #007fd4);
      outline-offset: -1px;
    }
    .status {
      flex: 1 1 160px;
      display: flex;
      align-items: center;
      gap: 6px;
      min-width: 0;
      font-size: 12px;
      color: var(--vscode-descriptionForeground, #9d9d9d);
    }
    .status-dot {
      flex: 0 0 auto;
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--vscode-descriptionForeground, #9d9d9d);
    }
    .status-dot.status-idle { background: var(--vscode-testing-iconPassed, #73c991); }
    .status-dot.status-waiting { background: var(--vscode-editorWarning-foreground, #cca700); }
    .status-dot.status-translating {
      width: 11px;
      height: 11px;
      background: transparent;
      border: 2px solid var(--vscode-progressBar-background, #0e70c0);
      border-top-color: transparent;
      animation: spin 0.9s linear infinite;
    }
    .status-dot.status-error { background: var(--vscode-errorForeground, #f48771); }
    @keyframes spin { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) {
      .status-dot.status-translating {
        animation: none;
        border-top-color: var(--vscode-progressBar-background, #0e70c0);
      }
    }
    .status-text {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .status-text.is-error { color: var(--vscode-errorForeground, #f48771); }
    .workspace {
      flex: 1 1 auto;
      min-height: 0;
      display: grid;
      grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
      gap: 6px;
      padding: 8px 10px 10px;
    }
    .pane {
      position: relative;
      display: flex;
      flex-direction: column;
      min-width: 0;
      min-height: 0;
      overflow: hidden;
      border: 1px solid var(--vscode-panel-border, var(--vscode-widget-border, #3c3c3c));
      border-radius: 6px;
      background: var(--vscode-input-background, var(--vscode-editor-background, transparent));
    }
    .pane-progress {
      display: none;
      position: relative;
      height: 2px;
      overflow: hidden;
    }
    .pane.is-loading .pane-progress { display: block; }
    .pane-progress::after {
      content: '';
      position: absolute;
      top: 0;
      bottom: 0;
      left: 0;
      width: 40%;
      background: var(--vscode-progressBar-background, #0e70c0);
      animation: pane-progress-slide 1.2s ease-in-out infinite;
    }
    @keyframes pane-progress-slide {
      0% { transform: translateX(-100%); }
      100% { transform: translateX(350%); }
    }
    .pane-loading {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      font-size: 11px;
      white-space: nowrap;
      color: var(--vscode-descriptionForeground, #9d9d9d);
    }
    .spinner {
      display: inline-block;
      flex: 0 0 auto;
      width: 11px;
      height: 11px;
      border-radius: 50%;
      border: 2px solid var(--vscode-descriptionForeground, #9d9d9d);
      border-top-color: transparent;
      animation: spin 0.9s linear infinite;
    }
    .pane:focus-within { border-color: var(--vscode-focusBorder, #007fd4); }
    .pane-header {
      flex: 0 0 auto;
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 6px;
      padding: 6px 8px;
      border-bottom: 1px solid var(--vscode-panel-border, var(--vscode-widget-border, #3c3c3c));
      background: var(--vscode-editorGroupHeader-tabsBackground, var(--vscode-sideBar-background, transparent));
    }
    .pane-header .control { flex: 0 1 auto; min-width: 96px; }
    .stats {
      margin-right: auto;
      font-size: 11px;
      white-space: nowrap;
      color: var(--vscode-descriptionForeground, #9d9d9d);
      font-variant-numeric: tabular-nums;
    }
    .editor-wrap {
      position: relative;
      flex: 1 1 auto;
      min-height: 0;
      overflow: hidden;
    }
    .editor,
    .editor-backdrop {
      box-sizing: border-box;
      margin: 0;
      padding: 10px 12px;
      border: 0;
      font-family: var(--vscode-editor-font-family, var(--vscode-font-family, monospace));
      font-size: var(--vscode-editor-font-size, 13px);
      line-height: 1.6;
      tab-size: 4;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      word-break: normal;
    }
    .editor-backdrop {
      position: absolute;
      inset: 0;
      z-index: 0;
      pointer-events: none;
      overflow: hidden;
      color: transparent;
      background: transparent;
    }
    .editor {
      position: relative;
      z-index: 1;
      display: block;
      width: 100%;
      height: 100%;
      min-height: 0;
      outline: none;
      resize: none;
      overflow-y: auto;
      scrollbar-gutter: stable;
      background: transparent;
      color: var(--vscode-input-foreground, var(--vscode-editor-foreground, inherit));
      caret-color: var(--vscode-editorCursor-foreground, currentColor);
      transition: opacity 0.15s ease;
    }
    .pane.is-loading .editor { opacity: 0.72; }
    .editor::placeholder {
      color: var(--vscode-input-placeholderForeground, var(--vscode-descriptionForeground, #9d9d9d));
      opacity: 1;
    }
    .editor::selection { background: var(--vscode-editor-selectionBackground, #264f78); }
    .hl-sentence {
      color: inherit;
      border-radius: 3px;
      box-decoration-break: clone;
      -webkit-box-decoration-break: clone;
      background-color: rgba(var(--hl-rgb, 253, 230, 138), 0.28);
    }
    body.vscode-light .hl-sentence {
      background-color: rgba(var(--hl-rgb, 253, 230, 138), 0.55);
    }
    .divider {
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .swap-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 30px;
      height: 30px;
      padding: 0;
      border-radius: 50%;
      font-size: 15px;
      line-height: 1;
      cursor: pointer;
      color: var(--vscode-button-secondaryForeground, var(--vscode-button-foreground, #ffffff));
      background: var(--vscode-button-secondaryBackground, var(--vscode-button-background, #0e639c));
      border: 1px solid var(--vscode-button-border, transparent);
    }
    .swap-btn:hover {
      background: var(--vscode-button-secondaryHoverBackground, var(--vscode-button-hoverBackground, #1177bb));
    }
    .chip-button {
      font-family: inherit;
      background: transparent;
      cursor: pointer;
    }
    .chip-button:hover { border-color: var(--vscode-focusBorder, #007fd4); }
    .chip-button:focus-visible {
      outline: 1px solid var(--vscode-focusBorder, #007fd4);
      outline-offset: 1px;
    }
    .btn-primary {
      color: var(--vscode-button-foreground, #ffffff);
      background: var(--vscode-button-background, #0e639c);
    }
    .btn-primary:hover { background: var(--vscode-button-hoverBackground, #1177bb); }
    .settings-dialog {
      margin: auto;
      width: min(560px, calc(100vw - 32px));
      max-width: calc(100vw - 32px);
      max-height: calc(100vh - 32px);
      padding: 0;
      border: 1px solid var(--vscode-panel-border, var(--vscode-widget-border, #3c3c3c));
      border-radius: 8px;
      color: var(--vscode-foreground, var(--vscode-editor-foreground, #cccccc));
      background: var(--vscode-editorWidget-background, var(--vscode-editor-background, #252526));
      box-shadow: 0 8px 28px rgba(0, 0, 0, 0.4);
    }
    .settings-dialog::backdrop { background: rgba(0, 0, 0, 0.45); }
    .settings-form {
      display: flex;
      flex-direction: column;
      gap: 10px;
      max-height: calc(100vh - 34px);
      padding: 14px 16px;
      overflow-y: auto;
    }
    .settings-title {
      margin: 0;
      font-size: 14px;
      font-weight: 600;
    }
    .field {
      display: flex;
      flex-direction: column;
      gap: 4px;
      min-width: 0;
    }
    .field label {
      font-size: 12px;
      color: var(--vscode-descriptionForeground, #9d9d9d);
    }
    .text-input {
      width: 100%;
      padding: 5px 7px;
      border-radius: 3px;
      font-family: var(--vscode-font-family, sans-serif);
      font-size: 12px;
      color: var(--vscode-input-foreground, inherit);
      background: var(--vscode-input-background, transparent);
      border: 1px solid var(--vscode-input-border, var(--vscode-panel-border, #3c3c3c));
    }
    textarea.text-input {
      resize: vertical;
      font-family: var(--vscode-editor-font-family, var(--vscode-font-family, monospace));
      line-height: 1.5;
    }
    .text-input:focus-visible {
      outline: 1px solid var(--vscode-focusBorder, #007fd4);
      outline-offset: -1px;
    }
    .text-input::placeholder {
      color: var(--vscode-input-placeholderForeground, var(--vscode-descriptionForeground, #9d9d9d));
      opacity: 1;
    }
    .key-row { display: flex; gap: 6px; }
    .key-row .text-input { flex: 1 1 auto; min-width: 0; }
    .hint {
      margin: 0;
      font-size: 11px;
      color: var(--vscode-descriptionForeground, #9d9d9d);
    }
    .checkbox-label {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      cursor: pointer;
      color: var(--vscode-foreground, var(--vscode-editor-foreground, #cccccc));
    }
    .checkbox-label input[type="checkbox"] {
      margin: 0;
      accent-color: var(--vscode-button-background, #0e639c);
    }
    .color-row {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .color-picker {
      width: 32px;
      height: 26px;
      padding: 0;
      border: 1px solid var(--vscode-input-border, var(--vscode-panel-border, #3c3c3c));
      border-radius: 3px;
      background: transparent;
      cursor: pointer;
    }
    .color-row .color-text {
      flex: 1 1 110px;
      min-width: 96px;
      width: auto;
    }
    .color-presets {
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    .color-preset {
      width: 19px;
      height: 19px;
      padding: 0;
      border-radius: 50%;
      border: 1px solid var(--vscode-panel-border, var(--vscode-widget-border, #3c3c3c));
      cursor: pointer;
    }
    .color-preset:focus-visible {
      outline: 1px solid var(--vscode-focusBorder, #007fd4);
      outline-offset: 1px;
    }
    .field-error {
      margin: 0;
      font-size: 11px;
      color: var(--vscode-errorForeground, #f48771);
    }
    .highlight-preview {
      padding: 4px 6px;
      border-radius: 3px;
      background: var(--vscode-input-background, transparent);
      font-size: 12px;
    }
    .field-row {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 8px;
    }
    .dialog-footer {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
      margin-top: 2px;
    }
    .test-area {
      flex: 1 1 180px;
      min-width: 0;
      display: flex;
      align-items: center;
      flex-wrap: wrap;
      gap: 8px;
    }
    .test-status {
      flex: 1 1 120px;
      min-width: 0;
      font-size: 12px;
      overflow-wrap: anywhere;
      color: var(--vscode-descriptionForeground, #9d9d9d);
    }
    .test-status.ok { color: var(--vscode-testing-iconPassed, #73c991); }
    .test-status.error { color: var(--vscode-errorForeground, #f48771); }
    .dialog-actions {
      display: flex;
      gap: 6px;
      flex: 0 0 auto;
    }
    .tabbar {
      flex: 0 0 auto;
      display: flex;
      align-items: center;
      gap: 4px;
      padding: 4px 10px 0;
      overflow-x: auto;
      border-bottom: 1px solid var(--vscode-panel-border, var(--vscode-widget-border, #3c3c3c));
      background: var(--vscode-tab-activeBackground, var(--vscode-editor-background, transparent));
    }
    .tab-list {
      display: flex;
      align-items: center;
      gap: 4px;
      min-width: 0;
    }
    .tab {
      display: inline-flex;
      align-items: center;
      gap: 5px;
      flex: 0 1 auto;
      max-width: 190px;
      padding: 4px 5px 4px 9px;
      border: 1px solid transparent;
      border-bottom: none;
      border-radius: 4px 4px 0 0;
      cursor: pointer;
      white-space: nowrap;
      font-size: 12px;
      color: var(--vscode-tab-inactiveForeground, var(--vscode-descriptionForeground, #9d9d9d));
    }
    .tab:hover { background: var(--vscode-tab-hoverBackground, rgba(127, 127, 127, 0.12)); }
    .tab.is-active {
      color: var(--vscode-tab-activeForeground, var(--vscode-foreground, #cccccc));
      background: var(--vscode-tab-activeBackground, var(--vscode-editor-background, transparent));
      border-color: var(--vscode-panel-border, var(--vscode-widget-border, #3c3c3c));
    }
    .tab-label {
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .tab-spinner {
      width: 8px;
      height: 8px;
      border-width: 1.5px;
      color: var(--vscode-progressBar-background, #0e70c0);
      border-color: var(--vscode-progressBar-background, #0e70c0);
      border-top-color: transparent;
    }
    .tab-close {
      flex: 0 0 auto;
      padding: 0 2px;
      border: 0;
      border-radius: 3px;
      background: transparent;
      color: inherit;
      font-size: 13px;
      line-height: 1;
      cursor: pointer;
      opacity: 0.75;
    }
    .tab-close:hover {
      opacity: 1;
      background: var(--vscode-toolbar-hoverBackground, rgba(127, 127, 127, 0.2));
    }
    .tab-add {
      flex: 0 0 auto;
      padding: 2px 8px;
      margin-bottom: 3px;
      border: 1px solid transparent;
      border-radius: 4px;
      background: transparent;
      color: var(--vscode-foreground, #cccccc);
      font-size: 14px;
      line-height: 1.2;
      cursor: pointer;
    }
    .tab-add:hover { background: var(--vscode-toolbar-hoverBackground, rgba(127, 127, 127, 0.2)); }
    .tab-add:disabled { opacity: 0.4; cursor: default; }
    .model-row {
      display: flex;
      gap: 6px;
    }
    .model-row .text-input {
      flex: 1 1 auto;
      min-width: 0;
    }
    .model-status {
      min-height: 14px;
      font-size: 11px;
      color: var(--vscode-descriptionForeground, #9d9d9d);
    }
    .model-status.error { color: var(--vscode-errorForeground, #f48771); }
    .model-status-row {
      display: flex;
      align-items: center;
      gap: 5px;
    }
    .model-select { width: 100%; margin-top: 2px; }
    @media (prefers-reduced-motion: reduce) {
      .pane-progress::after { animation: none; width: 100%; transform: none; opacity: 0.6; }
      .spinner { animation: none; }
      .tab-spinner { animation: none; }
    }
  </style>
</head>
<body>
  <header class="topbar">
    <span class="brand">TransEditor</span>
    <span id="modelInfo" class="chip" title="当前 LLM 模型">LLM: gpt-4o-mini</span>
    <span id="debounceInfo" class="chip" title="输入停止后自动翻译的等待时间">防抖 1000ms</span>
    <div class="status" role="status" aria-live="polite">
      <span id="statusDot" class="status-dot status-idle"></span>
      <span id="statusText" class="status-text">就绪</span>
      <button id="retryBtn" class="btn btn-small" type="button" hidden>重试</button>
    </div>
    <button id="keyInfo" class="chip chip-button" type="button" title="API Key 状态">API Key 未设置</button>
    <button id="settingsBtn" class="btn" type="button" title="打开 TransEditor 设置">设置</button>
  </header>
  <nav id="tabbar" class="tabbar" aria-label="翻译标签页">
    <div id="tabList" class="tab-list"></div>
    <button id="newTabBtn" class="tab-add" type="button" title="新建标签页" aria-label="新建标签页">+</button>
  </nav>
  <main class="workspace">
    <section id="leftPane" class="pane" aria-label="左侧">
      <div class="pane-header">
        <label class="visually-hidden" for="leftLang">左栏语言</label>
        <select id="leftLang" class="control">${languageOptions}</select>
        <span id="leftStats" class="stats">0 字 · 0 段</span>
        <span id="leftLoading" class="pane-loading" aria-hidden="true" hidden>
          <span class="spinner"></span>
          <span id="leftLoadingText" class="pane-loading-text">翻译中…</span>
        </span>
        <button id="leftCopy" class="btn btn-small" type="button">复制</button>
        <button id="leftClear" class="btn btn-small" type="button">清空</button>
      </div>
      <div class="pane-progress" aria-hidden="true"></div>
      <label class="visually-hidden" for="leftText">左侧文本</label>
      <div class="editor-wrap">
        <div id="leftBackdrop" class="editor-backdrop" aria-hidden="true"></div>
        <textarea id="leftText" class="editor editor-input" spellcheck="false" placeholder="输入或粘贴要翻译的文本…"></textarea>
      </div>
    </section>
    <div class="divider">
      <button id="swapBtn" class="swap-btn" type="button" title="交换左右语言与文本" aria-label="交换左右语言与文本">⇄</button>
    </div>
    <section id="rightPane" class="pane" aria-label="右侧">
      <div class="pane-header">
        <label class="visually-hidden" for="rightLang">右栏语言</label>
        <select id="rightLang" class="control">${languageOptions}</select>
        <span id="rightStats" class="stats">0 字 · 0 段</span>
        <span id="rightLoading" class="pane-loading" aria-hidden="true" hidden>
          <span class="spinner"></span>
          <span id="rightLoadingText" class="pane-loading-text">翻译中…</span>
        </span>
        <button id="rightCopy" class="btn btn-small" type="button">复制</button>
        <button id="rightClear" class="btn btn-small" type="button">清空</button>
      </div>
      <div class="pane-progress" aria-hidden="true"></div>
      <label class="visually-hidden" for="rightText">右侧文本</label>
      <div class="editor-wrap">
        <div id="rightBackdrop" class="editor-backdrop" aria-hidden="true"></div>
        <textarea id="rightText" class="editor editor-input" spellcheck="false" placeholder="译文将显示在这里，也可直接输入…"></textarea>
      </div>
    </section>
  </main>
  <dialog id="settingsDialog" class="settings-dialog" aria-labelledby="settingsTitle">
    <form id="settingsForm" class="settings-form" novalidate>
      <h2 id="settingsTitle" class="settings-title">TransEditor 设置</h2>
      <div class="field">
        <label for="baseUrlInput">接口地址 (Base URL)</label>
        <input id="baseUrlInput" class="text-input" type="url" placeholder="https://api.openai.com/v1" spellcheck="false" autocomplete="off">
      </div>
      <div class="field">
        <label for="apiKeyInput">API Key</label>
        <div class="key-row">
          <input id="apiKeyInput" class="text-input" type="password" placeholder="sk-..." spellcheck="false" autocomplete="off">
          <button id="toggleKeyVisibility" class="btn" type="button">显示</button>
        </div>
        <p class="hint">密钥通过 VS Code SecretStorage 加密保存，不写入明文 settings.json。</p>
      </div>
      <div class="field">
        <label for="cfgModel">模型名称 (Model)</label>
        <div class="model-row">
          <input id="cfgModel" name="cfgModel" class="text-input" type="text" placeholder="gpt-4o-mini" spellcheck="false" autocomplete="off">
          <button id="fetchModelsBtn" class="btn" type="button">拉取模型</button>
        </div>
        <div class="model-status-row">
          <span id="fetchModelsSpinner" class="spinner" aria-hidden="true" hidden></span>
          <span id="fetchModelsStatus" class="model-status" role="status" aria-live="polite"></span>
        </div>
        <select id="cfgModelSelect" class="control model-select" hidden aria-label="已拉取的模型"></select>
      </div>
      <div class="field">
        <label for="systemPromptInput">系统提示词 (System Prompt)</label>
        <textarea id="systemPromptInput" class="text-input" rows="3" spellcheck="false"></textarea>
      </div>
      <div class="field">
        <label class="checkbox-label" for="disableThinkingInput">
          <input id="disableThinkingInput" type="checkbox">
          <span>默认关闭模型思考（降低翻译延迟）</span>
        </label>
      </div>
      <div class="field">
        <label for="cfgHighlightColor">高亮颜色 (Highlight Color)</label>
        <div class="color-row">
          <input id="cfgHighlightPicker" class="color-picker" type="color" value="#FDE68A" aria-label="选择高亮颜色">
          <input id="cfgHighlightColor" class="text-input color-text" type="text" placeholder="#FDE68A" spellcheck="false" autocomplete="off">
          <div class="color-presets" role="group" aria-label="高亮颜色预设">
            <button id="presetFDE68A" class="color-preset" type="button" data-color="#FDE68A" title="浅暖黄 #FDE68A" aria-label="浅暖黄 #FDE68A"></button>
            <button id="presetBAE6FD" class="color-preset" type="button" data-color="#BAE6FD" title="浅天蓝 #BAE6FD" aria-label="浅天蓝 #BAE6FD"></button>
            <button id="presetBBF7D0" class="color-preset" type="button" data-color="#BBF7D0" title="浅薄荷绿 #BBF7D0" aria-label="浅薄荷绿 #BBF7D0"></button>
            <button id="presetE9D5FF" class="color-preset" type="button" data-color="#E9D5FF" title="浅薰衣草 #E9D5FF" aria-label="浅薰衣草 #E9D5FF"></button>
            <button id="presetFECDD3" class="color-preset" type="button" data-color="#FECDD3" title="浅樱花粉 #FECDD3" aria-label="浅樱花粉 #FECDD3"></button>
          </div>
        </div>
        <p id="highlightError" class="field-error" hidden>颜色格式无效，请输入 #RRGGBB 或 #RGB。</p>
        <div id="highlightPreview" class="highlight-preview">
          <mark class="hl-sentence">高亮预览 Highlight preview</mark>
        </div>
      </div>
      <div class="field-row">
        <div class="field">
          <label for="debounceInput">防抖 (ms)</label>
          <input id="debounceInput" class="text-input" type="number" min="300" max="5000" step="100">
        </div>
        <div class="field">
          <label for="maxCharsInput">单批最大字符</label>
          <input id="maxCharsInput" class="text-input" type="number" min="500" max="12000" step="100">
        </div>
        <div class="field">
          <label for="concurrencyInput">并发数 (0=不限)</label>
          <input id="concurrencyInput" class="text-input" type="number" min="0" max="50" step="1">
        </div>
      </div>
      <div class="dialog-footer">
        <div class="test-area">
          <button id="testConnectionBtn" class="btn" type="button">测试连接</button>
          <span id="testSpinner" class="spinner" aria-hidden="true" hidden></span>
          <span id="testStatus" class="test-status" role="status" aria-live="polite"></span>
        </div>
        <div class="dialog-actions">
          <button id="cancelSettingsBtn" class="btn" type="button">取消</button>
          <button id="saveSettingsBtn" class="btn btn-primary" type="submit">保存</button>
        </div>
      </div>
    </form>
  </dialog>
  <script nonce="${nonce}">
    (function () {
      'use strict';
      ${sharedScript}

      const vscode = acquireVsCodeApi();
      const byId = function (id) { return document.getElementById(id); };

      const leftText = byId('leftText');
      const rightText = byId('rightText');
      const leftLangSelect = byId('leftLang');
      const rightLangSelect = byId('rightLang');
      const modelInfo = byId('modelInfo');
      const debounceInfo = byId('debounceInfo');
      const keyInfo = byId('keyInfo');
      const statusDot = byId('statusDot');
      const statusText = byId('statusText');
      const retryBtn = byId('retryBtn');
      const settingsBtn = byId('settingsBtn');
      const swapBtn = byId('swapBtn');
      const leftCopyBtn = byId('leftCopy');
      const rightCopyBtn = byId('rightCopy');
      const leftClearBtn = byId('leftClear');
      const rightClearBtn = byId('rightClear');
      const leftStats = byId('leftStats');
      const rightStats = byId('rightStats');
      const leftPane = byId('leftPane');
      const rightPane = byId('rightPane');
      const leftLoading = byId('leftLoading');
      const rightLoading = byId('rightLoading');
      const leftLoadingText = byId('leftLoadingText');
      const rightLoadingText = byId('rightLoadingText');
      const leftBackdrop = byId('leftBackdrop');
      const rightBackdrop = byId('rightBackdrop');
      const tabbar = byId('tabbar');
      const tabList = byId('tabList');
      const newTabBtn = byId('newTabBtn');
      const settingsDialog = byId('settingsDialog');
      const settingsForm = byId('settingsForm');
      const baseUrlInput = byId('baseUrlInput');
      const apiKeyInput = byId('apiKeyInput');
      const toggleKeyVisibilityBtn = byId('toggleKeyVisibility');
      const cfgModel = byId('cfgModel');
      const fetchModelsBtn = byId('fetchModelsBtn');
      const fetchModelsSpinner = byId('fetchModelsSpinner');
      const fetchModelsStatus = byId('fetchModelsStatus');
      const cfgModelSelect = byId('cfgModelSelect');
      const systemPromptInput = byId('systemPromptInput');
      const disableThinkingInput = byId('disableThinkingInput');
      const cfgHighlightPicker = byId('cfgHighlightPicker');
      const cfgHighlightColor = byId('cfgHighlightColor');
      const highlightError = byId('highlightError');
      const debounceInput = byId('debounceInput');
      const maxCharsInput = byId('maxCharsInput');
      const concurrencyInput = byId('concurrencyInput');
      const testConnectionBtn = byId('testConnectionBtn');
      const testSpinner = byId('testSpinner');
      const testStatus = byId('testStatus');
      const cancelSettingsBtn = byId('cancelSettingsBtn');

      const COPY_LABEL = '复制';
      const COPIED_LABEL = '✓ 已复制';

      let debounceMs = 1000;
      let tabs = [];
      let activeTabId = '';
      let tabCounter = 0;
      let syncTabsTimer = null;
      let latestModelsRequestId = 0;
      let composing = { left: false, right: false };
      let copyResetTimer = { left: null, right: null };
      let latestTestRequestId = 0;
      let focusApiKeyOnOpen = false;
      let highlightColor = '#FDE68A';
      let activeHighlight = null;
      const highlightRanges = { left: null, right: null };
      const highlightMarks = { left: null, right: null };
      const backdropCache = {
        left: { text: null, start: -1, end: -1 },
        right: { text: null, start: -1, end: -1 }
      };
      const HIGHLIGHT_PRESETS = [
        { color: '#FDE68A', name: '浅暖黄' },
        { color: '#BAE6FD', name: '浅天蓝' },
        { color: '#BBF7D0', name: '浅薄荷绿' },
        { color: '#E9D5FF', name: '浅薰衣草' },
        { color: '#FECDD3', name: '浅樱花粉' }
      ];
      const NAV_KEYS = {
        ArrowLeft: true,
        ArrowRight: true,
        ArrowUp: true,
        ArrowDown: true,
        Home: true,
        End: true,
        PageUp: true,
        PageDown: true
      };

      function getArea(side) { return side === 'left' ? leftText : rightText; }
      function otherSide(side) { return side === 'left' ? 'right' : 'left'; }
      function currentTab() {
        for (let i = 0; i < tabs.length; i++) {
          if (tabs[i].id === activeTabId) return tabs[i];
        }
        return tabs.length > 0 ? tabs[0] : null;
      }
      function findTab(tabId) {
        if (typeof tabId !== 'string' || tabId === '') return null;
        for (let i = 0; i < tabs.length; i++) {
          if (tabs[i].id === tabId) return tabs[i];
        }
        return null;
      }
      function resolveMessageTab(msg) {
        if (typeof msg.tabId === 'string' && msg.tabId !== '') return findTab(msg.tabId);
        return currentTab();
      }
      function getTabText(tab, side) { return side === 'left' ? tab.leftText : tab.rightText; }
      function getTabLang(tab, side) { return side === 'left' ? tab.leftLang : tab.rightLang; }
      function setTabLang(tab, side, lang) {
        if (side === 'left') tab.leftLang = lang;
        else tab.rightLang = lang;
      }
      function createTabState(id, leftTextValue, rightTextValue, leftLangValue, rightLangValue) {
        return {
          id: id,
          leftText: leftTextValue,
          rightText: rightTextValue,
          leftLang: leftLangValue,
          rightLang: rightLangValue,
          leftScrollTop: 0,
          rightScrollTop: 0,
          activeSide: null,
          latestRevision: 0,
          latestSourceSide: null,
          lastFailedSide: null,
          debounceTimer: null,
          statusKind: 'idle',
          statusText: '就绪',
          loadingSide: null,
          loadingText: '翻译中…'
        };
      }
      function languageLabel(code) {
        const options = leftLangSelect.options;
        for (let i = 0; i < options.length; i++) {
          if (options[i].value === code) return options[i].textContent;
        }
        return code;
      }

      function applyStatusDom(tab) {
        statusDot.className = 'status-dot status-' + tab.statusKind;
        statusText.textContent = tab.statusText;
        statusText.title = tab.statusText;
        statusText.classList.toggle('is-error', tab.statusKind === 'error');
        retryBtn.hidden = !(tab.statusKind === 'error' && tab.lastFailedSide !== null);
      }

      function setTabStatus(tab, kind, text) {
        tab.statusKind = kind;
        tab.statusText = text;
        if (tab.id === activeTabId) applyStatusDom(tab);
      }

      function clearLoading() {
        leftPane.classList.remove('is-loading');
        rightPane.classList.remove('is-loading');
        leftLoading.hidden = true;
        rightLoading.hidden = true;
      }

      function showLoading(targetSide, text) {
        clearLoading();
        const label = targetSide === 'left' ? leftLoadingText : rightLoadingText;
        const badge = targetSide === 'left' ? leftLoading : rightLoading;
        const pane = targetSide === 'left' ? leftPane : rightPane;
        label.textContent = text;
        badge.hidden = false;
        pane.classList.add('is-loading');
      }

      function setLoadingText(targetSide, text) {
        const label = targetSide === 'left' ? leftLoadingText : rightLoadingText;
        label.textContent = text;
      }

      function clearTabLoading(tab) {
        const hadLoading = tab.loadingSide !== null;
        tab.loadingSide = null;
        tab.loadingText = '翻译中…';
        if (tab.id === activeTabId) clearLoading();
        if (hadLoading) renderTabbar();
      }

      function setTabLoading(tab, targetSide, text) {
        tab.loadingSide = targetSide;
        tab.loadingText = text;
        if (tab.id === activeTabId) showLoading(targetSide, text);
        renderTabbar();
      }

      function applyTabLoadingDom(tab) {
        clearLoading();
        if (tab.loadingSide !== null) showLoading(tab.loadingSide, tab.loadingText);
      }

      function deriveTabTitle(tab, index) {
        const firstLine = function (text) {
          const lines = text.split('\\n');
          for (let i = 0; i < lines.length; i++) {
            const line = lines[i].trim();
            if (line !== '') return line;
          }
          return '';
        };
        let title = firstLine(tab.leftText);
        if (title === '') title = firstLine(tab.rightText);
        if (title === '') return '标签页 ' + (index + 1);
        const chars = Array.from(title);
        return chars.length > 16 ? chars.slice(0, 16).join('') + '…' : title;
      }

      function saveActiveDomToTab() {
        const tab = currentTab();
        if (!tab) return null;
        tab.leftText = leftText.value;
        tab.rightText = rightText.value;
        tab.leftScrollTop = leftText.scrollTop;
        tab.rightScrollTop = rightText.scrollTop;
        return tab;
      }

      function serializeTabs() {
        return {
          activeTabId: activeTabId,
          tabs: tabs.map(function (tab) {
            return {
              id: tab.id,
              leftText: tab.leftText,
              rightText: tab.rightText,
              leftLang: tab.leftLang,
              rightLang: tab.rightLang
            };
          })
        };
      }

      function sendSyncTabsNow() {
        if (syncTabsTimer !== null) {
          clearTimeout(syncTabsTimer);
          syncTabsTimer = null;
        }
        const payload = serializeTabs();
        vscode.postMessage({
          type: 'syncTabs',
          tabs: payload.tabs,
          activeTabId: payload.activeTabId
        });
      }

      function scheduleSyncTabs() {
        if (syncTabsTimer !== null) clearTimeout(syncTabsTimer);
        syncTabsTimer = setTimeout(function () {
          syncTabsTimer = null;
          const payload = serializeTabs();
          vscode.postMessage({
            type: 'syncTabs',
            tabs: payload.tabs,
            activeTabId: payload.activeTabId
          });
        }, 400);
      }

      function makeTabId() {
        let n = tabs.length + 1;
        let id = 'tab-' + n;
        while (findTab(id) !== null) {
          n += 1;
          id = 'tab-' + n;
        }
        return id;
      }

      function renderTabbar() {
        if (!tabList) return;
        tabList.textContent = '';
        for (let i = 0; i < tabs.length; i++) {
          const tab = tabs[i];
          const item = document.createElement('div');
          item.className =
            'tab' +
            (tab.id === activeTabId ? ' is-active' : '') +
            (tab.loadingSide !== null ? ' is-loading' : '');
          item.addEventListener('click', function () { switchTab(tab.id); });
          const label = document.createElement('span');
          label.className = 'tab-label';
          label.textContent = deriveTabTitle(tab, i);
          item.appendChild(label);
          if (tab.loadingSide !== null) {
            const spinner = document.createElement('span');
            spinner.className = 'tab-spinner spinner';
            spinner.title = '翻译中';
            item.appendChild(spinner);
          }
          const close = document.createElement('button');
          close.type = 'button';
          close.className = 'tab-close';
          close.title = '关闭标签页';
          close.textContent = '×';
          close.addEventListener('click', function (event) {
            if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
            closeTab(tab.id);
          });
          item.appendChild(close);
          tabList.appendChild(item);
        }
        if (newTabBtn) {
          newTabBtn.title = tabs.length >= 20 ? '最多 20 个标签页' : '新建标签页';
          newTabBtn.disabled = tabs.length >= 20;
        }
      }

      function renderActiveTab() {
        const tab = currentTab();
        if (!tab) {
          renderTabbar();
          return;
        }
        activeHighlight = null;
        highlightRanges.left = null;
        highlightRanges.right = null;
        highlightMarks.left = null;
        highlightMarks.right = null;
        leftText.value = tab.leftText;
        rightText.value = tab.rightText;
        leftLangSelect.value = tab.leftLang;
        rightLangSelect.value = tab.rightLang;
        updateStats();
        renderBackdrop('left');
        renderBackdrop('right');
        syncBackdropWidths();
        leftText.scrollTop = tab.leftScrollTop || 0;
        rightText.scrollTop = tab.rightScrollTop || 0;
        syncBackdropScroll('left');
        syncBackdropScroll('right');
        applyStatusDom(tab);
        applyTabLoadingDom(tab);
        renderTabbar();
      }

      function switchTab(tabId) {
        if (tabId === activeTabId) return;
        const next = findTab(tabId);
        if (!next) return;
        saveActiveDomToTab();
        activeTabId = tabId;
        renderActiveTab();
        sendSyncTabsNow();
      }

      function addTab() {
        if (tabs.length >= 20) return null;
        const current = saveActiveDomToTab();
        const tab = createTabState(
          makeTabId(),
          '',
          '',
          current ? current.leftLang : 'zh-Hans',
          current ? current.rightLang : 'en'
        );
        tabs.push(tab);
        activeTabId = tab.id;
        renderActiveTab();
        sendSyncTabsNow();
        return tab;
      }

      function closeTab(tabId) {
        const index = tabs.findIndex(function (tab) { return tab.id === tabId; });
        if (index === -1) return;
        const tab = tabs[index];
        if (tabs.length === 1) {
          cancelTabDebounce(tab);
          cancelTabInFlight(tab);
          tab.leftText = '';
          tab.rightText = '';
          tab.leftScrollTop = 0;
          tab.rightScrollTop = 0;
          tab.activeSide = null;
          tab.lastFailedSide = null;
          if (tab.id === activeTabId) {
            leftText.value = '';
            rightText.value = '';
            leftText.scrollTop = 0;
            rightText.scrollTop = 0;
            clearHighlight();
            updateStats();
            setTabStatus(tab, 'idle', '就绪');
            applyTabLoadingDom(tab);
          }
          renderTabbar();
          sendSyncTabsNow();
          return;
        }
        const wasActive = tab.id === activeTabId;
        if (!wasActive) saveActiveDomToTab();
        cancelTabDebounce(tab);
        cancelTabInFlight(tab);
        tabs.splice(index, 1);
        if (wasActive) {
          const nextIndex = Math.min(index, tabs.length - 1);
          activeTabId = tabs[nextIndex].id;
          renderActiveTab();
        } else {
          renderTabbar();
        }
        sendSyncTabsNow();
      }

      function setHighlightCssColor(color) {
        const normalized = normalizeHexColor(color);
        const hex = normalized.slice(1);
        const r = parseInt(hex.slice(0, 2), 16);
        const g = parseInt(hex.slice(2, 4), 16);
        const b = parseInt(hex.slice(4, 6), 16);
        document.documentElement.style.setProperty('--hl-rgb', r + ', ' + g + ', ' + b);
      }

      function applyHighlightColor(color) {
        highlightColor = normalizeHexColor(color);
        setHighlightCssColor(highlightColor);
      }

      function syncBackdropWidths() {
        const sides = ['left', 'right'];
        for (let i = 0; i < sides.length; i++) {
          const side = sides[i];
          const area = getArea(side);
          const backdrop = side === 'left' ? leftBackdrop : rightBackdrop;
          backdrop.style.width = (area.clientWidth || 0) + 'px';
        }
      }

      function syncBackdropScroll(side) {
        const area = getArea(side);
        const backdrop = side === 'left' ? leftBackdrop : rightBackdrop;
        backdrop.scrollTop = area.scrollTop;
        backdrop.scrollLeft = area.scrollLeft;
      }

      function renderBackdrop(side) {
        const area = getArea(side);
        const backdrop = side === 'left' ? leftBackdrop : rightBackdrop;
        const text = area.value;
        const range = highlightRanges[side];
        const start = range ? range.start : -1;
        const end = range ? range.end : -1;
        const cache = backdropCache[side];
        if (cache.text === text && cache.start === start && cache.end === end) return;
        cache.text = text;
        cache.start = start;
        cache.end = end;
        highlightMarks[side] = null;
        backdrop.textContent = '';
        if (range && range.start >= 0 && range.end > range.start && range.end <= text.length) {
          if (range.start > 0) backdrop.appendChild(document.createTextNode(text.slice(0, range.start)));
          const mark = document.createElement('mark');
          mark.className = 'hl-sentence';
          mark.textContent = text.slice(range.start, range.end);
          backdrop.appendChild(mark);
          highlightMarks[side] = mark;
          if (range.end < text.length) backdrop.appendChild(document.createTextNode(text.slice(range.end)));
        } else {
          backdrop.appendChild(document.createTextNode(text));
        }
        backdrop.appendChild(document.createTextNode('\\u200b'));
        backdrop.scrollTop = area.scrollTop;
        backdrop.scrollLeft = area.scrollLeft;
      }

      function clearHighlight() {
        activeHighlight = null;
        highlightRanges.left = null;
        highlightRanges.right = null;
        highlightMarks.left = null;
        highlightMarks.right = null;
        renderBackdrop('left');
        renderBackdrop('right');
      }

      function refreshHighlights() {
        if (activeHighlight !== null) {
          const side = activeHighlight;
          const alignment = findAlignedSentences(
            getArea(side).value,
            getArea(side).selectionStart,
            getArea(otherSide(side)).value
          );
          if (alignment) {
            highlightRanges[side] = alignment.sourceRange;
            highlightRanges[otherSide(side)] = alignment.targetRange;
          } else {
            highlightRanges.left = null;
            highlightRanges.right = null;
          }
        }
        renderBackdrop('left');
        renderBackdrop('right');
      }

      function prefersReducedMotion() {
        return (
          typeof window.matchMedia === 'function' &&
          window.matchMedia('(prefers-reduced-motion: reduce)').matches
        );
      }

      function scrollTargetToHighlight(side) {
        const targetSide = otherSide(side);
        const sourceArea = getArea(side);
        const targetArea = getArea(targetSide);
        const sourceMark = highlightMarks[side];
        const targetMark = highlightMarks[targetSide];
        if (!sourceMark || !targetMark) return;
        const srcVisualY = sourceMark.offsetTop - sourceArea.scrollTop;
        let top = targetMark.offsetTop - srcVisualY;
        const maxTop = Math.max(0, targetArea.scrollHeight - targetArea.clientHeight);
        top = Math.min(maxTop, Math.max(0, top));
        const viewportBottom = top + targetArea.clientHeight - 24;
        if (targetMark.offsetTop < top || targetMark.offsetTop > viewportBottom) {
          top = Math.max(0, targetMark.offsetTop - 24);
        }
        targetArea.scrollTo({
          top: top,
          behavior: prefersReducedMotion() ? 'auto' : 'smooth'
        });
        const targetBackdrop = targetSide === 'left' ? leftBackdrop : rightBackdrop;
        targetBackdrop.scrollTop = top;
      }

      function handleCaretEvent(side, key) {
        if (key !== null && key !== undefined && NAV_KEYS[key] !== true) return;
        const area = getArea(side);
        if (area.selectionStart !== area.selectionEnd) return;
        const targetArea = getArea(otherSide(side));
        const alignment = findAlignedSentences(area.value, area.selectionStart, targetArea.value);
        if (!alignment) {
          clearHighlight();
          return;
        }
        activeHighlight = side;
        highlightRanges[side] = alignment.sourceRange;
        highlightRanges[otherSide(side)] = alignment.targetRange;
        renderBackdrop(side);
        renderBackdrop(otherSide(side));
        if (alignment.targetRange !== null) {
          scrollTargetToHighlight(side);
        }
      }

      function updateStats() {
        const pairs = [[leftText, leftStats], [rightText, rightStats]];
        for (let i = 0; i < pairs.length; i++) {
          const value = pairs[i][0].value;
          let paragraphs = 0;
          if (value !== '') {
            const parts = value.split('\\n');
            for (let j = 0; j < parts.length; j++) {
              if (parts[j].trim() !== '') paragraphs += 1;
            }
          }
          pairs[i][1].textContent = value.length + ' 字 · ' + paragraphs + ' 段';
        }
      }

      function updateDebounceInfo() {
        debounceInfo.textContent = '防抖 ' + debounceMs + 'ms';
      }

      function setTabText(tab, side, value) {
        const previous = side === 'left' ? tab.leftText : tab.rightText;
        if (previous === value) return;
        if (side === 'left') tab.leftText = value;
        else tab.rightText = value;
        if (tab.id === activeTabId) {
          const area = getArea(side);
          if (area.value !== value) {
            area.value = value;
            updateStats();
          }
          refreshHighlights();
        }
      }

      function cancelTabDebounce(tab) {
        if (tab.debounceTimer !== null) {
          clearTimeout(tab.debounceTimer);
          tab.debounceTimer = null;
        }
      }

      function cancelTabInFlight(tab) {
        tab.latestRevision += 1;
        tab.latestSourceSide = null;
        tab.lastFailedSide = null;
        clearTabLoading(tab);
        vscode.postMessage({ type: 'cancel', tabId: tab.id });
      }

      function fireTranslation(tab, revision, sourceSide, text, from, to, autoDetect) {
        if (revision !== tab.latestRevision) return;
        const targetSide = otherSide(sourceSide);
        setTabStatus(tab, 'translating', '翻译中…');
        setTabLoading(tab, targetSide, '翻译中…');
        vscode.postMessage({
          type: 'translate',
          tabId: tab.id,
          revision: revision,
          sourceSide: sourceSide,
          text: text,
          from: from,
          to: to,
          autoDetect: autoDetect,
          existingTargetText: getTabText(tab, targetSide)
        });
      }

      function scheduleTranslation(tab, sourceSide, immediate, autoDetect) {
        cancelTabDebounce(tab);
        clearTabLoading(tab);
        tab.lastFailedSide = null;
        const text = getTabText(tab, sourceSide);

        if (text === '') {
          cancelTabInFlight(tab);
          setTabText(tab, otherSide(sourceSide), '');
          setTabStatus(tab, 'idle', '就绪');
          renderTabbar();
          return;
        }

        const revision = tab.latestRevision + 1;
        tab.latestRevision = revision;
        tab.latestSourceSide = sourceSide;
        const from = getTabLang(tab, sourceSide);
        const to = getTabLang(tab, otherSide(sourceSide));

        if (immediate) {
          fireTranslation(tab, revision, sourceSide, text, from, to, autoDetect);
          return;
        }
        setTabStatus(tab, 'waiting', '防抖等待…');
        tab.debounceTimer = setTimeout(function () {
          tab.debounceTimer = null;
          fireTranslation(tab, revision, sourceSide, text, from, to, autoDetect);
        }, debounceMs);
      }

      function handleUserInput(side) {
        const tab = currentTab();
        if (!tab) return;
        tab.leftText = leftText.value;
        tab.rightText = rightText.value;
        tab.activeSide = side;
        updateStats();
        refreshHighlights();
        renderTabbar();
        scheduleSyncTabs();
        scheduleTranslation(tab, side, false, true);
      }

      function flashCopyButton(side, label) {
        const button = side === 'left' ? leftCopyBtn : rightCopyBtn;
        if (copyResetTimer[side] !== null) clearTimeout(copyResetTimer[side]);
        button.textContent = label;
        copyResetTimer[side] = setTimeout(function () {
          button.textContent = COPY_LABEL;
          copyResetTimer[side] = null;
        }, 1500);
      }

      function updateModelInfo(model, baseUrl) {
        const name = typeof model === 'string' && model !== '' ? model : '(未设置模型)';
        modelInfo.textContent = 'LLM: ' + name;
        modelInfo.title = typeof baseUrl === 'string' && baseUrl !== '' ? '接口地址: ' + baseUrl : '接口地址未设置';
      }

      function updateKeyInfo(apiKeySet, keyRequired) {
        if (apiKeySet) {
          keyInfo.textContent = 'API Key 已设置';
          keyInfo.title = '已保存 LLM API Key，点击打开设置修改';
          keyInfo.className = 'chip chip-button';
        } else if (keyRequired) {
          keyInfo.textContent = '尚未配置 API Key';
          keyInfo.title = '点击打开设置填写 API Key 后即可开始翻译';
          keyInfo.className = 'chip chip-button chip-warning';
        } else {
          keyInfo.textContent = '本地接口，无需 API Key';
          keyInfo.title = '当前接口为本机地址，可直接翻译；点击打开设置';
          keyInfo.className = 'chip chip-button';
        }
      }

      function applyInit(msg) {
        if (typeof msg.debounceMs === 'number') debounceMs = msg.debounceMs;
        updateDebounceInfo();
        updateModelInfo(msg.model, msg.baseUrl);
        updateKeyInfo(Boolean(msg.apiKeySet), Boolean(msg.keyRequired));
        if (typeof msg.highlightColor === 'string' && isValidHexColor(msg.highlightColor)) {
          applyHighlightColor(msg.highlightColor);
        }
        const fallbackLeft =
          typeof msg.leftLang === 'string' && msg.leftLang !== '' ? msg.leftLang : 'zh-Hans';
        const fallbackRight =
          typeof msg.rightLang === 'string' && msg.rightLang !== '' ? msg.rightLang : 'en';
        const incoming = Array.isArray(msg.tabs) ? msg.tabs : [];
        tabs = [];
        const seenIds = {};
        for (let i = 0; i < incoming.length && tabs.length < 20; i++) {
          const raw = incoming[i];
          if (!raw || typeof raw.id !== 'string' || raw.id === '' || seenIds[raw.id]) continue;
          seenIds[raw.id] = true;
          tabs.push(
            createTabState(
              raw.id,
              typeof raw.leftText === 'string' ? raw.leftText : '',
              typeof raw.rightText === 'string' ? raw.rightText : '',
              typeof raw.leftLang === 'string' && raw.leftLang !== '' ? raw.leftLang : fallbackLeft,
              typeof raw.rightLang === 'string' && raw.rightLang !== '' ? raw.rightLang : fallbackRight
            )
          );
        }
        if (tabs.length === 0) {
          tabs.push(createTabState('tab-1', '', '', fallbackLeft, fallbackRight));
        }
        activeTabId =
          typeof msg.activeTabId === 'string' && findTab(msg.activeTabId) !== null
            ? msg.activeTabId
            : tabs[0].id;
        renderActiveTab();
        if (typeof msg.initialText === 'string' && msg.initialText !== '') {
          applyFillLeft(msg.initialText);
        }
      }

      function applyConfig(msg) {
        if (typeof msg.debounceMs === 'number') {
          debounceMs = msg.debounceMs;
          updateDebounceInfo();
        }
        updateModelInfo(msg.model, msg.baseUrl);
        updateKeyInfo(Boolean(msg.apiKeySet), Boolean(msg.keyRequired));
        if (typeof msg.highlightColor === 'string' && isValidHexColor(msg.highlightColor)) {
          applyHighlightColor(msg.highlightColor);
        }
      }

      function setTestStatus(kind, text) {
        testStatus.textContent = text;
        testStatus.title = text;
        testStatus.className = 'test-status' + (kind ? ' ' + kind : '');
      }

      function openSettingsDialog(focusApiKey) {
        focusApiKeyOnOpen = Boolean(focusApiKey);
        vscode.postMessage({ type: 'getSettings' });
      }

      function setModelsStatus(kind, text) {
        fetchModelsStatus.textContent = text;
        fetchModelsStatus.title = text;
        fetchModelsStatus.className = 'model-status' + (kind === 'error' ? ' error' : '');
        fetchModelsSpinner.hidden = kind !== 'loading';
      }

      function resetModelSelect() {
        cfgModelSelect.textContent = '';
        cfgModelSelect.value = '';
        cfgModelSelect.hidden = true;
      }

      function populateModelSelect(models) {
        cfgModelSelect.textContent = '';
        const current = cfgModel.value;
        const hasCurrent = models.indexOf(current) !== -1;
        if (!hasCurrent) {
          const placeholder = document.createElement('option');
          placeholder.value = '';
          placeholder.textContent = '选择已拉取的模型（共 ' + models.length + ' 个）…';
          cfgModelSelect.appendChild(placeholder);
        }
        for (let i = 0; i < models.length; i++) {
          const option = document.createElement('option');
          option.value = models[i];
          option.textContent = models[i];
          cfgModelSelect.appendChild(option);
        }
        cfgModelSelect.value = hasCurrent ? current : '';
        cfgModelSelect.hidden = false;
      }

      function applySettingsData(msg) {
        baseUrlInput.value = typeof msg.baseUrl === 'string' ? msg.baseUrl : '';
        apiKeyInput.value = typeof msg.apiKey === 'string' ? msg.apiKey : '';
        cfgModel.value = typeof msg.model === 'string' ? msg.model : '';
        systemPromptInput.value = typeof msg.systemPrompt === 'string' ? msg.systemPrompt : '';
        disableThinkingInput.checked = msg.disableThinking !== false;
        const color = normalizeHexColor(
          typeof msg.highlightColor === 'string' ? msg.highlightColor : highlightColor
        );
        applyHighlightColor(color);
        cfgHighlightPicker.value = color;
        cfgHighlightColor.value = color;
        setHighlightError(false);
        debounceInput.value = String(msg.debounceMs);
        maxCharsInput.value = String(msg.maxCharsPerBatch);
        concurrencyInput.value = String(msg.concurrency);
        apiKeyInput.type = 'password';
        toggleKeyVisibilityBtn.textContent = '显示';
        testSpinner.hidden = true;
        setTestStatus('', '');
        resetModelSelect();
        setModelsStatus('', '');
        if (!settingsDialog.open) settingsDialog.showModal();
        if (focusApiKeyOnOpen) apiKeyInput.focus();
        else baseUrlInput.focus();
        focusApiKeyOnOpen = false;
      }

      function submitSettings() {
        const rawColor = cfgHighlightColor.value;
        if (!isValidHexColor(rawColor)) {
          setHighlightError(true);
          setTestStatus('error', '高亮颜色格式无效，请使用 #RRGGBB 或 #RGB。');
          return;
        }
        setHighlightError(false);
        vscode.postMessage({
          type: 'saveSettings',
          baseUrl: baseUrlInput.value,
          apiKey: apiKeyInput.value,
          model: cfgModel.value,
          systemPrompt: systemPromptInput.value,
          disableThinking: disableThinkingInput.checked,
          highlightColor: normalizeHexColor(rawColor),
          debounceMs: Number(debounceInput.value),
          maxCharsPerBatch: Number(maxCharsInput.value),
          concurrency: Number(concurrencyInput.value)
        });
      }

      function setHighlightError(show) {
        highlightError.hidden = !show;
      }

      function updateHighlightDraft(color) {
        const normalized = normalizeHexColor(color);
        cfgHighlightPicker.value = normalized;
        cfgHighlightColor.value = normalized;
        setHighlightError(false);
        setHighlightCssColor(normalized);
      }

      function onHighlightTextInput() {
        const raw = cfgHighlightColor.value;
        if (!isValidHexColor(raw)) {
          setHighlightError(true);
          return;
        }
        const normalized = normalizeHexColor(raw);
        setHighlightError(false);
        cfgHighlightPicker.value = normalized;
        setHighlightCssColor(normalized);
      }

      function applyFillLeft(text) {
        if (typeof text !== 'string' || text === '') return;
        const current = saveActiveDomToTab();
        const currentEmpty =
          !current || (current.leftText.trim() === '' && current.rightText.trim() === '');
        let target = current;
        let created = false;
        let switched = false;
        if (!current || (!currentEmpty && tabs.length < 20)) {
          const tab = createTabState(
            makeTabId(),
            '',
            '',
            current ? current.leftLang : 'zh-Hans',
            current ? current.rightLang : 'en'
          );
          tabs.push(tab);
          activeTabId = tab.id;
          target = tab;
          created = true;
          switched = true;
        }
        if (!target) return;
        if (!currentEmpty) {
          cancelTabDebounce(target);
          cancelTabInFlight(target);
          clearTabLoading(target);
        }
        target.leftText = text;
        target.rightText = '';
        target.activeSide = 'left';
        target.lastFailedSide = null;
        if (target.id !== activeTabId) {
          activeTabId = target.id;
          switched = true;
        }
        if (switched) {
          renderActiveTab();
        } else {
          leftText.value = target.leftText;
          rightText.value = '';
          clearHighlight();
          updateStats();
          renderTabbar();
        }
        if (created || switched) sendSyncTabsNow();
        else scheduleSyncTabs();
        scheduleTranslation(target, 'left', true, true);
      }

      function bindEditor(side) {
        const area = getArea(side);
        area.addEventListener('compositionstart', function () {
          composing[side] = true;
        });
        area.addEventListener('compositionend', function () {
          composing[side] = false;
          handleUserInput(side);
        });
        area.addEventListener('input', function (event) {
          if (composing[side] || event.isComposing) return;
          handleUserInput(side);
        });
        area.addEventListener('scroll', function () {
          const tab = currentTab();
          if (tab) {
            if (side === 'left') tab.leftScrollTop = leftText.scrollTop;
            else tab.rightScrollTop = rightText.scrollTop;
          }
          syncBackdropScroll(side);
        });
        area.addEventListener('click', function () {
          handleCaretEvent(side, null);
        });
        area.addEventListener('keyup', function (event) {
          handleCaretEvent(side, event.key);
        });
        area.addEventListener('keydown', function (event) {
          if (event.key === 'Escape' || event.key === 'Esc') {
            if (!settingsDialog.open) clearHighlight();
            return;
          }
          if (event.key !== 'Enter' || (!event.ctrlKey && !event.metaKey)) return;
          if (event.isComposing || composing[side]) return;
          event.preventDefault();
          const tab = currentTab();
          if (!tab) return;
          tab.leftText = leftText.value;
          tab.rightText = rightText.value;
          tab.activeSide = side;
          updateStats();
          refreshHighlights();
          scheduleSyncTabs();
          scheduleTranslation(tab, side, true, true);
        });
      }

      bindEditor('left');
      bindEditor('right');

      newTabBtn.addEventListener('click', function () {
        addTab();
      });

      leftLangSelect.addEventListener('change', function () {
        const tab = currentTab();
        if (!tab) return;
        tab.leftText = leftText.value;
        tab.rightText = rightText.value;
        tab.leftLang = leftLangSelect.value;
        vscode.postMessage({ type: 'setLang', side: 'left', lang: tab.leftLang });
        scheduleSyncTabs();
        if (tab.rightText !== '') {
          tab.activeSide = 'right';
          scheduleTranslation(tab, 'right', true, false);
        }
      });

      rightLangSelect.addEventListener('change', function () {
        const tab = currentTab();
        if (!tab) return;
        tab.leftText = leftText.value;
        tab.rightText = rightText.value;
        tab.rightLang = rightLangSelect.value;
        vscode.postMessage({ type: 'setLang', side: 'right', lang: tab.rightLang });
        scheduleSyncTabs();
        if (tab.leftText !== '') {
          tab.activeSide = 'left';
          scheduleTranslation(tab, 'left', true, false);
        }
      });

      leftCopyBtn.addEventListener('click', function () {
        vscode.postMessage({ type: 'copy', target: 'left', text: leftText.value });
      });

      rightCopyBtn.addEventListener('click', function () {
        vscode.postMessage({ type: 'copy', target: 'right', text: rightText.value });
      });

      function clearSide(side) {
        const tab = currentTab();
        if (!tab) return;
        tab.leftText = leftText.value;
        tab.rightText = rightText.value;
        if (side === 'left') tab.leftText = '';
        else tab.rightText = '';
        getArea(side).value = '';
        tab.activeSide = side;
        cancelTabDebounce(tab);
        cancelTabInFlight(tab);
        clearTabLoading(tab);
        clearHighlight();
        updateStats();
        setTabStatus(tab, 'idle', '就绪');
        renderTabbar();
        scheduleSyncTabs();
      }

      leftClearBtn.addEventListener('click', function () { clearSide('left'); });
      rightClearBtn.addEventListener('click', function () { clearSide('right'); });

      swapBtn.addEventListener('click', function () {
        const tab = currentTab();
        if (!tab) return;
        tab.leftText = leftText.value;
        tab.rightText = rightText.value;
        const leftValue = tab.leftText;
        tab.leftText = tab.rightText;
        tab.rightText = leftValue;
        leftText.value = tab.leftText;
        rightText.value = tab.rightText;

        const lang = tab.leftLang;
        tab.leftLang = tab.rightLang;
        tab.rightLang = lang;
        leftLangSelect.value = tab.leftLang;
        rightLangSelect.value = tab.rightLang;

        cancelTabDebounce(tab);
        cancelTabInFlight(tab);
        clearTabLoading(tab);
        clearHighlight();
        if (tab.activeSide !== null) tab.activeSide = otherSide(tab.activeSide);
        vscode.postMessage({ type: 'swap', leftLang: tab.leftLang, rightLang: tab.rightLang });
        updateStats();
        setTabStatus(tab, 'idle', '就绪');
        renderTabbar();
        scheduleSyncTabs();
      });

      settingsBtn.addEventListener('click', function () {
        openSettingsDialog(false);
      });

      keyInfo.addEventListener('click', function () {
        openSettingsDialog(true);
      });

      toggleKeyVisibilityBtn.addEventListener('click', function () {
        const visible = apiKeyInput.type === 'text';
        apiKeyInput.type = visible ? 'password' : 'text';
        toggleKeyVisibilityBtn.textContent = visible ? '显示' : '隐藏';
      });

      fetchModelsBtn.addEventListener('click', function () {
        const requestId = latestModelsRequestId + 1;
        latestModelsRequestId = requestId;
        resetModelSelect();
        setModelsStatus('loading', '拉取中…');
        vscode.postMessage({
          type: 'fetchModels',
          requestId: requestId,
          baseUrl: baseUrlInput.value,
          apiKey: apiKeyInput.value
        });
      });

      cfgModelSelect.addEventListener('change', function () {
        if (cfgModelSelect.value !== '') cfgModel.value = cfgModelSelect.value;
      });

      cfgHighlightColor.addEventListener('input', onHighlightTextInput);
      cfgHighlightPicker.addEventListener('input', function () {
        const normalized = normalizeHexColor(cfgHighlightPicker.value);
        cfgHighlightColor.value = normalized;
        setHighlightError(false);
        setHighlightCssColor(normalized);
      });
      for (let i = 0; i < HIGHLIGHT_PRESETS.length; i++) {
        const preset = HIGHLIGHT_PRESETS[i];
        const button = byId('preset' + preset.color.slice(1));
        button.style.backgroundColor = preset.color;
        button.addEventListener('click', function () {
          updateHighlightDraft(preset.color);
        });
      }

      testConnectionBtn.addEventListener('click', function () {
        const requestId = latestTestRequestId + 1;
        latestTestRequestId = requestId;
        testSpinner.hidden = false;
        setTestStatus('', '测试中…');
        vscode.postMessage({
          type: 'testConnection',
          requestId: requestId,
          baseUrl: baseUrlInput.value,
          apiKey: apiKeyInput.value,
          model: cfgModel.value,
          disableThinking: disableThinkingInput.checked
        });
      });

      settingsForm.addEventListener('submit', function (event) {
        event.preventDefault();
        submitSettings();
      });

      cancelSettingsBtn.addEventListener('click', function () {
        settingsDialog.close();
      });

      settingsDialog.addEventListener('close', function () {
        latestTestRequestId += 1;
        testSpinner.hidden = true;
        setTestStatus('', '');
        focusApiKeyOnOpen = false;
        setHighlightError(false);
        setHighlightCssColor(highlightColor);
        latestModelsRequestId += 1;
        resetModelSelect();
        setModelsStatus('', '');
        vscode.postMessage({ type: 'cancelFetchModels' });
        vscode.postMessage({ type: 'cancelTestConnection' });
      });

      settingsDialog.addEventListener('click', function (event) {
        if (event.target === settingsDialog) settingsDialog.close();
      });

      retryBtn.addEventListener('click', function () {
        const tab = currentTab();
        if (!tab) return;
        const side = tab.lastFailedSide;
        if (side === null) return;
        if (getTabText(tab, side) === '') {
          tab.lastFailedSide = null;
          setTabStatus(tab, 'idle', '就绪');
          return;
        }
        scheduleTranslation(tab, side, true, false);
      });

      window.addEventListener('message', function (event) {
        const msg = event.data;
        if (!msg || typeof msg.type !== 'string') return;

        switch (msg.type) {
          case 'init':
            applyInit(msg);
            break;
          case 'config':
            applyConfig(msg);
            break;
          case 'settingsData':
            applySettingsData(msg);
            break;
          case 'settingsSaved':
            if (msg.ok) {
              applyConfig(msg);
              if (settingsDialog.open) settingsDialog.close();
            } else {
              testSpinner.hidden = true;
              const saveMessage =
                typeof msg.message === 'string' && msg.message !== '' ? msg.message : '保存失败';
              if (saveMessage.indexOf('高亮颜色') !== -1) setHighlightError(true);
              setTestStatus('error', saveMessage);
            }
            break;
          case 'testConnectionResult': {
            if (msg.requestId !== latestTestRequestId) break;
            testSpinner.hidden = true;
            if (msg.ok) {
              const latency = Number(msg.latencyMs) || 0;
              const testedModel =
                typeof msg.model === 'string' && msg.model !== '' ? msg.model : cfgModel.value;
              const reply = typeof msg.reply === 'string' ? msg.reply : '';
              setTestStatus(
                'ok',
                '连接成功 · ' + latency + 'ms · ' + testedModel + ' · 回复: ' + reply,
              );
            } else {
              setTestStatus(
                'error',
                typeof msg.message === 'string' && msg.message !== '' ? msg.message : '连接测试失败',
              );
            }
            break;
          }
          case 'fetchModelsResult': {
            if (msg.requestId !== latestModelsRequestId) break;
            const models = Array.isArray(msg.models)
              ? msg.models.filter(function (item) { return typeof item === 'string' && item !== ''; })
              : [];
            if (msg.ok && models.length > 0) {
              populateModelSelect(models);
              setModelsStatus('', '已拉取 ' + models.length + ' 个模型');
            } else if (msg.ok) {
              resetModelSelect();
              setModelsStatus('error', '接口返回了空的模型列表。');
            } else {
              resetModelSelect();
              setModelsStatus(
                'error',
                typeof msg.message === 'string' && msg.message !== ''
                  ? msg.message
                  : '拉取模型失败',
              );
            }
            break;
          }
          case 'langDetected':
            {
              const tab = resolveMessageTab(msg);
              if (
                tab &&
                (msg.side === 'left' || msg.side === 'right') &&
                typeof msg.lang === 'string'
              ) {
                setTabLang(tab, msg.side, msg.lang);
                if (tab.id === activeTabId) {
                  if (msg.side === 'left') leftLangSelect.value = msg.lang;
                  else rightLangSelect.value = msg.lang;
                }
                scheduleSyncTabs();
              }
            }
            break;
          case 'fillLeft':
            if (typeof msg.text === 'string' && msg.text !== '') {
              applyFillLeft(msg.text);
            }
            break;
          case 'progress': {
            const tab = resolveMessageTab(msg);
            if (!tab || msg.revision !== tab.latestRevision || msg.sourceSide !== tab.latestSourceSide) break;
            const targetSide = otherSide(msg.sourceSide);
            if (typeof msg.text === 'string') setTabText(tab, targetSide, msg.text);
            const total = Number(msg.totalBatches) || 0;
            const done = Number(msg.completedBatches) || 0;
            const hits = Number(msg.cacheHits) || 0;
            const loadingText = total > 0 ? '翻译中 ' + done + '/' + total + ' 批' : '翻译中…';
            tab.loadingText = loadingText;
            if (tab.id === activeTabId && tab.loadingSide === targetSide) {
              setLoadingText(targetSide, loadingText);
            }
            let text = '翻译中';
            if (total > 0) text += ' ' + done + '/' + total + ' 批';
            else text += '…';
            if (hits > 0) text += ' · 缓存命中 ' + hits + ' 段';
            setTabStatus(tab, 'translating', text);
            scheduleSyncTabs();
            renderTabbar();
            break;
          }
          case 'result': {
            const tab = resolveMessageTab(msg);
            if (!tab || msg.revision !== tab.latestRevision || msg.sourceSide !== tab.latestSourceSide) break;
            clearTabLoading(tab);
            if (typeof msg.text === 'string') setTabText(tab, otherSide(msg.sourceSide), msg.text);
            const hits = Number(msg.cacheHits) || 0;
            const detectedLabel =
              typeof msg.detectedLang === 'string' && msg.detectedLang !== ''
                ? languageLabel(msg.detectedLang)
                : null;
            let text;
            if (msg.skipped) {
              text = detectedLabel !== null
                ? '已检测为 ' + detectedLabel + ' · 左右语言一致，已直接复制'
                : '已复制（左右语言一致）';
            } else {
              text = '就绪';
              if (detectedLabel !== null) text += ' · 已检测为 ' + detectedLabel;
              if (hits > 0) text += ' · 缓存命中 ' + hits + ' 段';
            }
            setTabStatus(tab, 'idle', text);
            scheduleSyncTabs();
            renderTabbar();
            break;
          }
          case 'error': {
            const tab = resolveMessageTab(msg);
            if (!tab || msg.revision !== tab.latestRevision || msg.sourceSide !== tab.latestSourceSide) break;
            clearTabLoading(tab);
            tab.lastFailedSide = msg.sourceSide;
            setTabStatus(
              tab,
              'error',
              '错误：' + (typeof msg.message === 'string' && msg.message !== '' ? msg.message : '翻译失败'),
            );
            renderTabbar();
            break;
          }
          case 'copied':
            flashCopyButton(msg.target === 'right' ? 'right' : 'left', msg.ok ? COPIED_LABEL : '复制失败');
            break;
          case 'apiKeyStatus':
            updateKeyInfo(Boolean(msg.apiKeySet), Boolean(msg.keyRequired));
            break;
          default:
            break;
        }
      });

      window.addEventListener('resize', syncBackdropWidths);
      window.addEventListener('keydown', function (event) {
        if ((event.key === 'Escape' || event.key === 'Esc') && !settingsDialog.open) {
          clearHighlight();
        }
      });
      if (typeof ResizeObserver === 'function') {
        const backdropObserver = new ResizeObserver(syncBackdropWidths);
        backdropObserver.observe(leftText);
        backdropObserver.observe(rightText);
      }

      updateStats();
      updateDebounceInfo();
      clearLoading();
      applyHighlightColor(highlightColor);
      syncBackdropWidths();
      refreshHighlights();
      vscode.postMessage({ type: 'ready' });
    })();
  </script>
</body>
</html>`;
}
