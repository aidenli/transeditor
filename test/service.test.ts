import test from 'node:test';
import assert from 'node:assert/strict';
import { TranslationService, type TranslateDocumentOptions, type TranslationProgress } from '../src/translator/service';
import {
  LlmTranslationEngine,
  fetchLlmModels,
  parseTaggedSegments,
  resolveModelsUrl,
  testLlmConnection,
} from '../src/translator/engines/llm';
import type { TranslateBatchRequest, TranslationEngine } from '../src/translator/types';

class MockEngine implements TranslationEngine {
  readonly id = 'llm' as const;
  modelKey = 'mock';
  readonly calls: string[][] = [];
  active = 0;
  maxActive = 0;

  constructor(
    private readonly translateText: (text: string) => string = (text) => text.toUpperCase(),
    private readonly delayMs = 0,
  ) {}

  async translate(req: TranslateBatchRequest): Promise<string[]> {
    this.calls.push(req.texts);
    this.active += 1;
    this.maxActive = Math.max(this.maxActive, this.active);
    if (this.delayMs > 0) {
      await new Promise<void>((resolve) => setTimeout(resolve, this.delayMs));
    }
    this.active -= 1;
    return req.texts.map((text) => this.translateText(text));
  }
}

function options(
  engine: TranslationEngine,
  text: string,
  overrides: Partial<TranslateDocumentOptions> = {},
): TranslateDocumentOptions {
  return {
    text,
    engine,
    from: 'zh-Hans',
    to: 'en',
    signal: new AbortController().signal,
    concurrency: 2,
    maxCharsPerBatch: 100,
    ...overrides,
  };
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' && error !== null && (error as { name?: unknown }).name === 'AbortError'
  );
}

test('translates each unique paragraph once and reuses the cache afterwards', async () => {
  const engine = new MockEngine((text) => `[${text}]`);
  const service = new TranslationService();

  const first = await service.translateDocument(options(engine, 'A\n\nA\nB'));
  assert.equal(first.text, '[A]\n\n[A]\n[B]');
  assert.equal(first.cacheHits, 0);
  assert.equal(first.translatedParagraphs, 3);
  assert.deepEqual(engine.calls, [['A', 'B']]);

  const second = await service.translateDocument(options(engine, 'A\n\nA\nB'));
  assert.equal(second.text, '[A]\n\n[A]\n[B]');
  assert.equal(second.cacheHits, 3);
  assert.equal(second.translatedParagraphs, 0);
  assert.equal(engine.calls.length, 1);

  const third = await service.translateDocument(options(engine, 'A\n\nC\nB'));
  assert.equal(third.text, '[A]\n\n[C]\n[B]');
  assert.equal(third.cacheHits, 2);
  assert.equal(third.translatedParagraphs, 1);
  assert.equal(engine.calls.length, 2);
  assert.deepEqual(engine.calls[1], ['C']);
});

test('reports progress after every batch without leaking source text for pending paragraphs', async () => {
  const engine = new MockEngine();
  const service = new TranslationService();
  const progress: TranslationProgress[] = [];

  const result = await service.translateDocument(
    options(engine, 'aaaa\nbbbb\ncccc', {
      maxCharsPerBatch: 4,
      concurrency: 1,
      onProgress: (event) => progress.push(event),
    }),
  );

  assert.equal(result.text, 'AAAA\nBBBB\nCCCC');
  assert.deepEqual(engine.calls, [['aaaa'], ['bbbb'], ['cccc']]);
  assert.deepEqual(
    progress.map((event) => [
      event.completedBatches,
      event.totalBatches,
      event.translatedParagraphs,
      event.text,
    ]),
    [
      [0, 3, 0, '\n\n'],
      [1, 3, 1, 'AAAA\n\n'],
      [2, 3, 2, 'AAAA\nBBBB\n'],
      [3, 3, 3, 'AAAA\nBBBB\nCCCC'],
    ],
  );
  assert.equal(
    progress.some((event) => event.text.includes('aaaa') || event.text.includes('bbbb') || event.text.includes('cccc')),
    false,
  );
});

test('fills cached paragraphs immediately and only translates new ones', async () => {
  const engine = new MockEngine();
  const service = new TranslationService();
  await service.translateDocument(options(engine, 'cached'));
  engine.calls.length = 0;

  const progress: TranslationProgress[] = [];
  const result = await service.translateDocument(
    options(engine, 'cached\n\nnew', {
      concurrency: 1,
      onProgress: (event) => progress.push(event),
    }),
  );

  assert.equal(result.text, 'CACHED\n\nNEW');
  assert.equal(result.cacheHits, 1);
  assert.equal(result.translatedParagraphs, 1);
  assert.deepEqual(engine.calls, [['new']]);
  assert.equal(progress[0].text, 'CACHED\n\n');
  assert.equal(progress[0].cacheHits, 1);
  assert.equal(progress[0].totalBatches, 1);
  assert.equal(progress.at(-1)?.text, 'CACHED\n\nNEW');
});

