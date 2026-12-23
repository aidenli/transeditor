import * as vscode from 'vscode';
import {
  getApiKey,
  isValidHexColor,
  normalizeHexColor,
  readConfig,
  saveConfig,
  setApiKey,
  type SaveConfigInput,
} from './config';
import {
  fetchLlmModels,
  isLocalBaseUrl,
  LlmTranslationEngine,
  testLlmConnection,
} from './translator/engines/llm';
import { detectLanguage } from './translator/langDetect';
import { TranslationService } from './translator/service';
import { LANGUAGES } from './translator/types';
import { renderWebviewHtml } from './webview/html';

const LEFT_LANG_KEY = 'transeditor.leftLang';
const RIGHT_LANG_KEY = 'transeditor.rightLang';
const TABS_KEY = 'transeditor.tabs.v1';
const MAX_TABS = 20;
const DEFAULT_TAB_ID = 'tab-1';
const DEFAULT_LEFT_LANG = 'zh-Hans';
const DEFAULT_RIGHT_LANG = 'en';

interface SavedTab {
  id: string;
  leftText: string;
  rightText: string;
  leftLang: string;
  rightLang: string;
}

interface PersistedTabs {
  tabs: SavedTab[];
  activeTabId: string;
}

interface TranslateEntry {
  controller: AbortController;
  revision: number;
}

function isLanguageCode(value: unknown): value is string {
  return typeof value === 'string' && LANGUAGES.some((language) => language.code === value);
}

function normalizeLanguage(value: unknown, fallback: string): string {
  return isLanguageCode(value) ? value : fallback;
}

function isAbortError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError';
}

function parseTabs(value: unknown): PersistedTabs | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as { tabs?: unknown; activeTabId?: unknown };
  if (!Array.isArray(record.tabs)) return null;
  const tabs: SavedTab[] = [];
  const seen = new Set<string>();
  for (const item of record.tabs) {
    if (tabs.length >= MAX_TABS) break;
    if (typeof item !== 'object' || item === null) continue;
    const raw = item as Record<string, unknown>;
    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (id === '' || seen.has(id)) continue;
    seen.add(id);
    tabs.push({
      id,
      leftText: typeof raw.leftText === 'string' ? raw.leftText : '',
      rightText: typeof raw.rightText === 'string' ? raw.rightText : '',
      leftLang: normalizeLanguage(raw.leftLang, DEFAULT_LEFT_LANG),
      rightLang: normalizeLanguage(raw.rightLang, DEFAULT_RIGHT_LANG),
    });
  }
  if (tabs.length === 0) return null;
  const activeTabId =
    typeof record.activeTabId === 'string' && tabs.some((tab) => tab.id === record.activeTabId)
      ? record.activeTabId
      : tabs[0].id;
  return { tabs, activeTabId };
}

export class TransEditorPanel {
  private static current: TransEditorPanel | undefined;

  private readonly service = new TranslationService();
  private readonly messageListener: vscode.Disposable;
  private readonly configListener: vscode.Disposable;
  private ready = false;
  private disposed = false;
  private initialText = '';
  private leftLang: string;
  private rightLang: string;
  private tabs: SavedTab[] = [];
  private activeTabId = DEFAULT_TAB_ID;
  private readonly translateStates = new Map<string, TranslateEntry>();
  private testAbortController: AbortController | undefined;
  private modelsAbortController: AbortController | undefined;

