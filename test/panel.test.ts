import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import type { ExtensionContext } from 'vscode';
import { isValidHexColor, normalizeHexColor } from '../src/highlightColor';

type Listener = (event: any) => void;

interface FakePanel {
  viewColumn: number;
  webview: {
    html: string;
    onDidReceiveMessage(listener: Listener): { dispose(): void };
    postMessage(message: unknown): Promise<boolean>;
  };
  onDidDispose(listener: Listener): { dispose(): void };
  reveal(): void;
}

interface Harness {
  posted: Array<Record<string, unknown>>;
  fetches: Array<{
    url: string;
    signal: AbortSignal;
    body: string;
    headers: Record<string, string>;
    method: string;
  }>;
  settings: Record<string, unknown>;
  secrets: Map<string, string>;
  globalState: Map<string, unknown>;
  open(): void;
  send(message: Record<string, unknown>): void;
  cleanup(): void;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 1000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition');
    await delay(2);
  }
}

function jsonChat(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

// panel.ts imports vscode at runtime; redirect that import to the current fake.
const Module = require('node:module') as {
  _load: (request: string, parent: unknown, isMain: boolean) => unknown;
};
const originalLoad = Module._load;
let activeVscode: unknown;
Module._load = (request: string, parent: unknown, isMain: boolean) => {
  if (request === 'vscode') return activeVscode;
  return originalLoad(request, parent, isMain);
};
after(() => {
  Module._load = originalLoad;
});

function createHarness(
  fetchHandler: (url: string, init?: RequestInit) => Response | Promise<Response>,
): Harness {
  const posted: Array<Record<string, unknown>> = [];
  const fetches: Array<{
    url: string;
    signal: AbortSignal;
    body: string;
    headers: Record<string, string>;
    method: string;
  }> = [];
  let receiveMessage: Listener | undefined;
  let panelDisposeListener: Listener | undefined;

  const panel: FakePanel = {
    viewColumn: 2,
    webview: {
      html: '',
      onDidReceiveMessage(listener: Listener) {
        receiveMessage = listener;
        return { dispose() {} };
      },
      postMessage(message: unknown) {
        posted.push(message as Record<string, unknown>);
        return Promise.resolve(true);
      },
    },
    onDidDispose(listener: Listener) {
      panelDisposeListener = listener;
      return { dispose() {} };
    },
    reveal() {},
  };

  const settings: Record<string, unknown> = {
    debounceMs: 1000,
    'llm.baseUrl': 'https://api.example.com/v1',
    'llm.model': 'test-model',
    'llm.systemPrompt': 'sys',
    'llm.maxCharsPerBatch': 3000,
  };
  const secrets = new Map<string, string>([['transeditor.llm.apiKey', 'test-key']]);
  const globalState = new Map<string, unknown>();
  const fakeVscode = {
    ViewColumn: { Beside: 2 },
    ConfigurationTarget: { Global: 1 },
    workspace: {
      getConfiguration: () => ({
        get: (key: string, fallback?: unknown) => (key in settings ? settings[key] : fallback),
        update: async (key: string, value: unknown) => {
          settings[key] = value;
        },
      }),
      onDidChangeConfiguration: () => ({ dispose() {} }),
    },
    window: {
      createWebviewPanel: () => panel,
      showInputBox: async () => undefined,
      showInformationMessage: async () => undefined,
      showWarningMessage: async () => undefined,
    },
    env: { clipboard: { writeText: async () => undefined } },
    commands: { executeCommand: async () => undefined },
  };
  activeVscode = fakeVscode;

  const context = {
    globalState: {
      get: (key: string) => globalState.get(key),
      update: async (key: string, value: unknown) => {
        globalState.set(key, value);
      },
    },
    secrets: {
      get: async (key: string) => secrets.get(key),
      store: async (key: string, value: string) => {
        secrets.set(key, value);
      },
      delete: async (key: string) => {
        secrets.delete(key);
      },
    },
  };

  const originalFetch = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const signal = init?.signal;
    if (!signal) return Promise.reject(new Error('missing abort signal'));
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    fetches.push({
      url,
      signal,
      body: String(init?.body ?? ''),
      headers: (init?.headers ?? {}) as Record<string, string>,
      method: init?.method ?? '',
    });
    return Promise.resolve(fetchHandler(url, init));
  }) as typeof fetch;

  return {
    posted,
    fetches,
    settings,
    secrets,
    globalState,
    open() {
      delete require.cache[require.resolve('../src/panel')];
      delete require.cache[require.resolve('../src/config')];
      const { TransEditorPanel } = require('../src/panel') as typeof import('../src/panel');
      TransEditorPanel.open(context as unknown as ExtensionContext);
    },
    send(message: Record<string, unknown>) {
      if (!receiveMessage) throw new Error('panel is not open');
      receiveMessage(message);
    },
    cleanup() {
      globalThis.fetch = originalFetch;
      panelDisposeListener?.({});
    },
  };
}