test('keeps existing target lines as placeholders while pending paragraphs translate', async () => {
  const engine = new MockEngine();
  const service = new TranslationService();
  const progress: TranslationProgress[] = [];

  const result = await service.translateDocument(
    options(engine, 'aaaa\nbbbb', {
      maxCharsPerBatch: 4,
      concurrency: 1,
      existingTargetText: 'OLD-A\nOLD-B',
      onProgress: (event) => progress.push(event),
    }),
  );

  assert.equal(result.text, 'AAAA\nBBBB');
  assert.deepEqual(
    progress.map((event) => event.text),
    ['OLD-A\nOLD-B', 'AAAA\nOLD-B', 'AAAA\nBBBB'],
  );
  assert.equal(
    progress.some((event) => event.text.includes('aaaa') || event.text.includes('bbbb')),
    false,
  );

  // Without existingTargetText (or with an empty one), pending lines stay empty.
  const emptyCases: Array<{
    existingTargetText: string | undefined;
    source: string;
    afterFirstBatch: string;
    finalText: string;
  }> = [
    {
      existingTargetText: undefined,
      source: 'cccc\ndddd',
      afterFirstBatch: 'CCCC\n',
      finalText: 'CCCC\nDDDD',
    },
    {
      existingTargetText: '',
      source: 'eeee\nffff',
      afterFirstBatch: 'EEEE\n',
      finalText: 'EEEE\nFFFF',
    },
  ];
  for (const testCase of emptyCases) {
    const emptyProgress: TranslationProgress[] = [];
    await service.translateDocument(
      options(engine, testCase.source, {
        maxCharsPerBatch: 4,
        concurrency: 1,
        existingTargetText: testCase.existingTargetText,
        onProgress: (event) => emptyProgress.push(event),
      }),
    );
    assert.deepEqual(
      emptyProgress.map((event) => event.text),
      ['\n', testCase.afterFirstBatch, testCase.finalText],
    );
    assert.equal(
      emptyProgress.some(
        (event) =>
          event.text.includes('cccc') ||
          event.text.includes('dddd') ||
          event.text.includes('eeee') ||
          event.text.includes('ffff'),
      ),
      false,
    );
  }
});

test('stitches translated chunks with joinTranslatedUnits when caching and rendering', async () => {
  const mapping: Record<string, string> = {
    '第一句。': 'First sentence.',
    '第二句。': 'Second sentence.',
  };
  const engine = new MockEngine((text) => mapping[text] ?? text);
  const service = new TranslationService();

  const first = await service.translateDocument(
    options(engine, '第一句。第二句。', { maxCharsPerBatch: 4, concurrency: 1 }),
  );
  assert.equal(first.text, 'First sentence. Second sentence.');
  assert.deepEqual(engine.calls, [['第一句。'], ['第二句。']]);

  // Second run is served from the cache; the stored paragraph must already be stitched.
  const second = await service.translateDocument(
    options(engine, '第一句。第二句。', { maxCharsPerBatch: 4, concurrency: 1 }),
  );
  assert.equal(second.text, 'First sentence. Second sentence.');
  assert.equal(second.cacheHits, 1);
  assert.equal(engine.calls.length, 2);
});

test('never exceeds the configured concurrency', async () => {
  const engine = new MockEngine((text) => text.toUpperCase(), 15);
  const service = new TranslationService();

  const result = await service.translateDocument(
    options(engine, 'p0\np1\np2\np3\np4\np5', { maxCharsPerBatch: 2, concurrency: 2 }),
  );

  assert.equal(result.text, 'P0\nP1\nP2\nP3\nP4\nP5');
  assert.equal(engine.calls.length, 6);
  assert.equal(engine.maxActive, 2);
});

test('concurrency 0 schedules all batches concurrently without a limit', async () => {
  const engine = new MockEngine((text) => text.toUpperCase(), 15);
  const service = new TranslationService();
  const result = await service.translateDocument(
    options(engine, 'a0\na1\na2\na3', { maxCharsPerBatch: 2, concurrency: 0 }),
  );
  assert.equal(result.text, 'A0\nA1\nA2\nA3');
  assert.equal(engine.calls.length, 4);
  assert.equal(engine.maxActive, 4);
});

