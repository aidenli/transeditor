import test from 'node:test';
import assert from 'node:assert/strict';
import { createContext, runInContext } from 'node:vm';
import type { Webview } from 'vscode';
import { renderWebviewHtml } from '../src/webview/html';

type Listener = (event: any) => void;

class FakeElement {
  value = '';
  type = '';
  checked = false;
  title = '';
  hidden = false;
  open = false;
  disabled = false;
  className = '';
  focusCalls = 0;
  tagName = '';
  selectionStart = 0;
  selectionEnd = 0;
  scrollTop = 0;
  scrollLeft = 0;
  scrollHeight = 0;
  clientHeight = 0;
  clientWidth = 0;
  offsetTop = 0;
  private textValue = '';
  readonly children: FakeElement[] = [];
  readonly scrollCalls: Array<{ top: number; behavior: string }> = [];
  readonly style: Record<string, any> = {
    setProperty: (key: string, value: string): void => {
      this.style[key] = value;
    },
  };
  readonly options: Array<{ value: string; textContent: string }> = [];
  readonly listeners: Record<string, Listener[]> = {};
  readonly classList = {
    add: (name: string): void => {
      if (this.classList.contains(name)) return;
      this.className = (this.className + ' ' + name).trim();
    },
    remove: (name: string): void => {
      this.className = this.className.split(' ').filter((item) => item !== '' && item !== name).join(' ');
    },
    contains: (name: string): boolean => this.className.split(' ').includes(name),
    toggle: (name: string, force?: boolean): void => {
      const on = force === undefined ? !this.classList.contains(name) : force;
      if (on) this.classList.add(name);
      else this.classList.remove(name);
    },
  };

  constructor(readonly id: string) {}

  addEventListener(type: string, listener: Listener): void {
    (this.listeners[type] ??= []).push(listener);
  }

  dispatch(type: string, event: Record<string, unknown> = {}): void {
    for (const listener of [...(this.listeners[type] ?? [])]) listener(event);
  }

  focus(): void {
    this.focusCalls += 1;
  }

  showModal(): void {
    this.open = true;
  }

  get textContent(): string {
    return this.textValue;
  }

  set textContent(value: string) {
    this.textValue = value;
    this.children.length = 0;
  }

  appendChild(child: FakeElement): void {
    this.children.push(child);
    this.textValue += child.textContent;
  }

  scrollTo(options: { top?: number; behavior?: string } = {}): void {
    this.scrollCalls.push({ top: options.top ?? 0, behavior: options.behavior ?? 'auto' });
  }

  close(): void {
    if (!this.open) return;
    this.open = false;
    this.dispatch('close', {});
  }
}

interface WebviewHarness {
  readonly posted: Array<Record<string, unknown>>;
  el(id: string): FakeElement;
  send(message: Record<string, unknown>): void;
  dispatchWindow(type: string, event?: Record<string, unknown>): void;
  translates(): Array<Record<string, unknown>>;
  cancels(): Array<Record<string, unknown>>;
}

function createWebview(): WebviewHarness {
  const html = renderWebviewHtml({ cspSource: 'test' } as unknown as Webview);
  const start = html.indexOf('>', html.indexOf('<script nonce="')) + 1;
  const script = html.slice(start, html.indexOf('</script>', start));

  const elements = new Map<string, FakeElement>();
  for (const match of html.matchAll(/id="([^"]+)"/g)) {
    elements.set(match[1], new FakeElement(match[1]));
  }
  const root = new FakeElement('html');
  elements.set('html', root);
  for (const id of ['leftLang', 'rightLang']) {
    const select = elements.get(id) as FakeElement;
    const block = html.match(new RegExp(`<select id="${id}"[^>]*>([\\s\\S]*?)</select>`))?.[1] ?? '';
    for (const match of block.matchAll(/<option value="([^"]+)">([^<]*)<\/option>/g)) {
      select.options.push({ value: match[1], textContent: match[2] });
    }
    select.value = select.options[0].value;
  }

  const posted: Array<Record<string, unknown>> = [];
  const windowListeners: Record<string, Array<(event: any) => void>> = {};
  const sandbox = {
    document: {
      getElementById: (id: string) => elements.get(id) ?? null,
      createElement: (tagName: string) => {
        const node = new FakeElement('');
        node.tagName = tagName;
        return node;
      },
      createTextNode: (text: string) => {
        const node = new FakeElement('');
        node.textContent = text;
        return node;
      },
      documentElement: root,
    },
    window: {
      addEventListener: (type: string, listener: (event: any) => void) => {
        (windowListeners[type] ??= []).push(listener);
      },
    },
    acquireVsCodeApi: () => ({
      postMessage: (message: Record<string, unknown>) =>
        posted.push(JSON.parse(JSON.stringify(message)) as Record<string, unknown>),
    }),
    setTimeout,
    clearTimeout,
    Number,
    Array,
    Boolean,
    String,
    console,
  };
  runInContext(script, createContext(sandbox));

  return {
    posted,
    el: (id: string) => elements.get(id) as FakeElement,
    send: (message: Record<string, unknown>) => {
      for (const listener of windowListeners.message ?? []) listener({ data: message });
    },
    dispatchWindow: (type: string, event: Record<string, unknown> = {}) => {
      for (const listener of windowListeners[type] ?? []) listener(event);
    },
    translates: () => posted.filter((message) => message.type === 'translate'),
    cancels: () => posted.filter((message) => message.type === 'cancel'),
  };
}