test('cancel aborts the in-flight LLM request and ignores its stale outcome', async () => {
  let calls = 0;
  const harness = createHarness((_url, init) => {
    calls += 1;
    if (calls === 1) {
      const signal = init?.signal as AbortSignal;
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    }
    return jsonChat('你好');
  });
  try {
    harness.open();
    harness.send({ type: 'ready' });
    await waitFor(() => harness.posted.some((message) => message.type === 'init'));

    harness.send({
      type: 'translate',
      revision: 1,
      sourceSide: 'left',
      text: 'hello',
      from: 'en',
      to: 'zh-Hans',
      autoDetect: false,
      existingTargetText: '旧译文',
    });
    await waitFor(() => harness.fetches.length === 1);
    const initialProgress = harness.posted.find(
      (message) => message.type === 'progress' && message.revision === 1,
    );
    assert.ok(initialProgress);
    assert.equal(initialProgress.text, '旧译文');
    assert.equal(
      harness.posted.some((message) => message.type === 'progress' && message.text === 'hello'),
      false,
    );
    assert.equal(harness.fetches[0].signal.aborted, false);

    harness.send({ type: 'cancel' });
    assert.equal(harness.fetches[0].signal.aborted, true);
    await delay(20);
    assert.equal(
      harness.posted.some((message) => message.type === 'result' || message.type === 'error'),
      false,
    );

    // The panel stays usable after a cancel.
    harness.send({
      type: 'translate',
      revision: 3,
      sourceSide: 'left',
      text: 'hello',
      from: 'en',
      to: 'zh-Hans',
      autoDetect: false,
    });
    await waitFor(() =>
      harness.posted.some(
        (message) => message.type === 'result' && message.revision === 3 && message.text === '你好',
      ),
    );
    assert.equal(harness.fetches.length, 2);
  } finally {
    harness.cleanup();
  }
});

test('auto-detected same language copies text with zero LLM calls; manual switch translates', async () => {
  const harness = createHarness(() => jsonChat('你好'));
  try {
    harness.open();
    harness.send({ type: 'ready' });
    await waitFor(() => harness.posted.some((message) => message.type === 'init'));

    harness.send({
      type: 'translate',
      revision: 1,
      sourceSide: 'left',
      text: 'Hello world. How are you?',
      from: 'zh-Hans',
      to: 'en',
      autoDetect: true,
    });
    await waitFor(() => harness.posted.some((message) => message.type === 'result' && message.revision === 1));

    const result = harness.posted.find((message) => message.type === 'result' && message.revision === 1);
    assert.ok(result);
    assert.equal(result.skipped, true);
    assert.equal(result.text, 'Hello world. How are you?');
    assert.equal(result.cacheHits, 0);
    assert.equal(result.translatedParagraphs, 0);
    assert.equal(result.detectedLang, 'en');
    assert.equal(harness.fetches.length, 0);
    assert.equal(harness.globalState.get('transeditor.leftLang'), 'en');

    const langIndex = harness.posted.findIndex((message) => message.type === 'langDetected');
    const resultIndex = harness.posted.findIndex(
      (message) => message.type === 'result' && message.revision === 1,
    );
    assert.ok(langIndex >= 0 && langIndex < resultIndex);
    assert.deepEqual(harness.posted[langIndex], {
      type: 'langDetected',
      tabId: 'tab-1',
      side: 'left',
      lang: 'en',
    });

    // Manually switching the right pane to Chinese respects the user's choice and calls the LLM.
    harness.send({
      type: 'translate',
      revision: 2,
      sourceSide: 'left',
      text: 'Hello world. How are you?',
      from: 'en',
      to: 'zh-Hans',
      autoDetect: false,
    });
    await waitFor(() => harness.posted.some((message) => message.type === 'result' && message.revision === 2));
    const translated = harness.posted.find((message) => message.type === 'result' && message.revision === 2);
    assert.ok(translated);
    assert.equal(translated.skipped, false);
    assert.equal(translated.text, '你好');
    assert.equal(translated.detectedLang, null);
    assert.equal(harness.fetches.length, 1);
  } finally {
    harness.cleanup();
  }
});