test('aborts promptly and stops scheduling new batches', async () => {
  let started = 0;
  let notifyStarted!: () => void;
  const twoStarted = new Promise<void>((resolve) => {
    notifyStarted = resolve;
  });
  const engine: TranslationEngine = {
    id: 'llm',
    modelKey: 'stub',
    translate: () => {
      started += 1;
      if (started === 2) notifyStarted();
      // Deliberately ignores the abort signal: the service must still reject immediately.
      return new Promise<string[]>(() => undefined);
    },
  };
  const service = new TranslationService();
  const controller = new AbortController();

  const promise = service.translateDocument(
    options(engine, 'a0\na1\na2\na3\na4', {
      signal: controller.signal,
      maxCharsPerBatch: 2,
      concurrency: 2,
    }),
  );

  await twoStarted;
  controller.abort();
  await assert.rejects(promise, isAbortError);
  assert.equal(started, 2);
});

test('rejects immediately when the signal is already aborted', async () => {
  const engine = new MockEngine();
  const service = new TranslationService();
  const controller = new AbortController();
  controller.abort();

  await assert.rejects(
    service.translateDocument(options(engine, 'hello', { signal: controller.signal })),
    isAbortError,
  );
  assert.equal(engine.calls.length, 0);
});

test('skips translation when source and target languages match', async () => {
  const engine = new MockEngine();
  const service = new TranslationService();

  const result = await service.translateDocument(
    options(engine, 'hello\nworld', {
      from: 'en',
      to: 'en',
      onProgress: () => assert.fail('same-language runs must not report progress'),
    }),
  );

  assert.equal(result.text, 'hello\nworld');
  assert.equal(result.skippedReason, 'same-language');
  assert.equal(result.cacheHits, 0);
  assert.equal(result.translatedParagraphs, 0);
  assert.equal(engine.calls.length, 0);
});

test('returns an empty string for empty input without calling the engine', async () => {
  const engine = new MockEngine();
  const service = new TranslationService();
  const result = await service.translateDocument(options(engine, ''));
  assert.equal(result.text, '');
  assert.equal(engine.calls.length, 0);
});

test('a different engine modelKey does not reuse cached translations', async () => {
  const service = new TranslationService();
  const first = new MockEngine((text) => `A:${text}`);
  const second = new MockEngine((text) => `B:${text}`);
  second.modelKey = 'other-model';

  assert.equal((await service.translateDocument(options(first, 'hello'))).text, 'A:hello');
  assert.equal((await service.translateDocument(options(second, 'hello'))).text, 'B:hello');
  assert.equal(second.calls.length, 1);
});

test('parseTaggedSegments extracts valid tagged segments', () => {
  assert.deepEqual(parseTaggedSegments('Sure:\n<seg id="0">你好</seg>\n<seg id="1">世界</seg>', 2), [
    '你好',
    '世界',
  ]);
  assert.deepEqual(parseTaggedSegments('<seg id="1">two</seg><seg id="0">one</seg>', 2), ['one', 'two']);
  assert.deepEqual(parseTaggedSegments('<seg id="0">  spaced  </seg>', 1), ['spaced']);
  assert.deepEqual(parseTaggedSegments('<seg id="0">line1\nline2</seg>', 1), ['line1\nline2']);
  assert.deepEqual(parseTaggedSegments('ignored', 0), []);
});

test('parseTaggedSegments rejects broken or incomplete output', () => {
  assert.equal(parseTaggedSegments('plain text', 2), null);
  assert.equal(parseTaggedSegments('<seg id="0">only one</seg>', 2), null);
  assert.equal(parseTaggedSegments('<seg id="0">a</seg><seg id="0">b</seg>', 2), null);
  assert.equal(parseTaggedSegments('<seg id="0">a</seg><seg id="2">c</seg>', 2), null);
  assert.equal(parseTaggedSegments('<seg id="0">a</seg><seg id="1">b</seg><seg id="2">c</seg>', 2), null);
  assert.equal(parseTaggedSegments('<seg id="0">a</seg><seg id="1">b</seg>', 2.5), null);
});

function stubFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>): () => void {
  const original = globalThis.fetch;
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    return Promise.resolve(handler(url, init));
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

function chatResponse(content: string): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

test('LlmTranslationEngine modelKey covers baseUrl, model and systemPrompt', () => {
  const base = {
    baseUrl: 'https://api.example.com/v1',
    model: 'model-a',
    systemPrompt: 'sys',
    apiKey: '',
  };
  const key = new LlmTranslationEngine(base).modelKey;
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.equal(new LlmTranslationEngine(base).modelKey, key);
  assert.equal(
    new LlmTranslationEngine({ ...base, baseUrl: 'https://api.example.com/v1/' }).modelKey,
    key,
  );
  assert.notEqual(
    new LlmTranslationEngine({ ...base, baseUrl: 'https://api.example.com/v2' }).modelKey,
    key,
  );
  assert.notEqual(new LlmTranslationEngine({ ...base, model: 'model-b' }).modelKey, key);
  assert.notEqual(new LlmTranslationEngine({ ...base, systemPrompt: 'sys2' }).modelKey, key);
  assert.notEqual(new LlmTranslationEngine({ ...base, disableThinking: false }).modelKey, key);
  assert.equal(
    new LlmTranslationEngine({ ...base, disableThinking: true }).modelKey,
    key,
  );
});

test('LlmTranslationEngine sends a single prompt for one text and includes the API key', async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const restore = stubFetch((url, init) => {
    calls.push({ url, init: init ?? {} });
    return chatResponse(' 你好 ');
  });
  try {
    const engine = new LlmTranslationEngine({
      baseUrl: 'https://api.example.com/v1/',
      model: 'test-model',
      systemPrompt: 'sys',
      apiKey: 'secret',
    });
    const results = await engine.translate({
      texts: ['hello'],
      from: 'en',
      to: 'zh-Hans',
      signal: new AbortController().signal,
    });

    assert.deepEqual(results, ['你好']);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.example.com/v1/chat/completions');
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers.Authorization, 'Bearer secret');
    const body = JSON.parse(String(calls[0].init.body)) as {
      model: string;
      messages: Array<{ role: string; content: string }>;
    };
    assert.equal(body.model, 'test-model');
    assert.equal(body.messages[0].content, 'sys');
    assert.ok(body.messages[1].content.includes('hello'));
    assert.ok(!body.messages[1].content.includes('<seg'));
  } finally {
    restore();
  }
});

test('LlmTranslationEngine accepts baseUrl values that already end with /chat/completions', async () => {
  const urls: string[] = [];
  const restore = stubFetch((url) => {
    urls.push(url);
    return chatResponse('ok');
  });
  try {
    const make = (baseUrl: string): LlmTranslationEngine =>
      new LlmTranslationEngine({ baseUrl, model: 'm', systemPrompt: 'sys', apiKey: 'k' });
    for (const baseUrl of [
      'https://api.example.com/v1',
      'https://api.example.com/v1/',
      'https://api.example.com/v1/chat/completions',
      'https://api.example.com/v1/chat/completions/',
    ]) {
      await make(baseUrl).translate({
        texts: ['hello'],
        from: 'en',
        to: 'zh-Hans',
        signal: new AbortController().signal,
      });
    }
    assert.deepEqual(urls, [
      'https://api.example.com/v1/chat/completions',
      'https://api.example.com/v1/chat/completions',
      'https://api.example.com/v1/chat/completions',
      'https://api.example.com/v1/chat/completions',
    ]);
  } finally {
    restore();
  }
});

test('LlmTranslationEngine times out a hanging request after 60s', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let forwarded: AbortSignal | undefined;
  const restore = stubFetch((_url, init) => {
    forwarded = init?.signal ?? undefined;
    return new Promise<Response>((_resolve, reject) => {
      forwarded?.addEventListener('abort', () => reject(forwarded?.reason), { once: true });
    });
  });
  try {
    const engine = new LlmTranslationEngine({
      baseUrl: 'https://api.example.com/v1',
      model: 'm',
      systemPrompt: 'sys',
      apiKey: 'k',
    });
    const promise = engine.translate({
      texts: ['hello'],
      from: 'en',
      to: 'zh-Hans',
      signal: new AbortController().signal,
    });
    const signal = forwarded;
    assert.ok(signal, 'fetch must be called');
    assert.equal(signal.aborted, false);

    t.mock.timers.tick(59_999);
    assert.equal(signal.aborted, false);
    t.mock.timers.tick(1);
    await assert.rejects(promise, /LLM 请求超时（60s），请检查网络或接口响应后重试。/);
    assert.equal(signal.aborted, true);
    assert.ok(signal.reason instanceof Error);
    assert.match(signal.reason.message, /LLM 请求超时（60s）/);
  } finally {
    restore();
  }
});

test('LlmTranslationEngine clears its 60s timeout after a completed request', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let forwarded: AbortSignal | undefined;
  const restore = stubFetch((_url, init) => {
    forwarded = init?.signal ?? undefined;
    return chatResponse('你好');
  });
  try {
    const engine = new LlmTranslationEngine({
      baseUrl: 'https://api.example.com/v1',
      model: 'm',
      systemPrompt: 'sys',
      apiKey: 'k',
    });
    const results = await engine.translate({
      texts: ['hello'],
      from: 'en',
      to: 'zh-Hans',
      signal: new AbortController().signal,
    });
    assert.deepEqual(results, ['你好']);
    const signal = forwarded;
    assert.ok(signal);
    t.mock.timers.tick(60_000);
    assert.equal(signal.aborted, false);
  } finally {
    restore();
  }
});