  private constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly panel: vscode.WebviewPanel,
  ) {
    this.leftLang = normalizeLanguage(context.globalState.get(LEFT_LANG_KEY), DEFAULT_LEFT_LANG);
    this.rightLang = normalizeLanguage(context.globalState.get(RIGHT_LANG_KEY), DEFAULT_RIGHT_LANG);
    this.loadTabs();

    panel.webview.html = renderWebviewHtml(panel.webview);
    this.messageListener = panel.webview.onDidReceiveMessage((message: unknown) => {
      void this.handleMessage(message).catch((error: unknown) => {
        console.error('TransEditor: failed to handle webview message', error);
      });
    });
    this.configListener = vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration('transeditor')) return;
      void this.syncConfig().catch((error: unknown) => {
        console.error('TransEditor: failed to sync configuration', error);
      });
    });
    panel.onDidDispose(() => this.dispose());
  }

  static open(context: vscode.ExtensionContext, selectedText?: string): void {
    const existing = TransEditorPanel.current;
    if (existing) {
      if (selectedText !== undefined && selectedText !== '') existing.fillLeft(selectedText);
      existing.panel.reveal(existing.panel.viewColumn, false);
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'transeditor',
      'TransEditor',
      { viewColumn: vscode.ViewColumn.Beside, preserveFocus: false },
      { enableScripts: true, retainContextWhenHidden: true, localResourceRoots: [] },
    );
    const instance = new TransEditorPanel(context, panel);
    TransEditorPanel.current = instance;
    if (selectedText !== undefined && selectedText !== '') instance.fillLeft(selectedText);
  }

  static async promptApiKey(context: vscode.ExtensionContext): Promise<void> {
    const value = await vscode.window.showInputBox({
      title: 'TransEditor: LLM API Key',
      prompt: '输入 OpenAI 兼容接口的 API Key（留空并确认可清除已保存的 Key）',
      password: true,
      ignoreFocusOut: true,
    });
    if (value === undefined) return;
    const key = value.trim();
    await setApiKey(context, key);
    const config = readConfig();
    TransEditorPanel.current?.post({
      type: 'apiKeyStatus',
      apiKeySet: key !== '',
      keyRequired: !isLocalBaseUrl(config.llm.baseUrl),
    });
    vscode.window.showInformationMessage(
      key !== '' ? 'TransEditor: LLM API Key 已保存。' : 'TransEditor: LLM API Key 已清除。',
    );
  }

  private loadTabs(): void {
    const parsed = parseTabs(this.context.globalState.get(TABS_KEY));
    if (parsed) {
      this.tabs = parsed.tabs;
      this.activeTabId = parsed.activeTabId;
      const active = this.tabs.find((tab) => tab.id === this.activeTabId) ?? this.tabs[0];
      if (active) {
        this.leftLang = active.leftLang;
        this.rightLang = active.rightLang;
      }
      return;
    }
    this.tabs = [
      {
        id: DEFAULT_TAB_ID,
        leftText: '',
        rightText: '',
        leftLang: this.leftLang,
        rightLang: this.rightLang,
      },
    ];
    this.activeTabId = DEFAULT_TAB_ID;
    void this.persistTabs().catch(() => undefined);
  }

  private async persistTabs(): Promise<void> {
    const active = this.tabs.find((tab) => tab.id === this.activeTabId) ?? this.tabs[0];
    if (active) {
      this.leftLang = active.leftLang;
      this.rightLang = active.rightLang;
    }
    await this.context.globalState.update(TABS_KEY, {
      tabs: this.tabs.map((tab) => ({ ...tab })),
      activeTabId: this.activeTabId,
    });
    await Promise.all([
      this.context.globalState.update(LEFT_LANG_KEY, this.leftLang),
      this.context.globalState.update(RIGHT_LANG_KEY, this.rightLang),
    ]);
  }

  private fillLeft(text: string): void {
    if (!this.ready) {
      this.initialText = text;
      return;
    }
    this.post({ type: 'fillLeft', text });
  }

  private async getStatusMessage(): Promise<Record<string, unknown>> {
    const config = readConfig();
    const apiKey = await getApiKey(this.context);
    return {
      debounceMs: config.debounceMs,
      model: config.llm.model,
      baseUrl: config.llm.baseUrl,
      highlightColor: config.ui.highlightColor,
      apiKeySet: apiKey !== '',
      keyRequired: !isLocalBaseUrl(config.llm.baseUrl),
    };
  }

  private async syncConfig(): Promise<void> {
    const status = await this.getStatusMessage();
    if (this.disposed) return;
    this.post({ type: 'config', ...status });
  }

  private async handleMessage(raw: unknown): Promise<void> {
    if (typeof raw !== 'object' || raw === null) return;
    const message = raw as Record<string, unknown>;
    switch (message.type) {
      case 'ready':
        await this.handleReady();
        break;
      case 'translate':
        await this.handleTranslate(message);
        break;
      case 'cancel':
        this.cancelTab(message);
        break;
      case 'syncTabs':
        await this.handleSyncTabs(message);
        break;
      case 'setLang':
        await this.handleSetLang(message);
        break;
      case 'swap':
        await this.handleSwap(message);
        break;
      case 'copy':
        await this.handleCopy(message);
        break;
      case 'getSettings':
        await this.handleGetSettings();
        break;
      case 'saveSettings':
        await this.handleSaveSettings(message);
        break;
      case 'testConnection':
        await this.handleTestConnection(message);
        break;
      case 'cancelTestConnection':
        this.cancelTestConnection();
        break;
      case 'fetchModels':
        await this.handleFetchModels(message);
        break;
      case 'cancelFetchModels':
        this.cancelFetchModels();
        break;
      default:
        break;
    }
  }

  private cancelTab(message: Record<string, unknown>): void {
    const tabId = typeof message.tabId === 'string' && message.tabId !== '' ? message.tabId : DEFAULT_TAB_ID;
    const entry = this.translateStates.get(tabId);
    if (!entry) return;
    entry.controller.abort();
    this.translateStates.delete(tabId);
  }

  private cancelTestConnection(): void {
    this.testAbortController?.abort();
    this.testAbortController = undefined;
  }

  private cancelFetchModels(): void {
    this.modelsAbortController?.abort();
    this.modelsAbortController = undefined;
  }

  private async handleSyncTabs(message: Record<string, unknown>): Promise<void> {
    const parsed = parseTabs({ tabs: message.tabs, activeTabId: message.activeTabId });
    if (!parsed) return;
    this.tabs = parsed.tabs;
    this.activeTabId = parsed.activeTabId;
    const validIds = new Set(this.tabs.map((tab) => tab.id));
    for (const [tabId, entry] of Array.from(this.translateStates.entries())) {
      if (!validIds.has(tabId)) {
        entry.controller.abort();
        this.translateStates.delete(tabId);
      }
    }
    await this.persistTabs();
  }

  private async handleFetchModels(message: Record<string, unknown>): Promise<void> {
    const requestId = typeof message.requestId === 'number' ? message.requestId : 0;
    const baseUrl = typeof message.baseUrl === 'string' ? message.baseUrl : '';
    const apiKey = typeof message.apiKey === 'string' ? message.apiKey : '';

    this.modelsAbortController?.abort();
    const controller = new AbortController();
    this.modelsAbortController = controller;

    try {
      const models = await fetchLlmModels({ baseUrl, apiKey, signal: controller.signal });
      if (controller.signal.aborted || this.modelsAbortController !== controller || this.disposed) {
        return;
      }
      this.post({ type: 'fetchModelsResult', requestId, ok: true, models });
    } catch (error) {
      if (controller.signal.aborted || this.modelsAbortController !== controller || this.disposed) {
        return;
      }
      this.post({
        type: 'fetchModelsResult',
        requestId,
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (this.modelsAbortController === controller) this.modelsAbortController = undefined;
    }
  }

  private async handleGetSettings(): Promise<void> {
    const config = readConfig();
    const apiKey = await getApiKey(this.context);
    if (this.disposed) return;
    this.post({
      type: 'settingsData',
      ...this.toSettingsData(config, apiKey),
    });
  }

  private toSettingsData(
    config: ReturnType<typeof readConfig>,
    apiKey: string,
  ): Record<string, unknown> {
    return {
      baseUrl: config.llm.baseUrl,
      apiKey,
      model: config.llm.model,
      systemPrompt: config.llm.systemPrompt,
      disableThinking: config.llm.disableThinking,
      highlightColor: config.ui.highlightColor,
      debounceMs: config.debounceMs,
      concurrency: config.concurrency,
      maxCharsPerBatch: config.llm.maxCharsPerBatch,
    };
  }

  private async handleSaveSettings(message: Record<string, unknown>): Promise<void> {
    try {
      const config = readConfig();
      const baseUrl = typeof message.baseUrl === 'string' ? message.baseUrl.trim() : config.llm.baseUrl;
      const model = typeof message.model === 'string' ? message.model.trim() : config.llm.model;
      const highlightColor =
        typeof message.highlightColor === 'string'
          ? message.highlightColor
          : config.ui.highlightColor;
      if (!isValidHexColor(highlightColor)) {
        throw new Error('高亮颜色格式无效，请使用 #RRGGBB 或 #RGB。');
      }
      let parsed: URL;
      try {
        parsed = new URL(baseUrl);
      } catch {
        throw new Error('接口地址无效，请填写以 http:// 或 https:// 开头的完整地址。');
      }
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error('接口地址无效，仅支持 http:// 或 https:// 地址。');
      }
      if (model === '') throw new Error('模型名称不能为空。');

      const input: SaveConfigInput = {
        baseUrl,
        model,
        systemPrompt:
          typeof message.systemPrompt === 'string' ? message.systemPrompt : config.llm.systemPrompt,
        disableThinking:
          typeof message.disableThinking === 'boolean'
            ? message.disableThinking
            : config.llm.disableThinking,
        apiKey: typeof message.apiKey === 'string' ? message.apiKey : await getApiKey(this.context),
        debounceMs: typeof message.debounceMs === 'number' ? message.debounceMs : config.debounceMs,
        concurrency: typeof message.concurrency === 'number' ? message.concurrency : config.concurrency,
        maxCharsPerBatch:
          typeof message.maxCharsPerBatch === 'number'
            ? message.maxCharsPerBatch
            : config.llm.maxCharsPerBatch,
        highlightColor: normalizeHexColor(highlightColor),
      };
      await saveConfig(this.context, input);
      const status = await this.getStatusMessage();
      if (this.disposed) return;
      this.post({ type: 'settingsSaved', ok: true, ...status });
    } catch (error) {
      if (this.disposed) return;
      this.post({
        type: 'settingsSaved',
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async handleTestConnection(message: Record<string, unknown>): Promise<void> {
    const requestId = typeof message.requestId === 'number' ? message.requestId : 0;
    const baseUrl = typeof message.baseUrl === 'string' ? message.baseUrl : '';
    const model = typeof message.model === 'string' ? message.model : '';
    const apiKey = typeof message.apiKey === 'string' ? message.apiKey : '';
    const disableThinking =
      typeof message.disableThinking === 'boolean'
        ? message.disableThinking
        : readConfig().llm.disableThinking;

    this.testAbortController?.abort();
    const controller = new AbortController();
    this.testAbortController = controller;

    try {
      const result = await testLlmConnection({
        baseUrl,
        model,
        apiKey,
        disableThinking,
        signal: controller.signal,
      });
      if (controller.signal.aborted || this.testAbortController !== controller || this.disposed) {
        return;
      }
      this.post({
        type: 'testConnectionResult',
        requestId,
        ok: true,
        latencyMs: result.latencyMs,
        model: result.model,
        reply: result.reply,
      });
    } catch (error) {
      if (controller.signal.aborted || this.testAbortController !== controller || this.disposed) {
        return;
      }
      this.post({
        type: 'testConnectionResult',
        requestId,
        ok: false,
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (this.testAbortController === controller) this.testAbortController = undefined;
    }
  }

  private async handleReady(): Promise<void> {
    if (this.disposed) return;
    const status = await this.getStatusMessage();
    if (this.disposed) return;

    this.ready = true;
    const initialText = this.initialText;
    this.initialText = '';
    this.post({
      type: 'init',
      ...status,
      tabs: this.tabs.map((tab) => ({ ...tab })),
      activeTabId: this.activeTabId,
      leftLang: this.leftLang,
      rightLang: this.rightLang,
      initialText,
    });
  }

  private async handleTranslate(message: Record<string, unknown>): Promise<void> {
    const revision = typeof message.revision === 'number' ? message.revision : NaN;
    const sourceSide =
      message.sourceSide === 'right' ? 'right' : message.sourceSide === 'left' ? 'left' : undefined;
    if (!Number.isFinite(revision) || sourceSide === undefined) return;

    const tabId = typeof message.tabId === 'string' && message.tabId !== '' ? message.tabId : DEFAULT_TAB_ID;
    const text = typeof message.text === 'string' ? message.text : '';
    const existingTargetText =
      typeof message.existingTargetText === 'string' ? message.existingTargetText : '';
    let from = typeof message.from === 'string' ? message.from : '';
    const to = typeof message.to === 'string' ? message.to : '';
    const autoDetect = message.autoDetect === true;

    const tab = this.tabs.find((item) => item.id === tabId);
    if (tab) {
      if (sourceSide === 'left') {
        tab.leftText = text;
        if (isLanguageCode(from)) tab.leftLang = from;
        if (isLanguageCode(to)) tab.rightLang = to;
      } else {
        tab.rightText = text;
        if (isLanguageCode(from)) tab.rightLang = from;
        if (isLanguageCode(to)) tab.leftLang = to;
      }
    }

    // A newer request for this tab always cancels that tab's previous request only.
    this.translateStates.get(tabId)?.controller.abort();
    const controller = new AbortController();
    const entry: TranslateEntry = { controller, revision };
    this.translateStates.set(tabId, entry);

    const config = readConfig();
    const isCurrent = (): boolean =>
      !controller.signal.aborted &&
      !this.disposed &&
      this.translateStates.get(tabId) === entry;
    const maxCharsPerBatch = config.llm.maxCharsPerBatch;
    let detectedLang: string | null = null;

    try {
      if (autoDetect && text.trim() !== '') {
        const detected = detectLanguage(text);
        if (detected !== null) {
          detectedLang = detected;
          if (detected !== from) {
            from = detected;
            if (tab) {
              if (sourceSide === 'left') tab.leftLang = detected;
              else tab.rightLang = detected;
            } else if (tabId === this.activeTabId) {
              if (sourceSide === 'left') this.leftLang = detected;
              else this.rightLang = detected;
            }
            this.post({ type: 'langDetected', tabId, side: sourceSide, lang: detected });
            await this.persistTabs().catch(() => undefined);
            if (!isCurrent()) return;
          }
        }
      }

      const engine = new LlmTranslationEngine({
        baseUrl: config.llm.baseUrl,
        model: config.llm.model,
        systemPrompt: config.llm.systemPrompt,
        disableThinking: config.llm.disableThinking,
        apiKey: await getApiKey(this.context),
      });
      if (!isCurrent()) return;

      const result = await this.service.translateDocument({
        text,
        from,
        to,
        engine,
        signal: controller.signal,
        concurrency: config.concurrency,
        maxCharsPerBatch,
        existingTargetText,
        onProgress: (progress) => {
          if (!isCurrent()) return;
          this.post({ type: 'progress', tabId, revision, sourceSide, ...progress });
        },
      });
      if (!isCurrent()) return;
      const targetTab = this.tabs.find((item) => item.id === tabId);
      if (targetTab) {
        if (sourceSide === 'left') targetTab.rightText = result.text;
        else targetTab.leftText = result.text;
        await this.persistTabs().catch(() => undefined);
      }
      if (!isCurrent()) return;
      this.post({
        type: 'result',
        tabId,
        revision,
        sourceSide,
        text: result.text,
        cacheHits: result.cacheHits,
        translatedParagraphs: result.translatedParagraphs,
        skipped: result.skippedReason === 'same-language',
        detectedLang,
      });
    } catch (error) {
      if (!isCurrent() || isAbortError(error)) return;
      this.post({
        type: 'error',
        tabId,
        revision,
        sourceSide,
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (this.translateStates.get(tabId) === entry) this.translateStates.delete(tabId);
    }
  }

  private async handleSetLang(message: Record<string, unknown>): Promise<void> {
    if (!isLanguageCode(message.lang)) return;
    if (message.side !== 'left' && message.side !== 'right') return;
    const tab = this.tabs.find((item) => item.id === this.activeTabId);
    if (tab) {
      if (message.side === 'left') tab.leftLang = message.lang;
      else tab.rightLang = message.lang;
    } else if (message.side === 'left') {
      this.leftLang = message.lang;
    } else {
      this.rightLang = message.lang;
    }
    await this.persistTabs();
  }

  private async handleSwap(message: Record<string, unknown>): Promise<void> {
    if (!isLanguageCode(message.leftLang) || !isLanguageCode(message.rightLang)) return;
    const tab = this.tabs.find((item) => item.id === this.activeTabId);
    if (tab) {
      tab.leftLang = message.leftLang;
      tab.rightLang = message.rightLang;
    }
    this.leftLang = message.leftLang;
    this.rightLang = message.rightLang;
    await this.persistTabs();
  }

  private async handleCopy(message: Record<string, unknown>): Promise<void> {
    const target = message.target === 'right' ? 'right' : 'left';
    let ok = false;
    if (typeof message.text === 'string') {
      try {
        await vscode.env.clipboard.writeText(message.text);
        ok = true;
      } catch {
        ok = false;
      }
    }
    this.post({ type: 'copied', target, ok });
  }

  private post(message: unknown): void {
    if (this.disposed) return;
    void Promise.resolve(this.panel.webview.postMessage(message)).catch(() => undefined);
  }

  private dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const entry of this.translateStates.values()) entry.controller.abort();
    this.translateStates.clear();
    this.testAbortController?.abort();
    this.testAbortController = undefined;
    this.modelsAbortController?.abort();
    this.modelsAbortController = undefined;
    this.messageListener.dispose();
    this.configListener.dispose();
    if (TransEditorPanel.current === this) TransEditorPanel.current = undefined;
  }
}