function initWebview(webview: WebviewHarness, debounceMs = 10): void {
  webview.send({
    type: 'init',
    debounceMs,
    model: 'm',
    baseUrl: 'http://localhost:11434/v1',
    apiKeySet: false,
    keyRequired: false,
    leftLang: 'zh-Hans',
    rightLang: 'en',
    initialText: '',
  });
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test('clearing all text sends cancel, bumps revision and drops pending work', async () => {
  const webview = createWebview();
  initWebview(webview);
  assert.deepEqual(webview.posted[0], { type: 'ready' });

  webview.el('leftText').value = 'hello';
  webview.el('leftText').dispatch('input', { isComposing: false });
  await delay(30);
  assert.equal(webview.translates().length, 1);
  assert.equal(webview.translates()[0].revision, 1);
  assert.equal(webview.cancels().length, 0);

  // Delete-all while a debounce is pending: cancel is sent and nothing is translated.
  webview.el('leftText').value = 'pending';
  webview.el('leftText').dispatch('input', { isComposing: false });
  webview.el('leftText').value = '';
  webview.el('leftText').dispatch('input', { isComposing: false });
  assert.deepEqual(webview.posted.at(-1), { type: 'cancel', tabId: 'tab-1' });
  assert.equal(webview.el('rightText').value, '');
  await delay(30);
  assert.equal(webview.translates().length, 1);

  // Revision 2 belonged to the discarded pending edit, then cancel bumped to 3.
  webview.el('leftText').value = 'next';
  webview.el('leftText').dispatch('input', { isComposing: false });
  await delay(30);
  assert.equal(webview.translates().length, 2);
  assert.equal(webview.translates()[1].revision, 4);
});

test('clear button and swap send cancel and invalidate pending work', async () => {
  const webview = createWebview();
  initWebview(webview);

  webview.el('leftText').value = 'hello';
  webview.el('leftText').dispatch('input', { isComposing: false });
  await delay(30);
  assert.equal(webview.translates().at(-1)?.revision, 1);

  webview.el('leftClear').dispatch('click');
  assert.deepEqual(webview.posted.at(-1), { type: 'cancel', tabId: 'tab-1' });
  assert.equal(webview.cancels().length, 1);
  assert.equal(webview.el('leftText').value, '');

  webview.el('rightText').value = 'right';
  webview.el('rightText').dispatch('input', { isComposing: false });
  await delay(30);
  assert.equal(webview.translates().at(-1)?.revision, 3);
  assert.equal(webview.translates().length, 2);

  // Swap posts cancel first, then the language swap.
  webview.el('swapBtn').dispatch('click');
  assert.deepEqual(webview.posted.at(-2), { type: 'cancel', tabId: 'tab-1' });
  assert.deepEqual(webview.posted.at(-1), { type: 'swap', leftLang: 'en', rightLang: 'zh-Hans' });
  assert.equal(webview.cancels().length, 2);
  assert.equal(webview.el('leftText').value, 'right');
  assert.equal(webview.el('rightText').value, '');

  // Swap while a debounce is pending: cancel is sent and the timer never fires.
  webview.el('leftText').value = 'waiting';
  webview.el('leftText').dispatch('input', { isComposing: false });
  webview.el('swapBtn').dispatch('click');
  assert.equal(webview.cancels().length, 3);
  await delay(30);
  assert.equal(webview.translates().length, 2);

  // The next edit still translates, with a revision past both swaps.
  webview.el('leftText').value = 'again';
  webview.el('leftText').dispatch('input', { isComposing: false });
  await delay(30);
  assert.equal(webview.translates().length, 3);
  assert.ok((webview.translates().at(-1)?.revision as number) > 3);
});

test('fillLeft translates immediately with autoDetect true', () => {
  const webview = createWebview();
  initWebview(webview);
  webview.send({ type: 'fillLeft', text: 'Selected text' });
  const translate = webview.translates().at(-1);
  assert.ok(translate);
  assert.equal(translate.sourceSide, 'left');
  assert.equal(translate.text, 'Selected text');
  assert.equal(translate.autoDetect, true);
});

test('autoDetect flags, langDetected sync, copy hint and manual language switches', async () => {
  const webview = createWebview();
  initWebview(webview);

  // Typing in the left pane asks the extension to auto-detect.
  webview.el('leftText').value = 'Hello world.';
  webview.el('leftText').dispatch('input', { isComposing: false });
  await delay(30);
  assert.equal(webview.translates().length, 1);
  assert.equal(webview.translates()[0].autoDetect, true);
  assert.equal(webview.translates()[0].sourceSide, 'left');
  assert.equal(webview.translates()[0].from, 'zh-Hans');
  assert.equal(webview.translates()[0].to, 'en');

  // Detection updates the source dropdown locally without firing setLang.
  const setLangBefore = webview.posted.filter((message) => message.type === 'setLang').length;
  webview.send({ type: 'langDetected', side: 'left', lang: 'en' });
  assert.equal(webview.el('leftLang').value, 'en');
  assert.equal(webview.posted.filter((message) => message.type === 'setLang').length, setLangBefore);

  // Same-language result copies the source text and shows the detection hint.
  webview.send({
    type: 'result',
    revision: 1,
    sourceSide: 'left',
    text: 'Hello world.',
    cacheHits: 0,
    translatedParagraphs: 0,
    skipped: true,
    detectedLang: 'en',
  });
  assert.equal(webview.el('rightText').value, 'Hello world.');
  assert.equal(webview.el('statusText').textContent, '已检测为 English · 左右语言一致，已直接复制');

  // Manually switching the right pane immediately translates left -> right with autoDetect false.
  webview.el('rightLang').value = 'zh-Hans';
  webview.el('rightLang').dispatch('change');
  assert.equal(webview.translates().length, 2);
  const second = webview.translates()[1];
  assert.equal(second.autoDetect, false);
  assert.equal(second.sourceSide, 'left');
  assert.equal(second.from, 'en');
  assert.equal(second.to, 'zh-Hans');
  assert.equal(webview.posted.some((m) => m.type === 'setLang' && m.side === 'right' && m.lang === 'zh-Hans'), true);

  // Normal result with detected language and cache hits.
  webview.send({
    type: 'result',
    revision: second.revision,
    sourceSide: 'left',
    text: '你好，世界。',
    cacheHits: 2,
    translatedParagraphs: 1,
    skipped: false,
    detectedLang: 'en',
  });
  assert.equal(webview.el('rightText').value, '你好，世界。');
  assert.equal(webview.el('statusText').textContent, '就绪 · 已检测为 English · 缓存命中 2 段');

  // Switching the left pane now immediately translates right -> left with autoDetect false.
  webview.el('leftLang').value = 'ja';
  webview.el('leftLang').dispatch('change');
  assert.equal(webview.translates().length, 3);
  const third = webview.translates()[2];
  assert.equal(third.autoDetect, false);
  assert.equal(third.sourceSide, 'right');
  assert.equal(third.from, 'zh-Hans');
  assert.equal(third.to, 'ja');

  // Retrying an error respects the current dropdowns (autoDetect false).
  webview.send({ type: 'error', revision: third.revision, sourceSide: 'right', message: 'boom' });
  webview.el('retryBtn').dispatch('click');
  assert.equal(webview.translates().length, 4);
  const retry = webview.translates()[3];
  assert.equal(retry.autoDetect, false);
  assert.equal(retry.sourceSide, 'right');
  assert.equal(webview.el('retryBtn').hidden, true);

  // A copy without a detected language uses the plain copy hint.
  webview.send({
    type: 'result',
    revision: retry.revision,
    sourceSide: 'right',
    text: 'Hello world.',
    cacheHits: 0,
    translatedParagraphs: 0,
    skipped: true,
    detectedLang: null,
  });
  assert.equal(webview.el('statusText').textContent, '已复制（左右语言一致）');
});

test('unified settings dialog loads, tests connection, saves and cancels on close', () => {
  const webview = createWebview();
  initWebview(webview);

  // No standalone API Key button remains; 设置 asks the host for settings.
  assert.equal(webview.el('apiKeyBtn'), undefined);
  webview.el('settingsBtn').dispatch('click');
  assert.deepEqual(webview.posted.at(-1), { type: 'getSettings' });
  assert.equal(webview.el('settingsDialog').open, false);

  webview.send({
    type: 'settingsData',
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-test',
    model: 'gpt-4o-mini',
    systemPrompt: 'Translate precisely.',
    disableThinking: true,
    highlightColor: '#FDE68A',
    debounceMs: 1000,
    concurrency: 2,
    maxCharsPerBatch: 3000,
  });
  const dialog = webview.el('settingsDialog');
  assert.equal(dialog.open, true);
  assert.equal(webview.el('baseUrlInput').value, 'https://api.example.com/v1');
  assert.equal(webview.el('apiKeyInput').value, 'sk-test');
  assert.equal(webview.el('apiKeyInput').type, 'password');
  assert.equal(webview.el('cfgModel').value, 'gpt-4o-mini');
  assert.equal(webview.el('systemPromptInput').value, 'Translate precisely.');
  assert.equal(webview.el('disableThinkingInput').checked, true);
  assert.equal(webview.el('cfgHighlightPicker').value, '#FDE68A');
  assert.equal(webview.el('cfgHighlightColor').value, '#FDE68A');
  assert.equal(webview.el('html').style['--hl-rgb'], '253, 230, 138');
  assert.equal(webview.el('debounceInput').value, '1000');
  assert.equal(webview.el('maxCharsInput').value, '3000');
  assert.equal(webview.el('concurrencyInput').value, '2');

  // API key visibility toggle.
  webview.el('toggleKeyVisibility').dispatch('click');
  assert.equal(webview.el('apiKeyInput').type, 'text');
  assert.equal(webview.el('toggleKeyVisibility').textContent, '隐藏');
  webview.el('toggleKeyVisibility').dispatch('click');
  assert.equal(webview.el('apiKeyInput').type, 'password');
  assert.equal(webview.el('toggleKeyVisibility').textContent, '显示');

  // Test connection sends the unsaved form values with an incrementing request id.
  webview.el('testConnectionBtn').dispatch('click');
  assert.equal(webview.el('testSpinner').hidden, false);
  assert.deepEqual(webview.posted.at(-1), {
    type: 'testConnection',
    requestId: 1,
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-test',
    model: 'gpt-4o-mini',
    disableThinking: true,
  });
  assert.equal(webview.el('testStatus').textContent, '测试中…');
  webview.send({
    type: 'testConnectionResult',
    requestId: 99,
    ok: true,
    latencyMs: 1,
    model: 'stale',
    reply: 'STALE',
  });
  assert.equal(webview.el('testStatus').textContent, '测试中…');
  webview.send({
    type: 'testConnectionResult',
    requestId: 1,
    ok: true,
    latencyMs: 123,
    model: 'gpt-4o-mini',
    reply: 'OK',
  });
  assert.equal(webview.el('testStatus').textContent, '连接成功 · 123ms · gpt-4o-mini · 回复: OK');
  assert.equal(webview.el('testStatus').className, 'test-status ok');
  assert.equal(webview.el('testSpinner').hidden, true);

  // Failure feedback is red and shows the concrete error.
  webview.el('disableThinkingInput').checked = false;
  webview.el('testConnectionBtn').dispatch('click');
  assert.equal(webview.el('testSpinner').hidden, false);
  assert.deepEqual(webview.posted.at(-1), {
    type: 'testConnection',
    requestId: 2,
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-test',
    model: 'gpt-4o-mini',
    disableThinking: false,
  });
  webview.send({
    type: 'testConnectionResult',
    requestId: 2,
    ok: false,
    message: '连接测试失败：HTTP 401 Unauthorized',
  });
  assert.equal(webview.el('testStatus').textContent, '连接测试失败：HTTP 401 Unauthorized');
  assert.equal(webview.el('testStatus').className, 'test-status error');
  assert.equal(webview.el('testSpinner').hidden, true);

  // Save sends numeric values; success refreshes the top bar and closes the dialog.
  webview.el('baseUrlInput').value = 'https://saved.example.com/v1';
  webview.el('apiKeyInput').value = 'sk-saved';
  webview.el('cfgModel').value = 'saved-model';
  webview.el('systemPromptInput').value = 'saved prompt';
  webview.el('debounceInput').value = '1500';
  webview.el('maxCharsInput').value = '4000';
  webview.el('concurrencyInput').value = '3';
  let prevented = false;
  webview.el('settingsForm').dispatch('submit', {
    preventDefault: () => {
      prevented = true;
    },
  });
  assert.equal(prevented, true);
  assert.deepEqual(webview.posted.at(-1), {
    type: 'saveSettings',
    baseUrl: 'https://saved.example.com/v1',
    apiKey: 'sk-saved',
    model: 'saved-model',
    systemPrompt: 'saved prompt',
    disableThinking: false,
    highlightColor: '#FDE68A',
    debounceMs: 1500,
    maxCharsPerBatch: 4000,
    concurrency: 3,
  });
  webview.send({
    type: 'settingsSaved',
    ok: true,
    debounceMs: 1500,
    model: 'saved-model',
    baseUrl: 'https://saved.example.com/v1',
    apiKeySet: true,
    keyRequired: true,
    highlightColor: '#BBF7D0',
  });
  assert.equal(dialog.open, false);
  assert.equal(webview.el('modelInfo').textContent, 'LLM: saved-model');
  assert.equal(webview.el('debounceInfo').textContent, '防抖 1500ms');
  assert.equal(webview.el('keyInfo').textContent, 'API Key 已设置');
  assert.ok(webview.el('keyInfo').className.includes('chip-button'));
  assert.equal(webview.el('html').style['--hl-rgb'], '187, 247, 208');
  assert.deepEqual(webview.posted.at(-1), { type: 'cancelTestConnection' });

  // Clicking the key chip opens settings and focuses API Key; save errors stay visible.
  const focusBefore = webview.el('apiKeyInput').focusCalls;
  webview.el('keyInfo').dispatch('click');
  assert.deepEqual(webview.posted.at(-1), { type: 'getSettings' });
  webview.send({
    type: 'settingsData',
    baseUrl: 'https://saved.example.com/v1',
    apiKey: 'sk-saved',
    model: 'saved-model',
    systemPrompt: 'saved prompt',
    disableThinking: false,
    highlightColor: '#BBF7D0',
    debounceMs: 1500,
    concurrency: 3,
    maxCharsPerBatch: 4000,
  });
  assert.equal(dialog.open, true);
  assert.equal(webview.el('disableThinkingInput').checked, false);
  assert.equal(webview.el('cfgHighlightColor').value, '#BBF7D0');
  assert.equal(webview.el('apiKeyInput').focusCalls, focusBefore + 1);
  webview.el('settingsForm').dispatch('submit', { preventDefault: () => {} });
  webview.send({ type: 'settingsSaved', ok: false, message: '接口地址无效' });
  assert.equal(dialog.open, true);
  assert.equal(webview.el('testStatus').textContent, '接口地址无效');
  assert.equal(webview.el('testStatus').className, 'test-status error');

  // Cancelling closes the dialog and cancels any in-flight connection test.
  const cancelCountBefore = webview.posted.filter((m) => m.type === 'cancelTestConnection').length;
  webview.el('cancelSettingsBtn').dispatch('click');
  assert.equal(dialog.open, false);
  assert.equal(
    webview.posted.filter((m) => m.type === 'cancelTestConnection').length,
    cancelCountBefore + 1,
  );
  assert.equal(webview.el('testSpinner').hidden, true);
});

test('loading state tracks the target pane and clears on every exit path', async () => {
  const webview = createWebview();
  initWebview(webview, 10);
  const loading = (side: 'left' | 'right'): boolean =>
    webview.el(`${side}Pane`).classList.contains('is-loading');

  // Debounce wait does not show loading; sending the request does.
  webview.el('leftText').value = 'hello';
  webview.el('leftText').dispatch('input', { isComposing: false });
  assert.equal(loading('right'), false);
  assert.equal(loading('left'), false);
  assert.equal(webview.el('statusText').textContent, '防抖等待…');
  await delay(30);
  assert.equal(loading('right'), true);
  assert.equal(loading('left'), false);
  assert.equal(webview.el('rightLoading').hidden, false);
  assert.equal(webview.el('rightLoadingText').textContent, '翻译中…');
  assert.equal(webview.el('statusDot').className, 'status-dot status-translating');
  const first = webview.translates().at(-1);
  assert.ok(first);

  // Progress updates the inline badge text.
  webview.send({
    type: 'progress',
    revision: first.revision,
    sourceSide: 'left',
    text: '你',
    completedBatches: 1,
    totalBatches: 3,
    cacheHits: 0,
    translatedParagraphs: 0,
  });
  assert.equal(webview.el('rightLoadingText').textContent, '翻译中 1/3 批');

  // 1) Matching result clears loading on both panes.
  webview.send({
    type: 'result',
    revision: first.revision,
    sourceSide: 'left',
    text: '你好',
    cacheHits: 0,
    translatedParagraphs: 1,
    skipped: false,
    detectedLang: null,
  });
  assert.equal(loading('right'), false);
  assert.equal(loading('left'), false);
  assert.equal(webview.el('rightLoading').hidden, true);
  assert.equal(webview.el('rightText').value, '你好');
  assert.equal(webview.el('statusText').textContent, '就绪');

  // 2) Matching error clears loading.
  webview.el('leftText').value = 'again';
  webview.el('leftText').dispatch('keydown', {
    key: 'Enter',
    ctrlKey: true,
    isComposing: false,
    preventDefault: () => {},
  });
  assert.equal(loading('right'), true);
  assert.equal(webview.el('rightLoadingText').textContent, '翻译中…');
  const second = webview.translates().at(-1);
  assert.ok(second);
  webview.send({ type: 'error', revision: second.revision, sourceSide: 'left', message: 'boom' });
  assert.equal(loading('right'), false);
  assert.equal(webview.el('rightLoading').hidden, true);
  assert.equal(webview.el('statusText').textContent, '错误：boom');

  // 3) Entering a new debounce wait clears loading immediately.
  webview.el('leftText').dispatch('keydown', {
    key: 'Enter',
    ctrlKey: true,
    isComposing: false,
    preventDefault: () => {},
  });
  assert.equal(loading('right'), true);
  webview.el('leftText').value = 'typing';
  webview.el('leftText').dispatch('input', { isComposing: false });
  assert.equal(loading('right'), false);
  assert.equal(webview.el('rightLoading').hidden, true);
  assert.equal(webview.el('statusText').textContent, '防抖等待…');
  await delay(30);
  assert.equal(loading('right'), true);
  assert.equal(webview.translates().length, 4);

  // 4) Clear button clears loading and resets the panes.
  webview.el('leftClear').dispatch('click');
  assert.equal(loading('right'), false);
  assert.equal(loading('left'), false);
  assert.equal(webview.el('leftLoading').hidden, true);
  assert.equal(webview.el('rightLoading').hidden, true);

  // Source on the right targets the left pane; swap clears it as well.
  webview.el('rightText').value = 'right side';
  webview.el('rightText').dispatch('keydown', {
    key: 'Enter',
    ctrlKey: true,
    isComposing: false,
    preventDefault: () => {},
  });
  assert.equal(loading('left'), true);
  assert.equal(loading('right'), false);
  assert.equal(webview.el('leftLoading').hidden, false);
  webview.el('swapBtn').dispatch('click');
  assert.equal(loading('left'), false);
  assert.equal(loading('right'), false);
  assert.equal(webview.el('leftLoading').hidden, true);
  assert.equal(webview.el('rightLoading').hidden, true);
  assert.equal(webview.el('statusText').textContent, '就绪');
});

test('translate messages carry the current text of the target pane', async () => {
  const webview = createWebview();
  initWebview(webview, 10);
  webview.el('rightText').value = 'old translation';
  webview.el('leftText').value = 'new source';
  webview.el('leftText').dispatch('input', { isComposing: false });
  await delay(30);
  const translate = webview.translates().at(-1);
  assert.ok(translate);
  assert.equal(translate.text, 'new source');
  assert.equal(translate.existingTargetText, 'old translation');
});

test('highlight color picker, hex input, presets and validation stay in sync', () => {
  const webview = createWebview();
  initWebview(webview);
  webview.el('settingsBtn').dispatch('click');
  webview.send({
    type: 'settingsData',
    baseUrl: 'http://localhost:11434/v1',
    apiKey: '',
    model: 'm',
    systemPrompt: 's',
    disableThinking: true,
    highlightColor: '#FDE68A',
    debounceMs: 1000,
    concurrency: 2,
    maxCharsPerBatch: 3000,
  });
  const picker = webview.el('cfgHighlightPicker');
  const hex = webview.el('cfgHighlightColor');
  const error = webview.el('highlightError');
  assert.equal(picker.value, '#FDE68A');
  assert.equal(hex.value, '#FDE68A');
  assert.equal(error.hidden, true);
  assert.equal(webview.el('html').style['--hl-rgb'], '253, 230, 138');

  // Invalid hex shows the validation hint and leaves the preview unchanged.
  hex.value = '#12';
  hex.dispatch('input');
  assert.equal(error.hidden, false);
  assert.equal(webview.el('html').style['--hl-rgb'], '253, 230, 138');

  // 3-digit shorthand without '#' expands to uppercase 6-digit.
  hex.value = 'abc';
  hex.dispatch('input');
  assert.equal(error.hidden, true);
  assert.equal(picker.value, '#AABBCC');
  assert.equal(webview.el('html').style['--hl-rgb'], '170, 187, 204');

  // 6-digit hex updates the system picker and preview immediately.
  hex.value = ' #ff8800 ';
  hex.dispatch('input');
  assert.equal(picker.value, '#FF8800');
  assert.equal(webview.el('html').style['--hl-rgb'], '255, 136, 0');

  // Native picker input updates the hex field and preview.
  picker.value = '#00ff00';
  picker.dispatch('input');
  assert.equal(hex.value, '#00FF00');
  assert.equal(webview.el('html').style['--hl-rgb'], '0, 255, 0');

  // Preset buttons apply their color.
  webview.el('presetBAE6FD').dispatch('click');
  assert.equal(picker.value, '#BAE6FD');
  assert.equal(hex.value, '#BAE6FD');
  assert.equal(webview.el('html').style['--hl-rgb'], '186, 230, 253');
  assert.equal(webview.el('presetBAE6FD').style.backgroundColor, '#BAE6FD');

  // Invalid color blocks saving and reports the error.
  const savesBefore = webview.posted.filter((m) => m.type === 'saveSettings').length;
  hex.value = 'no-color';
  hex.dispatch('input');
  webview.el('settingsForm').dispatch('submit', { preventDefault: () => {} });
  assert.equal(webview.posted.filter((m) => m.type === 'saveSettings').length, savesBefore);
  assert.equal(error.hidden, false);
  assert.match(String(webview.el('testStatus').textContent), /高亮颜色/);

  // Valid shorthand is normalized when saved.
  hex.value = '#f0a';
  hex.dispatch('input');
  webview.el('settingsForm').dispatch('submit', { preventDefault: () => {} });
  const save = webview.posted.filter((m) => m.type === 'saveSettings').at(-1);
  assert.ok(save);
  assert.equal(save.highlightColor, '#FF00AA');

  // Closing without saving restores the persisted highlight color.
  webview.el('cancelSettingsBtn').dispatch('click');
  assert.equal(webview.el('html').style['--hl-rgb'], '253, 230, 138');
});

test('clicking a sentence highlights both sides, syncs scroll and clears via Esc/clear', () => {
  const webview = createWebview();
  initWebview(webview, 10);
  const left = webview.el('leftText');
  const right = webview.el('rightText');
  const leftBackdrop = webview.el('leftBackdrop');
  const rightBackdrop = webview.el('rightBackdrop');
  const leftMark = (): FakeElement | undefined =>
    leftBackdrop.children.find((child) => child.className === 'hl-sentence');
  const rightMark = (): FakeElement | undefined =>
    rightBackdrop.children.find((child) => child.className === 'hl-sentence');

  left.value = 'First sentence. Second sentence.';
  right.value = '第一句。第二句。';
  left.clientWidth = 200;
  right.clientWidth = 180;
  webview.dispatchWindow('resize');
  assert.equal(leftBackdrop.style.width, '200px');
  assert.equal(rightBackdrop.style.width, '180px');

  // Scroll events keep the backdrop in sync.
  left.scrollTop = 12;
  left.scrollLeft = 3;
  left.dispatch('scroll');
  assert.equal(leftBackdrop.scrollTop, 12);
  assert.equal(leftBackdrop.scrollLeft, 3);

  // Collapsed caret inside the second sentence highlights both aligned sentences.
  left.selectionStart = left.selectionEnd = left.value.indexOf('Second') + 3;
  left.dispatch('click');
  assert.equal(leftMark()?.textContent, 'Second sentence.');
  assert.equal(rightMark()?.textContent, '第二句。');

  // Reset and verify the pixel-level aligned scroll computation.
  right.scrollCalls.length = 0;
  left.scrollTop = 10;
  leftMark()!.offsetTop = 80;
  rightMark()!.offsetTop = 140;
  right.scrollHeight = 500;
  right.clientHeight = 100;
  rightBackdrop.scrollTop = 0;
  left.dispatch('click');
  assert.equal(right.scrollCalls.length, 1);
  assert.deepEqual(right.scrollCalls[0], { top: 70, behavior: 'smooth' });
  assert.equal(rightBackdrop.scrollTop, 70);

  // If the clamped top would hide the mark, it is nudged into view.
  right.scrollCalls.length = 0;
  left.scrollTop = 0;
  leftMark()!.offsetTop = 90;
  rightMark()!.offsetTop = 90;
  left.dispatch('click');
  assert.deepEqual(right.scrollCalls[0], { top: 66, behavior: 'smooth' });
  assert.equal(rightBackdrop.scrollTop, 66);

  // Drag selections do not force-scroll the other side.
  right.scrollCalls.length = 0;
  left.selectionStart = 0;
  left.selectionEnd = 5;
  left.dispatch('click');
  assert.equal(right.scrollCalls.length, 0);

  // Arrow-key navigation re-aligns highlights (first sentence now).
  left.selectionStart = left.selectionEnd = 1;
  right.scrollCalls.length = 0;
  left.dispatch('keyup', { key: 'ArrowRight' });
  assert.equal(leftMark()?.textContent, 'First sentence.');
  assert.equal(rightMark()?.textContent, '第一句。');
  assert.equal(right.scrollCalls.length, 1);

  // Unrelated keyup keys do nothing.
  right.scrollCalls.length = 0;
  left.dispatch('keyup', { key: 'a' });
  assert.equal(right.scrollCalls.length, 0);

  // Esc clears both highlights unless the settings dialog is open.
  left.dispatch('keydown', { key: 'Escape' });
  assert.equal(leftMark(), undefined);
  assert.equal(rightMark(), undefined);

  left.selectionStart = left.selectionEnd = 1;
  left.dispatch('click');
  assert.ok(leftMark());
  webview.el('settingsDialog').open = true;
  left.dispatch('keydown', { key: 'Escape' });
  assert.ok(leftMark());
  webview.el('settingsDialog').open = false;

  // Clear button removes highlights on both sides.
  webview.el('leftClear').dispatch('click');
  assert.equal(leftMark(), undefined);
  assert.equal(rightMark(), undefined);

  // Window-level Esc also clears highlights.
  left.value = 'First sentence. Second sentence.';
  right.value = '第一句。第二句。';
  left.selectionStart = left.selectionEnd = 1;
  left.dispatch('click');
  assert.ok(leftMark());
  webview.dispatchWindow('keydown', { key: 'Escape' });
  assert.equal(leftMark(), undefined);
  assert.equal(rightMark(), undefined);
});

test('progress updates refresh active highlights silently without scrolling', () => {
  const webview = createWebview();
  initWebview(webview, 10);
  webview.send({ type: 'fillLeft', text: 'First sentence. Second sentence.' });
  const left = webview.el('leftText');
  const right = webview.el('rightText');
  right.value = '旧一。旧二。';
  right.scrollHeight = 400;
  right.clientHeight = 100;
  left.selectionStart = left.selectionEnd = left.value.indexOf('Second') + 2;
  left.dispatch('click');
  const rightMarkText = (): string | undefined =>
    webview.el('rightBackdrop').children.find((child) => child.className === 'hl-sentence')
      ?.textContent;
  assert.equal(rightMarkText(), '旧二。');
  const scrollBefore = right.scrollCalls.length;
  webview.send({
    type: 'progress',
    revision: 1,
    sourceSide: 'left',
    text: '新一。新二。',
    completedBatches: 0,
    totalBatches: 1,
    cacheHits: 0,
    translatedParagraphs: 0,
  });
  assert.equal(right.value, '新一。新二。');
  assert.equal(rightMarkText(), '新二。');
  assert.equal(right.scrollCalls.length, scrollBefore);
});

function findByClass(parent: FakeElement, className: string): FakeElement | undefined {
  return parent.children.find((child) => child.className.split(' ').includes(className));
}

function tabItems(webview: WebviewHarness): FakeElement[] {
  return webview.el('tabList').children.filter((child) =>
    child.className.split(' ').includes('tab'),
  );
}

test('template includes unlimited concurrency input, fetch-models controls and tab bar', () => {
  const html = renderWebviewHtml({ cspSource: 'test' } as unknown as Webview);
  assert.ok(html.includes('并发数 (0=不限)'));
  assert.ok(/id="concurrencyInput"[^>]*min="0" max="50"/.test(html));
  assert.ok(html.includes('id="fetchModelsBtn"'));
  assert.ok(html.includes('id="cfgModel"'));
  assert.ok(html.includes('id="cfgModelSelect"'));
  assert.ok(html.includes('id="tabbar"') && html.includes('id="newTabBtn"'));
  assert.ok(/<select id="cfgModelSelect"[^>]*hidden/.test(html));
});

test('settings dialog fetches models, fills the select and keeps manual model input', () => {
  const webview = createWebview();
  initWebview(webview);
  webview.el('settingsBtn').dispatch('click');
  webview.el('cfgModel').value = 'custom-model';
  webview.send({
    type: 'settingsData',
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-test',
    model: 'custom-model',
    systemPrompt: 's',
    disableThinking: true,
    highlightColor: '#FDE68A',
    debounceMs: 1000,
    concurrency: 0,
    maxCharsPerBatch: 3000,
  });
  assert.equal(webview.el('cfgModelSelect').hidden, true);

  webview.el('fetchModelsBtn').dispatch('click');
  assert.deepEqual(webview.posted.at(-1), {
    type: 'fetchModels',
    requestId: 1,
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-test',
  });
  assert.equal(webview.el('fetchModelsSpinner').hidden, false);
  assert.equal(webview.el('fetchModelsStatus').textContent, '拉取中…');
  // Stale results are ignored.
  webview.send({ type: 'fetchModelsResult', requestId: 0, ok: true, models: ['stale'] });
  assert.equal(webview.el('fetchModelsStatus').textContent, '拉取中…');
  assert.equal(webview.el('cfgModelSelect').hidden, true);

  webview.send({ type: 'fetchModelsResult', requestId: 1, ok: true, models: ['model-a', 'model-b'] });
  assert.equal(webview.el('fetchModelsSpinner').hidden, true);
  assert.equal(webview.el('fetchModelsStatus').textContent, '已拉取 2 个模型');
  const select = webview.el('cfgModelSelect');
  assert.equal(select.hidden, false);
  assert.equal(select.value, '');
  assert.equal(select.children.length, 3);
  assert.equal(select.children[0].value, '');
  assert.equal(select.children[0].textContent, '选择已拉取的模型（共 2 个）…');
  assert.equal(select.children[1].value, 'model-a');
  assert.equal(select.children[2].value, 'model-b');

  // Selecting an option fills the model input; typing remains free.
  select.value = 'model-b';
  select.dispatch('change');
  assert.equal(webview.el('cfgModel').value, 'model-b');
  webview.el('cfgModel').value = 'manual-model';
  assert.equal(webview.el('cfgModel').value, 'manual-model');

  // Fetching again auto-selects the current model when it is in the list.
  webview.el('fetchModelsBtn').dispatch('click');
  assert.equal(webview.posted.at(-1)?.requestId, 2);
  webview.send({
    type: 'fetchModelsResult',
    requestId: 2,
    ok: true,
    models: ['manual-model', 'model-b'],
  });
  assert.equal(select.children.length, 2);
  assert.equal(select.value, 'manual-model');

  // Failures show a red error and hide the select.
  webview.el('fetchModelsBtn').dispatch('click');
  webview.send({
    type: 'fetchModelsResult',
    requestId: 3,
    ok: false,
    message: '拉取模型失败：HTTP 401',
  });
  assert.equal(webview.el('fetchModelsStatus').textContent, '拉取模型失败：HTTP 401');
  assert.equal(webview.el('fetchModelsStatus').className, 'model-status error');
  assert.equal(select.hidden, true);
  assert.equal(webview.el('fetchModelsSpinner').hidden, true);

  // Closing the dialog resets the temporary fetch state and cancels fetches.
  const cancelFetchBefore = webview.posted.filter((m) => m.type === 'cancelFetchModels').length;
  webview.el('cancelSettingsBtn').dispatch('click');
  assert.equal(
    webview.posted.filter((m) => m.type === 'cancelFetchModels').length,
    cancelFetchBefore + 1,
  );
  assert.equal(webview.el('fetchModelsStatus').textContent, '');
  assert.equal(webview.el('cfgModelSelect').hidden, true);
});

test('multi-tab bar creates, switches and closes tabs with isolated background translation', async () => {
  const webview = createWebview();
  webview.send({
    type: 'init',
    debounceMs: 10,
    model: 'm',
    baseUrl: 'http://localhost:11434/v1',
    apiKeySet: false,
    keyRequired: false,
    highlightColor: '#FDE68A',
    tabs: [
      {
        id: 'tab-1',
        leftText: 'First tab content that is quite long',
        rightText: '',
        leftLang: 'zh-Hans',
        rightLang: 'en',
      },
      { id: 'tab-2', leftText: '', rightText: 'Right side title', leftLang: 'en', rightLang: 'ja' },
      { id: 'tab-3', leftText: 'Third tab', rightText: '', leftLang: 'fr', rightLang: 'de' },
    ],
    activeTabId: 'tab-1',
    leftLang: 'zh-Hans',
    rightLang: 'en',
    initialText: '',
  });
  assert.equal(webview.el('leftText').value, 'First tab content that is quite long');
  assert.equal(webview.el('rightText').value, '');
  assert.equal(webview.el('leftLang').value, 'zh-Hans');
  assert.equal(webview.el('rightLang').value, 'en');
  let items = tabItems(webview);
  assert.equal(items.length, 3);
  assert.equal(findByClass(items[0], 'tab-label')?.textContent, 'First tab conten…');
  assert.equal(findByClass(items[1], 'tab-label')?.textContent, 'Right side title');
  assert.equal(findByClass(items[2], 'tab-label')?.textContent, 'Third tab');
  assert.ok(items[0].className.includes('is-active'));
  assert.equal(items[1].className.includes('is-active'), false);

  // Switching tabs renders that tab's text, languages and saves immediately.
  items[1].dispatch('click');
  assert.equal(webview.el('leftText').value, '');
  assert.equal(webview.el('rightText').value, 'Right side title');
  assert.equal(webview.el('leftLang').value, 'en');
  assert.equal(webview.el('rightLang').value, 'ja');
  assert.deepEqual(webview.posted.at(-1), {
    type: 'syncTabs',
    activeTabId: 'tab-2',
    tabs: [
      {
        id: 'tab-1',
        leftText: 'First tab content that is quite long',
        rightText: '',
        leftLang: 'zh-Hans',
        rightLang: 'en',
      },
      { id: 'tab-2', leftText: '', rightText: 'Right side title', leftLang: 'en', rightLang: 'ja' },
      { id: 'tab-3', leftText: 'Third tab', rightText: '', leftLang: 'fr', rightLang: 'de' },
    ],
  });

  // Start a translation in tab-2, then switch to tab-3 while it is running.
  webview.el('leftText').value = 'Hello tab two';
  webview.el('leftText').dispatch('input', { isComposing: false });
  await delay(30);
  const tab2Translate = webview.translates().at(-1);
  assert.ok(tab2Translate);
  assert.equal(tab2Translate.tabId, 'tab-2');
  assert.equal(webview.el('rightLoading').hidden, false);
  items = tabItems(webview);
  assert.equal(findByClass(items[1], 'tab-spinner') !== undefined, true);

  items[2].dispatch('click');
  assert.equal(webview.el('leftText').value, 'Third tab');
  assert.equal(webview.el('rightText').value, '');
  assert.equal(webview.el('statusText').textContent, '就绪');
  assert.equal(webview.el('rightLoading').hidden, true);
  assert.equal(
    webview.posted.filter((m) => m.type === 'cancel' && m.tabId === 'tab-2').length,
    0,
  );
  // Background completion updates only tab-2, never the active tab's DOM.
  webview.send({
    type: 'progress',
    tabId: 'tab-2',
    revision: tab2Translate.revision,
    sourceSide: 'left',
    text: '你 好 tab two',
    completedBatches: 1,
    totalBatches: 2,
    cacheHits: 0,
    translatedParagraphs: 0,
  });
  assert.equal(webview.el('leftText').value, 'Third tab');
  assert.equal(webview.el('rightText').value, '');
  assert.equal(webview.el('statusText').textContent, '就绪');
  webview.send({
    type: 'result',
    tabId: 'tab-2',
    revision: tab2Translate.revision,
    sourceSide: 'left',
    text: '你好 tab two',
    cacheHits: 0,
    translatedParagraphs: 1,
    skipped: false,
    detectedLang: null,
  });
  assert.equal(webview.el('leftText').value, 'Third tab');
  assert.equal(webview.el('rightText').value, '');
  assert.equal(webview.el('statusText').textContent, '就绪');
  items = tabItems(webview);
  assert.equal(findByClass(items[1], 'tab-spinner'), undefined);
  // Switching back shows the completed translation and its tab status.
  items[1].dispatch('click');
  assert.equal(webview.el('leftText').value, 'Hello tab two');
  assert.equal(webview.el('rightText').value, '你好 tab two');
  assert.equal(webview.el('statusText').textContent, '就绪');

  // Close a background tab; active tab remains and sync is immediate.
  items = tabItems(webview);
  const closeTab1 = findByClass(items[0], 'tab-close');
  assert.ok(closeTab1);
  closeTab1.dispatch('click', { stopPropagation: () => {} });
  assert.equal(tabItems(webview).length, 2);
  assert.equal(webview.el('leftText').value, 'Hello tab two');
  assert.deepEqual(webview.posted.at(-1)?.type, 'syncTabs');
  assert.equal((webview.posted.at(-1)?.tabs as unknown[]).length, 2);
  assert.ok(webview.posted.some((m) => m.type === 'cancel' && m.tabId === 'tab-1'));

  // Closing the active tab switches to a remaining tab.
  let currentItems = tabItems(webview);
  const activeIndex = currentItems.findIndex((item) => item.className.includes('is-active'));
  const activeClose = findByClass(currentItems[activeIndex], 'tab-close');
  assert.ok(activeClose);
  activeClose.dispatch('click', { stopPropagation: () => {} });
  assert.equal(tabItems(webview).length, 1);
  assert.equal(webview.el('leftText').value, 'Third tab');
  assert.equal(webview.el('rightText').value, '');

  // Closing the last tab clears its text but keeps the tab.
  const lastClose = findByClass(tabItems(webview)[0], 'tab-close');
  assert.ok(lastClose);
  lastClose.dispatch('click', { stopPropagation: () => {} });
  assert.equal(tabItems(webview).length, 1);
  assert.equal(webview.el('leftText').value, '');
  assert.equal(webview.el('rightText').value, '');
  const lastSync = webview.posted.filter((m) => m.type === 'syncTabs').at(-1);
  assert.ok(lastSync);
  assert.equal(lastSync.activeTabId, 'tab-3');
  assert.deepEqual(lastSync.tabs, [
    { id: 'tab-3', leftText: '', rightText: '', leftLang: 'fr', rightLang: 'de' },
  ]);

  // The + button creates a new tab inheriting the active languages.
  webview.el('newTabBtn').dispatch('click');
  assert.equal(tabItems(webview).length, 2);
  assert.equal(webview.el('leftText').value, '');
  assert.equal(webview.el('leftLang').value, 'fr');
  assert.equal(webview.el('rightLang').value, 'de');
  const addedSync = webview.posted.filter((m) => m.type === 'syncTabs').at(-1);
  assert.ok(addedSync);
  assert.equal((addedSync.tabs as Array<Record<string, unknown>>).length, 2);
  assert.equal(addedSync.activeTabId, (addedSync.tabs as Array<Record<string, unknown>>)[1].id);
});

test('fillLeft reuses an empty active tab and creates a new tab when it has content', () => {
  const webview = createWebview();
  initWebview(webview);
  webview.send({ type: 'fillLeft', text: 'First selection' });
  let translate = webview.translates().at(-1);
  assert.ok(translate);
  assert.equal(translate.tabId, 'tab-1');
  assert.equal(webview.el('leftText').value, 'First selection');
  assert.equal(tabItems(webview).length, 1);

  const before = webview.posted.length;
  webview.send({ type: 'fillLeft', text: 'Second selection' });
  assert.equal(webview.el('leftText').value, 'Second selection');
  assert.equal(tabItems(webview).length, 2);
  translate = webview.translates().at(-1);
  assert.ok(translate);
  assert.equal(translate.tabId, 'tab-2');
  assert.equal(translate.text, 'Second selection');
  assert.equal(translate.autoDetect, true);
  const sync = webview.posted.slice(before).find((m) => m.type === 'syncTabs');
  assert.ok(sync);
  assert.equal(sync.activeTabId, 'tab-2');
  assert.equal((sync.tabs as unknown[]).length, 2);
  assert.equal(
    (sync.tabs as Array<Record<string, unknown>>)[0].leftText,
    'First selection',
  );
  assert.equal(
    webview.posted.filter((m) => m.type === 'cancel' && m.tabId === 'tab-1').length,
    0,
  );

  // Switching back keeps the first tab's content intact.
  tabItems(webview)[0].dispatch('click');
  assert.equal(webview.el('leftText').value, 'First selection');
  assert.equal(webview.el('rightText').value, '');
});

test('text edits syncTabs after the 400ms debounce and tab actions sync immediately', async () => {
  const webview = createWebview();
  initWebview(webview, 10);
  webview.el('leftText').value = 'Edited text';
  webview.el('leftText').dispatch('input', { isComposing: false });
  await delay(50);
  assert.equal(webview.posted.some((m) => m.type === 'syncTabs'), false);
  await delay(420);
  const sync = webview.posted.filter((m) => m.type === 'syncTabs').at(-1);
  assert.ok(sync);
  assert.equal(sync.activeTabId, 'tab-1');
  assert.equal((sync.tabs as Array<Record<string, unknown>>)[0].leftText, 'Edited text');

  webview.el('newTabBtn').dispatch('click');
  const afterAdd = webview.posted.filter((m) => m.type === 'syncTabs').at(-1);
  assert.equal(afterAdd?.activeTabId, 'tab-2');
});