test('LlmTranslationEngine wraps multiple texts in seg tags and parses the response', async () => {
  const bodies: string[] = [];
  const restore = stubFetch((_url, init) => {
    bodies.push(String(init?.body));
    return chatResponse('<seg id="0">Hola</seg>\n<seg id="1">Mundo</seg>');
  });
  try {
    // localhost needs no API key
    const engine = new LlmTranslationEngine({
      baseUrl: 'http://localhost:11434/v1',
      model: 'local',
      systemPrompt: 'sys',
      apiKey: '',
    });
    const results = await engine.translate({
      texts: ['Hello', 'World'],
      from: 'en',
      to: 'es',
      signal: new AbortController().signal,
    });

    assert.deepEqual(results, ['Hola', 'Mundo']);
    assert.equal(bodies.length, 1);
    const prompt = (JSON.parse(bodies[0]) as { messages: Array<{ content: string }> }).messages[1].content;
    assert.ok(prompt.includes('<seg id="0">Hello</seg>'));
    assert.ok(prompt.includes('<seg id="1">World</seg>'));
  } finally {
    restore();
  }
});

test('LlmTranslationEngine falls back to per-text requests when the tagged output is broken', async (t) => {
  for (const broken of ['Hola\nMundo', '<seg id="0">Hola</seg>']) {
    await t.test(`broken response ${JSON.stringify(broken)}`, async () => {
      const prompts: string[] = [];
      const restore = stubFetch((_url, init) => {
        const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> };
        const prompt = body.messages[1].content;
        prompts.push(prompt);
        if (prompt.includes('<seg id=')) return chatResponse(broken);
        return chatResponse(prompt.includes('Hello') ? 'Hola' : 'Mundo');
      });
      try {
        const engine = new LlmTranslationEngine({
          baseUrl: 'https://api.example.com/v1',
          model: 'm',
          systemPrompt: 'sys',
          apiKey: 'k',
        });
        const results = await engine.translate({
          texts: ['Hello', 'World'],
          from: 'en',
          to: 'es',
          signal: new AbortController().signal,
        });

        assert.deepEqual(results, ['Hola', 'Mundo']);
        assert.equal(prompts.length, 3);
        assert.ok(prompts[0].includes('<seg id="0">Hello</seg>'));
        assert.ok(!prompts[1].includes('<seg id='));
        assert.ok(!prompts[2].includes('<seg id='));
      } finally {
        restore();
      }
    });
  }
});

test('LlmTranslationEngine stops the fallback when aborted', async () => {
  const controller = new AbortController();
  let calls = 0;
  const restore = stubFetch((_url, init) => {
    calls += 1;
    if (calls === 1) return chatResponse('broken batch output');
    controller.abort();
    return Promise.reject((init?.signal as AbortSignal).reason);
  });
  try {
    const engine = new LlmTranslationEngine({
      baseUrl: 'https://api.example.com/v1',
      model: 'm',
      systemPrompt: 'sys',
      apiKey: 'k',
    });
    await assert.rejects(
      engine.translate({ texts: ['Hello', 'World'], from: 'en', to: 'es', signal: controller.signal }),
      isAbortError,
    );
    assert.equal(calls, 2);
  } finally {
    restore();
  }
});

test('LlmTranslationEngine asks for an API key for remote endpoints', async () => {
  let called = false;
  const restore = stubFetch(() => {
    called = true;
    return chatResponse('');
  });
  try {
    const engine = new LlmTranslationEngine({
      baseUrl: 'https://api.example.com/v1',
      model: 'm',
      systemPrompt: 'sys',
      apiKey: '   ',
    });
    await assert.rejects(
      engine.translate({
        texts: ['Hello'],
        from: 'en',
        to: 'es',
        signal: new AbortController().signal,
      }),
      /API Key/,
    );
    assert.equal(called, false);
  } finally {
    restore();
  }
});