test('auto-detection replaces a wrong source language before translating', async () => {
  const harness = createHarness(() => jsonChat('Hello'));
  try {
    harness.open();
    harness.send({ type: 'ready' });
    await waitFor(() => harness.posted.some((message) => message.type === 'init'));

    harness.send({
      type: 'translate',
      revision: 1,
      sourceSide: 'left',
      text: 'こんにちは、元気ですか？',
      from: 'zh-Hans',
      to: 'en',
      autoDetect: true,
    });
    await waitFor(() => harness.posted.some((message) => message.type === 'result' && message.revision === 1));

    const result = harness.posted.find((message) => message.type === 'result' && message.revision === 1);
    assert.ok(result);
    assert.equal(result.skipped, false);
    assert.equal(result.text, 'Hello');
    assert.equal(result.detectedLang, 'ja');
    assert.equal(harness.globalState.get('transeditor.leftLang'), 'ja');
    assert.ok(
      harness.posted.some(
        (message) => message.type === 'langDetected' && message.side === 'left' && message.lang === 'ja',
      ),
    );
    assert.equal(harness.fetches.length, 1);
    assert.ok(harness.fetches[0].body.includes('from ja to en'));
  } finally {
    harness.cleanup();
  }
});

test('getSettings and saveSettings persist clamped config and SecretStorage key', async () => {
  const harness = createHarness(() => jsonChat('ok'));
  try {
    harness.open();
    harness.send({ type: 'ready' });
    await waitFor(() => harness.posted.some((message) => message.type === 'init'));

    harness.send({ type: 'getSettings' });
    await waitFor(() => harness.posted.some((message) => message.type === 'settingsData'));
    assert.deepEqual(
      harness.posted.find((message) => message.type === 'settingsData'),
      {
        type: 'settingsData',
        baseUrl: 'https://api.example.com/v1',
        apiKey: 'test-key',
        model: 'test-model',
        systemPrompt: 'sys',
        disableThinking: true,
        highlightColor: '#FDE68A',
        debounceMs: 1000,
        concurrency: 0,
        maxCharsPerBatch: 3000,
      },
    );

    harness.send({
      type: 'saveSettings',
      baseUrl: 'https://new.example.com/v1',
      apiKey: '  new-secret  ',
      model: 'new-model',
      systemPrompt: 'new prompt',
      disableThinking: false,
      highlightColor: ' #abc ',
      debounceMs: 100,
      concurrency: 99,
      maxCharsPerBatch: 50,
    });
    await waitFor(() => harness.posted.some((message) => message.type === 'settingsSaved'));
    const saved = harness.posted.find((message) => message.type === 'settingsSaved');
    assert.ok(saved);
    assert.equal(saved.ok, true);
    assert.equal(saved.model, 'new-model');
    assert.equal(saved.baseUrl, 'https://new.example.com/v1');
    assert.equal(saved.debounceMs, 300);
    assert.equal(saved.apiKeySet, true);
    assert.equal(saved.keyRequired, true);
    assert.equal(saved.highlightColor, '#AABBCC');

    assert.equal(harness.settings.debounceMs, 300);
    assert.equal(harness.settings.concurrency, 50);
    assert.equal(harness.settings['llm.maxCharsPerBatch'], 500);
    assert.equal(harness.settings['llm.baseUrl'], 'https://new.example.com/v1');
    assert.equal(harness.settings['llm.model'], 'new-model');
    assert.equal(harness.settings['llm.systemPrompt'], 'new prompt');
    assert.equal(harness.settings['llm.disableThinking'], false);
    assert.equal(harness.settings['ui.highlightColor'], '#AABBCC');
    assert.equal(harness.settings['transeditor.llm.apiKey'], undefined);
    assert.equal(harness.secrets.get('transeditor.llm.apiKey'), 'new-secret');

    // Subsequent reads reflect the persisted values.
    harness.send({ type: 'getSettings' });
    await waitFor(() => harness.posted.filter((message) => message.type === 'settingsData').length === 2);
    const reread = harness.posted.filter((message) => message.type === 'settingsData')[1];
    assert.equal(reread.apiKey, 'new-secret');
    assert.equal(reread.model, 'new-model');
    assert.equal(reread.disableThinking, false);
    assert.equal(reread.highlightColor, '#AABBCC');
    assert.equal(reread.debounceMs, 300);
    assert.equal(reread.concurrency, 50);
    assert.equal(reread.maxCharsPerBatch, 500);

    // Invalid base URL fails cleanly and leaves saved settings untouched.
    harness.send({
      type: 'saveSettings',
      baseUrl: 'not-a-url',
      apiKey: 'should-not-save',
      model: 'm',
      systemPrompt: 's',
      disableThinking: true,
      highlightColor: '#123456',
      debounceMs: 1000,
      concurrency: 2,
      maxCharsPerBatch: 3000,
    });
    await waitFor(() => harness.posted.filter((message) => message.type === 'settingsSaved').length === 2);
    const failed = harness.posted.filter((message) => message.type === 'settingsSaved')[1];
    assert.equal(failed.ok, false);
    assert.match(String(failed.message), /接口地址/);
    assert.equal(harness.secrets.get('transeditor.llm.apiKey'), 'new-secret');

    // Saving with an empty API key clears SecretStorage.
    harness.send({
      type: 'saveSettings',
      baseUrl: 'http://localhost:11434/v1',
      apiKey: '',
      model: 'local',
      systemPrompt: 's',
      disableThinking: true,
      highlightColor: '#fde68a',
      debounceMs: 1200,
      concurrency: 0,
      maxCharsPerBatch: 4000,
    });
    await waitFor(() => harness.posted.filter((message) => message.type === 'settingsSaved').length === 3);
    const cleared = harness.posted.filter((message) => message.type === 'settingsSaved')[2];
    assert.equal(cleared.ok, true);
    assert.equal(cleared.apiKeySet, false);
    assert.equal(cleared.keyRequired, false);
    assert.equal(harness.settings['llm.disableThinking'], true);
    assert.equal(harness.settings['ui.highlightColor'], '#FDE68A');
    assert.equal(harness.settings.concurrency, 0);
    assert.equal(harness.secrets.has('transeditor.llm.apiKey'), false);
  } finally {
    harness.cleanup();
  }
});