test('testLlmConnection reports content replies with latency and model', async () => {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const restore = stubFetch((url, init) => {
    calls.push({ url, init: init ?? {} });
    return new Response(
      JSON.stringify({ model: 'gpt-4o-mini-2024', choices: [{ message: { content: ' OK ' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  });
  try {
    const result = await testLlmConnection({
      baseUrl: 'https://api.example.com/v1',
      model: 'gpt-4o-mini',
      apiKey: ' secret-key ',
    });
    assert.equal(result.model, 'gpt-4o-mini-2024');
    assert.equal(result.reply, 'OK');
    assert.equal(typeof result.latencyMs, 'number');
    assert.ok(result.latencyMs >= 0);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://api.example.com/v1/chat/completions');
    const headers = calls[0].init.headers as Record<string, string>;
    assert.equal(headers.Authorization, 'Bearer secret-key');
    const body = JSON.parse(String(calls[0].init.body)) as Record<string, unknown>;
    assert.equal(body.model, 'gpt-4o-mini');
    assert.deepEqual(body.messages, [{ role: 'user', content: 'Reply with OK.' }]);
    assert.equal('max_tokens' in body, false);
  } finally {
    restore();
  }
});

test('testLlmConnection accepts reasoning_content for reasoning models', async () => {
  const urls: string[] = [];
  const longReasoning = `  ${'r'.repeat(60)}  `;
  const restore = stubFetch((url) => {
    urls.push(url);
    return new Response(
      JSON.stringify({ choices: [{ message: { content: null, reasoning_content: longReasoning } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  });
  try {
    const result = await testLlmConnection({
      baseUrl: 'https://api.example.com/v1/chat/completions/',
      model: 'reasoner',
      apiKey: 'k',
    });
    assert.equal(urls[0], 'https://api.example.com/v1/chat/completions');
    assert.equal(result.model, 'reasoner');
    assert.equal(result.reply, 'r'.repeat(40));
    assert.equal(typeof result.latencyMs, 'number');
  } finally {
    restore();
  }
});

test('testLlmConnection surfaces HTTP status and response detail', async () => {
  for (const status of [401, 500]) {
    const restore = stubFetch(
      () =>
        new Response(JSON.stringify({ error: { message: `bad things ${status}` } }), {
          status,
        }),
    );
    try {
      await assert.rejects(
        testLlmConnection({ baseUrl: 'https://api.example.com/v1', model: 'm', apiKey: 'k' }),
        (error: unknown) =>
          error instanceof Error &&
          error.message.includes(`HTTP ${status}`) &&
          error.message.includes(`bad things ${status}`),
      );
    } finally {
      restore();
    }
  }
});

test('testLlmConnection times out hanging requests', async () => {
  let forwarded: AbortSignal | undefined;
  const restore = stubFetch((_url, init) => {
    forwarded = init?.signal ?? undefined;
    return new Promise<Response>((_resolve, reject) => {
      forwarded?.addEventListener('abort', () => reject(forwarded?.reason), { once: true });
    });
  });
  try {
    await assert.rejects(
      testLlmConnection({
        baseUrl: 'https://api.example.com/v1',
        model: 'm',
        apiKey: 'k',
        timeoutMs: 25,
      }),
      /连接测试超时/,
    );
    const signal = forwarded;
    assert.ok(signal);
    assert.equal(signal.aborted, true);
    assert.ok(signal.reason instanceof Error);
    assert.match(signal.reason.message, /连接测试超时/);
  } finally {
    restore();
  }
});

test('testLlmConnection validates URL, model and remote API key before fetching', async () => {
  let fetched = 0;
  const restore = stubFetch(() => {
    fetched += 1;
    return new Response('{}', { status: 200 });
  });
  try {
    for (const baseUrl of ['not a url', 'ftp://example.com/v1', '']) {
      await assert.rejects(
        testLlmConnection({ baseUrl, model: 'm', apiKey: 'k' }),
        /接口地址无效/,
      );
    }
    await assert.rejects(
      testLlmConnection({ baseUrl: 'https://api.example.com/v1', model: '   ', apiKey: 'k' }),
      /模型名称不能为空/,
    );
    await assert.rejects(
      testLlmConnection({ baseUrl: 'https://api.example.com/v1', model: 'm', apiKey: '   ' }),
      /API Key/,
    );
    assert.equal(fetched, 0);
  } finally {
    restore();
  }
});

test('testLlmConnection rejects responses without usable content', async () => {
  const payloads: unknown[] = [
    {},
    { choices: [] },
    { choices: [{ message: { content: '   ', reasoning_content: null } }] },
  ];
  for (const payload of payloads) {
    const restore = stubFetch(
      () =>
        new Response(JSON.stringify(payload), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    try {
      await assert.rejects(
        testLlmConnection({ baseUrl: 'https://api.example.com/v1', model: 'm', apiKey: 'k' }),
        /连接测试失败/,
      );
    } finally {
      restore();
    }
  }
});

test('LlmTranslationEngine disables thinking by default', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const restore = stubFetch((_url, init) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return chatResponse('你好');
  });
  try {
    const engine = new LlmTranslationEngine({
      baseUrl: 'https://thinking-default.example.com/v1',
      model: 'm',
      systemPrompt: 'sys',
      apiKey: 'k',
    });
    await engine.translate({
      texts: ['hello'],
      from: 'en',
      to: 'zh-Hans',
      signal: new AbortController().signal,
    });
    assert.equal(bodies.length, 1);
    assert.equal(bodies[0].reasoning_effort, 'none');
    assert.equal(bodies[0].enable_thinking, false);
    assert.deepEqual(bodies[0].thinking, { type: 'disabled' });
  } finally {
    restore();
  }
});

test('LlmTranslationEngine omits disable-thinking fields when disableThinking is false', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const restore = stubFetch((_url, init) => {
    bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
    return chatResponse('你好');
  });
  try {
    const engine = new LlmTranslationEngine({
      baseUrl: 'https://thinking-off.example.com/v1',
      model: 'm',
      systemPrompt: 'sys',
      apiKey: 'k',
      disableThinking: false,
    });
    await engine.translate({
      texts: ['hello'],
      from: 'en',
      to: 'zh-Hans',
      signal: new AbortController().signal,
    });
    assert.equal(bodies.length, 1);
    assert.equal('reasoning_effort' in bodies[0], false);
    assert.equal('enable_thinking' in bodies[0], false);
    assert.equal('thinking' in bodies[0], false);
  } finally {
    restore();
  }
});

test('LlmTranslationEngine retries without thinking fields on HTTP 400 and remembers it', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const restore = stubFetch((_url, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    bodies.push(body);
    if ('reasoning_effort' in body) {
      return new Response(JSON.stringify({ error: 'unknown field reasoning_effort' }), {
        status: 400,
      });
    }
    return chatResponse('你好');
  });
  try {
    const engine = new LlmTranslationEngine({
      baseUrl: 'https://thinking-fallback.example.com/v1',
      model: 'strict-model',
      systemPrompt: 'sys',
      apiKey: 'k',
    });
    const signal = new AbortController().signal;
    assert.deepEqual(
      await engine.translate({ texts: ['first'], from: 'en', to: 'zh-Hans', signal }),
      ['你好'],
    );
    assert.equal(bodies.length, 2);
    assert.equal(bodies[0].reasoning_effort, 'none');
    assert.equal('reasoning_effort' in bodies[1], false);
    assert.equal('enable_thinking' in bodies[1], false);
    assert.equal('thinking' in bodies[1], false);

    // The endpoint + model is remembered: the next call skips the extension fields.
    assert.deepEqual(
      await engine.translate({ texts: ['second'], from: 'en', to: 'zh-Hans', signal }),
      ['你好'],
    );
    assert.equal(bodies.length, 3);
    assert.equal('reasoning_effort' in bodies[2], false);

    // A different model on the same endpoint tries the fields again.
    const other = new LlmTranslationEngine({
      baseUrl: 'https://thinking-fallback.example.com/v1',
      model: 'other-strict-model',
      systemPrompt: 'sys',
      apiKey: 'k',
    });
    await other.translate({ texts: ['third'], from: 'en', to: 'zh-Hans', signal });
    assert.equal(bodies.length, 5);
    assert.equal(bodies[3].reasoning_effort, 'none');
    assert.equal('reasoning_effort' in bodies[4], false);
  } finally {
    restore();
  }
});

test('testLlmConnection sends disableThinking and retries on HTTP 400', async () => {
  const bodies: Array<Record<string, unknown>> = [];
  const restore = stubFetch((_url, init) => {
    const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
    bodies.push(body);
    if ('reasoning_effort' in body) {
      return new Response('unknown field', { status: 400 });
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  try {
    const result = await testLlmConnection({
      baseUrl: 'https://conn-thinking-fallback.example.com/v1',
      model: 'strict-conn-model',
      apiKey: 'k',
    });
    assert.equal(result.reply, 'OK');
    assert.equal(bodies.length, 2);
    assert.equal(bodies[0].reasoning_effort, 'none');
    assert.equal(bodies[0].enable_thinking, false);
    assert.deepEqual(bodies[0].thinking, { type: 'disabled' });
    assert.equal('reasoning_effort' in bodies[1], false);

    await testLlmConnection({
      baseUrl: 'https://conn-thinking-fallback.example.com/v1',
      model: 'strict-conn-model',
      apiKey: 'k',
    });
    assert.equal(bodies.length, 3);
    assert.equal('reasoning_effort' in bodies[2], false);

    const limited = await testLlmConnection({
      baseUrl: 'https://conn-thinking-fallback.example.com/v1',
      model: 'strict-conn-model',
      apiKey: 'k',
      disableThinking: false,
    });
    assert.equal(limited.reply, 'OK');
    assert.equal(bodies.length, 4);
    assert.equal('reasoning_effort' in bodies[3], false);
  } finally {
    restore();
  }
});

test('resolveModelsUrl handles base URLs, chat completions and models paths', () => {
  assert.equal(resolveModelsUrl('https://api.example.com/v1'), 'https://api.example.com/v1/models');
  assert.equal(resolveModelsUrl('https://api.example.com/v1/'), 'https://api.example.com/v1/models');
  assert.equal(
    resolveModelsUrl('https://api.example.com/v1/chat/completions'),
    'https://api.example.com/v1/models',
  );
  assert.equal(
    resolveModelsUrl('https://api.example.com/v1/chat/completions/'),
    'https://api.example.com/v1/models',
  );
  assert.equal(resolveModelsUrl('https://api.example.com/v1/models'), 'https://api.example.com/v1/models');
  assert.equal(resolveModelsUrl('https://api.example.com/v1/models/'), 'https://api.example.com/v1/models');
});

test('fetchLlmModels parses OpenAI data, array and models response shapes', async () => {
  const shapes: unknown[] = [
    { data: [{ id: 'gpt-b' }, { id: 'gpt-a' }, { id: 'gpt-a' }, { id: '  ' }, {}] },
    [{ id: 'gpt-b' }, { id: 'gpt-a' }],
    { models: [{ id: 'gpt-b' }, { name: 'gpt-a' }, { name: '  ' }] },
  ];
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const restore = stubFetch((url, init) => {
    calls.push({ url, init: init ?? {} });
    return new Response(JSON.stringify(shapes[calls.length - 1]), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  try {
    for (let i = 0; i < shapes.length; i++) {
      const models = await fetchLlmModels({
        baseUrl: 'https://api.example.com/v1',
        apiKey: ' key ',
      });
      assert.deepEqual(models, ['gpt-a', 'gpt-b']);
    }
    assert.equal(calls.length, 3);
    assert.equal(calls[0].url, 'https://api.example.com/v1/models');
    assert.equal(calls[0].init.method, 'GET');
    assert.equal((calls[0].init.headers as Record<string, string>).Authorization, 'Bearer key');
  } finally {
    restore();
  }
});

test('fetchLlmModels surfaces HTTP errors and empty lists', async () => {
  let mode: 'http' | 'empty' = 'http';
  const restore = stubFetch(() =>
    mode === 'http'
      ? new Response('upstream unavailable', { status: 503 })
      : new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
  );
  try {
    await assert.rejects(
      fetchLlmModels({ baseUrl: 'https://api.example.com/v1', apiKey: 'k' }),
      (error: unknown) =>
        error instanceof Error &&
        error.message.includes('HTTP 503') &&
        error.message.includes('upstream unavailable'),
    );
    mode = 'empty';
    await assert.rejects(
      fetchLlmModels({ baseUrl: 'https://api.example.com/v1', apiKey: 'k' }),
      /接口返回了空的模型列表。/,
    );
  } finally {
    restore();
  }
});

test('fetchLlmModels times out hanging requests', async () => {
  let forwarded: AbortSignal | undefined;
  const restore = stubFetch((_url, init) => {
    forwarded = init?.signal ?? undefined;
    return new Promise<Response>((_resolve, reject) => {
      forwarded?.addEventListener('abort', () => reject(forwarded?.reason), { once: true });
    });
  });
  try {
    await assert.rejects(
      fetchLlmModels({ baseUrl: 'https://api.example.com/v1', apiKey: 'k', timeoutMs: 25 }),
      /拉取模型超时/,
    );
    const signal = forwarded;
    assert.ok(signal);
    assert.equal(signal.aborted, true);
  } finally {
    restore();
  }
});

test('fetchLlmModels validates URL and allows keyless local endpoints', async () => {
  const calls: Array<{ url: string; headers: Record<string, string>; method?: string }> = [];
  const restore = stubFetch((url, init) => {
    calls.push({
      url,
      headers: (init?.headers ?? {}) as Record<string, string>,
      method: init?.method,
    });
    return new Response(JSON.stringify({ data: [{ id: 'local-model' }] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  try {
    for (const baseUrl of ['not-a-url', 'ftp://example.com/v1', '']) {
      await assert.rejects(fetchLlmModels({ baseUrl, apiKey: 'k' }), /接口地址无效/);
    }
    await assert.rejects(
      fetchLlmModels({ baseUrl: 'https://api.example.com/v1', apiKey: '   ' }),
      /API Key/,
    );
    assert.equal(calls.length, 0);
    assert.deepEqual(
      await fetchLlmModels({ baseUrl: 'http://localhost:11434/v1', apiKey: '' }),
      ['local-model'],
    );
    assert.equal(calls[0].url, 'http://localhost:11434/v1/models');
    assert.equal(calls[0].headers.Authorization, undefined);
    assert.equal(calls[0].method, 'GET');
  } finally {
    restore();
  }
});