test('saveSettings rejects an invalid highlight color without writing anything', async () => {
  const harness = createHarness(() => jsonChat('ok'));
  try {
    harness.open();
    harness.send({ type: 'ready' });
    await waitFor(() => harness.posted.some((message) => message.type === 'init'));

    harness.send({
      type: 'saveSettings',
      baseUrl: 'https://changed.example.com/v1',
      apiKey: 'should-not-save',
      model: 'changed-model',
      systemPrompt: 'changed prompt',
      disableThinking: false,
      highlightColor: 'red',
      debounceMs: 900,
      concurrency: 3,
      maxCharsPerBatch: 4000,
    });
    await waitFor(() => harness.posted.some((message) => message.type === 'settingsSaved'));
    const saved = harness.posted.find((message) => message.type === 'settingsSaved');
    assert.ok(saved);
    assert.equal(saved.ok, false);
    assert.match(String(saved.message), /高亮颜色/);

    assert.equal(harness.settings['llm.baseUrl'], 'https://api.example.com/v1');
    assert.equal(harness.settings['llm.model'], 'test-model');
    assert.equal(harness.settings['llm.disableThinking'], undefined);
    assert.equal(harness.settings['ui.highlightColor'], undefined);
    assert.equal(harness.settings.debounceMs, 1000);
    assert.equal(harness.secrets.get('transeditor.llm.apiKey'), 'test-key');
  } finally {
    harness.cleanup();
  }
});

test('testConnection uses form values, cancels stale tests and reports results', async () => {
  let calls = 0;
  const harness = createHarness((_url, init) => {
    calls += 1;
    const signal = init?.signal as AbortSignal;
    if (calls === 1) {
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    }
    if (calls === 2) {
      return new Response(
        JSON.stringify({
          model: 'server-model',
          choices: [{ message: { content: null, reasoning_content: '  thinking OK  ' } }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    if (calls === 3) {
      return new Response('invalid api key', { status: 401 });
    }
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
  try {
    harness.open();
    harness.send({ type: 'ready' });
    await waitFor(() => harness.posted.some((message) => message.type === 'init'));

    harness.send({
      type: 'testConnection',
      requestId: 1,
      baseUrl: 'https://form.example.com/v1',
      apiKey: 'form-key',
      model: 'form-model',
      disableThinking: true,
    });
    await waitFor(() => harness.fetches.length === 1);
    assert.equal(harness.fetches[0].url, 'https://form.example.com/v1/chat/completions');
    assert.equal(harness.fetches[0].headers.Authorization, 'Bearer form-key');
    assert.ok(harness.fetches[0].body.includes('"model":"form-model"'));
    assert.ok(harness.fetches[0].body.includes('Reply with OK.'));
    assert.ok(!harness.fetches[0].body.includes('max_tokens'));
    const thinkingBody = JSON.parse(harness.fetches[0].body) as Record<string, unknown>;
    assert.equal(thinkingBody.reasoning_effort, 'none');
    assert.equal(thinkingBody.enable_thinking, false);
    assert.deepEqual(thinkingBody.thinking, { type: 'disabled' });
    // Form values are tested without saving them.
    assert.equal(harness.settings['llm.baseUrl'], 'https://api.example.com/v1');
    assert.equal(harness.secrets.get('transeditor.llm.apiKey'), 'test-key');

    // A new test aborts the old one; only the newest result is posted.
    harness.send({
      type: 'testConnection',
      requestId: 2,
      baseUrl: 'http://localhost:11434/v1',
      apiKey: '',
      model: 'reasoning-model',
      disableThinking: false,
    });
    assert.equal(harness.fetches[0].signal.aborted, true);
    await waitFor(() => harness.posted.some((message) => message.type === 'testConnectionResult'));
    const success = harness.posted.find((message) => message.type === 'testConnectionResult');
    assert.ok(success);
    assert.equal(success.requestId, 2);
    assert.equal(success.ok, true);
    assert.equal(success.model, 'server-model');
    assert.equal(success.reply, 'thinking OK');
    assert.equal(typeof success.latencyMs, 'number');
    assert.equal(harness.fetches[1].headers.Authorization, undefined);
    const noThinkingBody = JSON.parse(harness.fetches[1].body) as Record<string, unknown>;
    assert.equal('reasoning_effort' in noThinkingBody, false);
    assert.equal('enable_thinking' in noThinkingBody, false);
    assert.equal('thinking' in noThinkingBody, false);
    assert.equal(
      harness.posted.some((message) => message.type === 'testConnectionResult' && message.requestId === 1),
      false,
    );

    // HTTP failures are reported with status code and response detail.
    harness.send({
      type: 'testConnection',
      requestId: 3,
      baseUrl: 'https://form.example.com/v1',
      apiKey: 'bad-key',
      model: 'form-model',
      disableThinking: true,
    });
    await waitFor(
      () => harness.posted.filter((message) => message.type === 'testConnectionResult').length === 2,
    );
    const failure = harness.posted.filter((message) => message.type === 'testConnectionResult')[1];
    assert.equal(failure.requestId, 3);
    assert.equal(failure.ok, false);
    assert.match(String(failure.message), /HTTP 401/);
    assert.match(String(failure.message), /invalid api key/);

    // cancelTestConnection aborts and suppresses the pending result.
    harness.send({
      type: 'testConnection',
      requestId: 4,
      baseUrl: 'https://form.example.com/v1',
      apiKey: 'form-key',
      model: 'form-model',
      disableThinking: true,
    });
    await waitFor(() => harness.fetches.length === 4);
    harness.send({ type: 'cancelTestConnection' });
    assert.equal(harness.fetches[3].signal.aborted, true);
    await delay(20);
    assert.equal(
      harness.posted.some((message) => message.type === 'testConnectionResult' && message.requestId === 4),
      false,
    );
  } finally {
    harness.cleanup();
  }
});

test('highlight color helpers normalize shorthand and reject invalid values', () => {
  assert.equal(normalizeHexColor(' #abc '), '#AABBCC');
  assert.equal(normalizeHexColor('fde68a'), '#FDE68A');
  assert.equal(normalizeHexColor('red', '#123456'), '#123456');
  assert.equal(isValidHexColor('#abc'), true);
  assert.equal(isValidHexColor('abc123'), true);
  assert.equal(isValidHexColor(' #ABC '), true);
  assert.equal(isValidHexColor('#abcd'), false);
  assert.equal(isValidHexColor('red'), false);
  assert.equal(isValidHexColor('#GGGGGG'), false);
});

test('fetchModels uses form values, aborts stale requests and reports failures', async () => {
  let calls = 0;
  const pendingSignals: Record<number, AbortSignal> = {};
  const harness = createHarness((_url, init) => {
    calls += 1;
    const signal = init?.signal as AbortSignal;
    if (calls === 1 || calls === 4) {
      pendingSignals[calls] = signal;
      return new Promise<Response>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    }
    if (calls === 2) {
      return new Response(JSON.stringify({ data: [{ id: 'z-model' }, { id: 'a-model' }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    return new Response('bad key', { status: 401 });
  });
  try {
    harness.open();
    harness.send({ type: 'ready' });
    await waitFor(() => harness.posted.some((message) => message.type === 'init'));

    harness.send({
      type: 'fetchModels',
      requestId: 1,
      baseUrl: 'https://form.example.com/v1/chat/completions',
      apiKey: 'form-key',
    });
    await waitFor(() => harness.fetches.length === 1);
    assert.equal(harness.fetches[0].url, 'https://form.example.com/v1/models');
    assert.equal(harness.fetches[0].method, 'GET');
    assert.equal(harness.fetches[0].headers.Authorization, 'Bearer form-key');

    harness.send({
      type: 'fetchModels',
      requestId: 2,
      baseUrl: 'https://form.example.com/v1',
      apiKey: 'form-key',
    });
    assert.equal(pendingSignals[1].aborted, true);
    await waitFor(() => harness.posted.some((message) => message.type === 'fetchModelsResult'));
    assert.deepEqual(harness.posted.find((message) => message.type === 'fetchModelsResult'), {
      type: 'fetchModelsResult',
      requestId: 2,
      ok: true,
      models: ['a-model', 'z-model'],
    });
    assert.equal(
      harness.posted.some((message) => message.type === 'fetchModelsResult' && message.requestId === 1),
      false,
    );

    harness.send({
      type: 'fetchModels',
      requestId: 3,
      baseUrl: 'https://form.example.com/v1',
      apiKey: 'bad-key',
    });
    await waitFor(
      () => harness.posted.filter((message) => message.type === 'fetchModelsResult').length === 2,
    );
    const failure = harness.posted.filter((message) => message.type === 'fetchModelsResult')[1];
    assert.equal(failure.requestId, 3);
    assert.equal(failure.ok, false);
    assert.match(String(failure.message), /HTTP 401/);
    assert.match(String(failure.message), /bad key/);

    harness.send({
      type: 'fetchModels',
      requestId: 4,
      baseUrl: 'https://form.example.com/v1',
      apiKey: 'form-key',
    });
    await waitFor(() => harness.fetches.length === 4);
    harness.send({ type: 'cancelFetchModels' });
    await delay(20);
    assert.equal(pendingSignals[4].aborted, true);
    assert.equal(
      harness.posted.some((message) => message.type === 'fetchModelsResult' && message.requestId === 4),
      false,
    );
  } finally {
    harness.cleanup();
  }
});

test('tabs persist through syncTabs, migrate from legacy languages and restore on reopen', async () => {
  const harness = createHarness(() => jsonChat('ok'));
  try {
    harness.globalState.set('transeditor.leftLang', 'ja');
    harness.globalState.set('transeditor.rightLang', 'ko');
    harness.open();
    harness.send({ type: 'ready' });
    await waitFor(() => harness.posted.some((message) => message.type === 'init'));

    // First upgrade creates one default tab from legacy language settings.
    const firstInit = harness.posted.find((message) => message.type === 'init');
    assert.ok(firstInit);
    assert.deepEqual(firstInit.tabs, [
      { id: 'tab-1', leftText: '', rightText: '', leftLang: 'ja', rightLang: 'ko' },
    ]);
    assert.equal(firstInit.activeTabId, 'tab-1');

    const tabs = [
      { id: 'tab-1', leftText: 'left one', rightText: 'right one', leftLang: 'zh-Hans', rightLang: 'en' },
      { id: 'tab-2', leftText: 'left two', rightText: 'right two', leftLang: 'en', rightLang: 'ja' },
    ];
    harness.send({ type: 'syncTabs', tabs, activeTabId: 'tab-2' });
    await waitFor(() => {
      const saved = harness.globalState.get('transeditor.tabs.v1') as { activeTabId?: string } | undefined;
      return saved?.activeTabId === 'tab-2';
    });
    assert.deepEqual(harness.globalState.get('transeditor.tabs.v1'), {
      tabs,
      activeTabId: 'tab-2',
    });
    assert.equal(harness.globalState.get('transeditor.leftLang'), 'en');
    assert.equal(harness.globalState.get('transeditor.rightLang'), 'ja');
  } finally {
    harness.cleanup();
  }

  const restarted = createHarness(() => jsonChat('ok'));
  try {
    restarted.globalState.set('transeditor.tabs.v1', {
      tabs: [
        { id: 'tab-1', leftText: 'left one', rightText: 'right one', leftLang: 'zh-Hans', rightLang: 'en' },
        { id: 'tab-2', leftText: 'left two', rightText: 'right two', leftLang: 'en', rightLang: 'ja' },
      ],
      activeTabId: 'tab-2',
    });
    restarted.open();
    restarted.send({ type: 'ready' });
    await waitFor(() => restarted.posted.some((message) => message.type === 'init'));
    const init = restarted.posted.find((message) => message.type === 'init');
    assert.ok(init);
    assert.deepEqual(init.tabs, [
      { id: 'tab-1', leftText: 'left one', rightText: 'right one', leftLang: 'zh-Hans', rightLang: 'en' },
      { id: 'tab-2', leftText: 'left two', rightText: 'right two', leftLang: 'en', rightLang: 'ja' },
    ]);
    assert.equal(init.activeTabId, 'tab-2');
    assert.equal(init.leftLang, 'en');
    assert.equal(init.rightLang, 'ja');
  } finally {
    restarted.cleanup();
  }
});

test('multi-tab translations stay isolated by tabId and persist background results', async () => {
  const pendingResolvers = new Map<string, (response: Response) => void>();
  const harness = createHarness((_url, init) => {
    const body = String(init?.body ?? '');
    if (body.includes('slow-a') || body.includes('slow-c')) {
      const id = body.includes('slow-a') ? 'slow-a' : 'slow-c';
      const signal = init?.signal as AbortSignal;
      return new Promise<Response>((resolve, reject) => {
        pendingResolvers.set(id, resolve);
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    }
    if (body.includes('こんにちは')) return jsonChat('Hello');
    return jsonChat('B');
  });
  try {
    harness.open();
    harness.send({ type: 'ready' });
    await waitFor(() => harness.posted.some((message) => message.type === 'init'));
    harness.send({
      type: 'syncTabs',
      tabs: [
        { id: 'tab-1', leftText: 'tab one', rightText: '', leftLang: 'zh-Hans', rightLang: 'en' },
        { id: 'tab-2', leftText: 'tab two', rightText: '', leftLang: 'zh-Hans', rightLang: 'en' },
        { id: 'tab-3', leftText: 'tab three', rightText: '', leftLang: 'zh-Hans', rightLang: 'en' },
      ],
      activeTabId: 'tab-1',
    });
    await waitFor(() => {
      const saved = harness.globalState.get('transeditor.tabs.v1') as { tabs?: unknown[] } | undefined;
      return Array.isArray(saved?.tabs) && saved.tabs.length === 3;
    });

    harness.send({
      type: 'translate',
      tabId: 'tab-1',
      revision: 1,
      sourceSide: 'left',
      text: 'slow-a',
      from: 'en',
      to: 'zh-Hans',
      autoDetect: false,
    });
    await waitFor(() => harness.fetches.length === 1);
    assert.equal(harness.fetches[0].signal.aborted, false);

    // A fast background tab completes while tab-1 is still running.
    harness.send({
      type: 'translate',
      tabId: 'tab-2',
      revision: 1,
      sourceSide: 'left',
      text: 'fast-b',
      from: 'en',
      to: 'zh-Hans',
      autoDetect: false,
    });
    await waitFor(() =>
      harness.posted.some(
        (message) =>
          message.type === 'result' && message.tabId === 'tab-2' && message.revision === 1 && message.text === 'B',
      ),
    );
    assert.equal(harness.fetches[0].signal.aborted, false);
    const savedAfterFast = harness.globalState.get('transeditor.tabs.v1') as {
      tabs: Array<{ id: string; rightText: string }>;
      activeTabId: string;
    };
    assert.equal(savedAfterFast.activeTabId, 'tab-1');
    assert.equal(savedAfterFast.tabs.find((tab) => tab.id === 'tab-2')?.rightText, 'B');

    // tab-3 runs in parallel with tab-1; cancelling tab-1 must not abort tab-3.
    harness.send({
      type: 'translate',
      tabId: 'tab-3',
      revision: 1,
      sourceSide: 'left',
      text: 'slow-c',
      from: 'en',
      to: 'zh-Hans',
      autoDetect: false,
    });
    await waitFor(() => harness.fetches.length === 3);
    assert.equal(harness.fetches[2].signal.aborted, false);
    harness.send({ type: 'cancel', tabId: 'tab-1' });
    assert.equal(harness.fetches[0].signal.aborted, true);
    assert.equal(harness.fetches[2].signal.aborted, false);
    await delay(20);
    assert.equal(
      harness.posted.some(
        (message) => message.type === 'result' && message.tabId === 'tab-1',
      ),
      false,
    );
    assert.equal(
      harness.posted.some(
        (message) => message.type === 'error' && message.tabId === 'tab-1',
      ),
      false,
    );

    const resolveSlowC = pendingResolvers.get('slow-c');
    assert.ok(resolveSlowC);
    resolveSlowC(jsonChat('C'));
    await waitFor(() =>
      harness.posted.some(
        (message) =>
          message.type === 'result' && message.tabId === 'tab-3' && message.revision === 1 && message.text === 'C',
      ),
    );
    let saved = harness.globalState.get('transeditor.tabs.v1') as {
      tabs: Array<{ id: string; leftLang: string; rightText: string }>;
      activeTabId: string;
    };
    assert.equal(saved.tabs.find((tab) => tab.id === 'tab-3')?.rightText, 'C');
    assert.equal(saved.activeTabId, 'tab-1');

    // Background auto-detection updates that tab and persists without changing the active tab.
    harness.send({
      type: 'translate',
      tabId: 'tab-2',
      revision: 2,
      sourceSide: 'left',
      text: 'こんにちは、世界。',
      from: 'zh-Hans',
      to: 'en',
      autoDetect: true,
    });
    await waitFor(() =>
      harness.posted.some(
        (message) =>
          message.type === 'result' &&
          message.tabId === 'tab-2' &&
          message.revision === 2 &&
          message.text === 'Hello',
      ),
    );
    assert.equal(
      harness.posted.some(
        (message) =>
          message.type === 'langDetected' && message.tabId === 'tab-2' && message.side === 'left' && message.lang === 'ja',
      ),
      true,
    );
    saved = harness.globalState.get('transeditor.tabs.v1') as {
      tabs: Array<{ id: string; leftLang: string; rightText: string }>;
      activeTabId: string;
    };
    const tab2 = saved.tabs.find((tab) => tab.id === 'tab-2');
    assert.equal(tab2?.leftLang, 'ja');
    assert.equal(tab2?.rightText, 'Hello');
    assert.equal(saved.activeTabId, 'tab-1');
  } finally {
    harness.cleanup();
  }
});

test('dispose aborts every in-flight tab translation', async () => {
  const harness = createHarness((_url, init) => {
    const signal = init?.signal as AbortSignal;
    return new Promise<Response>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    });
  });
  try {
    harness.open();
    harness.send({ type: 'ready' });
    await waitFor(() => harness.posted.some((message) => message.type === 'init'));
    harness.send({
      type: 'translate',
      tabId: 'tab-1',
      revision: 1,
      sourceSide: 'left',
      text: 'first',
      from: 'en',
      to: 'zh-Hans',
      autoDetect: false,
    });
    harness.send({
      type: 'translate',
      tabId: 'tab-2',
      revision: 1,
      sourceSide: 'left',
      text: 'second',
      from: 'en',
      to: 'zh-Hans',
      autoDetect: false,
    });
    await waitFor(() => harness.fetches.length === 2);
    harness.cleanup();
    assert.equal(harness.fetches[0].signal.aborted, true);
    assert.equal(harness.fetches[1].signal.aborted, true);
  } finally {
    harness.cleanup();
  }
});
