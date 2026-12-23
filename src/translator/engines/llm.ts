import { createHash } from 'node:crypto';
import type { TranslateBatchRequest, TranslationEngine } from '../types';

export interface LlmTranslationEngineOptions {
  baseUrl: string;
  model: string;
  systemPrompt: string;
  apiKey: string;
  disableThinking?: boolean;
}

export interface TestLlmConnectionOptions {
  baseUrl: string;
  model: string;
  apiKey: string;
  disableThinking?: boolean;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface TestLlmConnectionResult {
  latencyMs: number;
  model: string;
  reply: string;
}

interface ChatCompletionResponse {
  model?: unknown;
  choices?: Array<{ message?: { content?: unknown; reasoning_content?: unknown } }>;
}

const CHAT_TIMEOUT_MS = 60_000;
const CHAT_TIMEOUT_MESSAGE = 'LLM 请求超时（60s），请检查网络或接口响应后重试。';
const CONNECTION_TIMEOUT_MS = 20_000;
const MODELS_TIMEOUT_MS = 15_000;
const CONNECTION_PROMPT = 'Reply with OK.';
const THINKING_DISABLED_FIELDS = {
  reasoning_effort: 'none',
  enable_thinking: false,
  thinking: { type: 'disabled' },
};
// Endpoints that rejected the thinking fields with HTTP 400 and succeeded on retry.
const thinkingExtensionUnsupported = new Set<string>();

async function postChatCompletion(
  endpoint: string,
  headers: Record<string, string>,
  baseBody: Record<string, unknown>,
  disableThinking: boolean,
  signal: AbortSignal,
): Promise<Response> {
  const supportKey = `${endpoint}\n${String(baseBody.model)}`;
  const withThinkingFields = disableThinking && !thinkingExtensionUnsupported.has(supportKey);
  const body = withThinkingFields ? { ...baseBody, ...THINKING_DISABLED_FIELDS } : baseBody;
  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal,
  });
  if (!withThinkingFields || response.status !== 400) return response;

  // Strict schemas reject the extra fields with 400; retry once without them.
  signal.throwIfAborted();
  await response.text().catch(() => '');
  const retry = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(baseBody),
    signal,
  });
  if (retry.ok) thinkingExtensionUnsupported.add(supportKey);
  return retry;
}

export function isLocalBaseUrl(baseUrl: string): boolean {
  try {
    const hostname = new URL(baseUrl).hostname.toLowerCase();
    return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]';
  } catch {
    return false;
  }
}

export function resolveChatCompletionsUrl(baseUrl: string): string {
  const normalized = baseUrl.replace(/\/+$/, '');
  return normalized.endsWith('/chat/completions') ? normalized : `${normalized}/chat/completions`;
}

export function resolveModelsUrl(baseUrl: string): string {
  let normalized = baseUrl.replace(/\/+$/, '');
  if (normalized.endsWith('/chat/completions')) {
    normalized = normalized.slice(0, -'/chat/completions'.length);
  }
  return normalized.endsWith('/models') ? normalized : `${normalized}/models`;
}

export interface FetchLlmModelsOptions {
  baseUrl: string;
  apiKey: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

interface ModelListItem {
  id?: unknown;
  name?: unknown;
}

export async function fetchLlmModels(options: FetchLlmModelsOptions): Promise<string[]> {
  const baseUrl = options.baseUrl.trim();
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(baseUrl);
  } catch {
    throw new Error('接口地址无效，请填写以 http:// 或 https:// 开头的完整地址。');
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error('接口地址无效，仅支持 http:// 或 https:// 地址。');
  }

  const apiKey = options.apiKey.trim();
  if (apiKey === '' && !isLocalBaseUrl(baseUrl)) {
    throw new Error('远程接口需要 API Key，请填写 API Key 后再拉取模型。');
  }

  const externalSignal = options.signal;
  externalSignal?.throwIfAborted();

  const controller = new AbortController();
  const onAbort = (): void => controller.abort(externalSignal?.reason);
  externalSignal?.addEventListener('abort', onAbort, { once: true });
  const timeoutMs = options.timeoutMs ?? MODELS_TIMEOUT_MS;
  const timer = setTimeout(() => {
    controller.abort(new Error('拉取模型超时，请检查网络或接口响应后重试。'));
  }, timeoutMs);

  const headers: Record<string, string> = {};
  if (apiKey !== '') headers.Authorization = `Bearer ${apiKey}`;
  const endpoint = resolveModelsUrl(baseUrl);

  try {
    const response = await fetch(endpoint, {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).trim().replace(/\s+/g, ' ');
      throw new Error(
        `拉取模型失败：HTTP ${response.status}${detail ? ` ${detail.slice(0, 200)}` : ''}`,
      );
    }

    let data: unknown;
    try {
      data = await response.json();
    } catch {
      controller.signal.throwIfAborted();
      throw new Error('拉取模型失败：响应不是有效的 JSON。');
    }

    let list: unknown[] = [];
    if (Array.isArray(data)) {
      list = data;
    } else if (typeof data === 'object' && data !== null) {
      const record = data as { data?: unknown; models?: unknown };
      if (Array.isArray(record.data)) list = record.data;
      else if (Array.isArray(record.models)) list = record.models;
    }

    const names = new Set<string>();
    for (const entry of list) {
      if (typeof entry !== 'object' || entry === null) continue;
      const item = entry as ModelListItem;
      const id = typeof item.id === 'string' ? item.id.trim() : '';
      const name = typeof item.name === 'string' ? item.name.trim() : '';
      const value = id !== '' ? id : name;
      if (value !== '') names.add(value);
    }
    if (names.size === 0) {
      throw new Error('接口返回了空的模型列表。');
    }
    return Array.from(names).sort();
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onAbort);
  }
}

/**
 * Extracts <seg id="N">...</seg> blocks. Returns null if any id is missing,
 * unknown or duplicated, or if the total count differs from expectedCount.
 */
export function parseTaggedSegments(output: string, expectedCount: number): string[] | null {
  if (!Number.isInteger(expectedCount) || expectedCount < 0) return null;
  if (expectedCount === 0) return [];

  const results: Array<string | undefined> = new Array(expectedCount).fill(undefined);
  const pattern = /<seg id="(\d+)">([\s\S]*?)<\/seg>/g;
  let count = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(output)) !== null) {
    const id = Number(match[1]);
    if (!Number.isInteger(id) || id < 0 || id >= expectedCount || results[id] !== undefined) {
      return null;
    }
    results[id] = match[2].trim();
    count += 1;
  }
  if (count !== expectedCount) return null;
  return results as string[];
}

export class LlmTranslationEngine implements TranslationEngine {
  readonly id = 'llm' as const;
  readonly modelKey: string;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly systemPrompt: string;
  private readonly disableThinking: boolean;
  private readonly apiKey: string;

  constructor(options: LlmTranslationEngineOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.model = options.model;
    this.systemPrompt = options.systemPrompt;
    this.disableThinking = options.disableThinking !== false;
    this.apiKey = options.apiKey.trim();
    this.modelKey = createHash('sha256')
      .update(JSON.stringify([this.baseUrl, this.model, this.systemPrompt, this.disableThinking]), 'utf8')
      .digest('hex');
  }

  async translate(req: TranslateBatchRequest): Promise<string[]> {
    req.signal.throwIfAborted();
    if (req.texts.length === 0) return [];
    if (this.apiKey === '' && !isLocalBaseUrl(this.baseUrl)) {
      throw new Error(
        'LLM API Key 未设置。请点击 "设置" 填写 API Key，或运行命令 "TransEditor: Set LLM API Key" 后再试。',
      );
    }

    if (req.texts.length === 1) {
      return [await this.translateSingle(req.texts[0], req.from, req.to, req.signal)];
    }

    const tagged = req.texts.map((text, index) => `<seg id="${index}">${text}</seg>`).join('\n');
    const prompt =
      `Translate each segment below from ${req.from} to ${req.to}. ` +
      'Return one <seg id="N">...</seg> element per input segment, keeping the exact ids and no extra text.\n\n' +
      tagged;
    const output = await this.chat(prompt, req.signal);
    const parsed = parseTaggedSegments(output, req.texts.length);
    if (parsed !== null) return parsed;

    // Fallback: translate one by one when the model broke the tagged format.
    const results: string[] = [];
    for (const text of req.texts) {
      req.signal.throwIfAborted();
      results.push(await this.translateSingle(text, req.from, req.to, req.signal));
    }
    return results;
  }

  private async translateSingle(text: string, from: string, to: string, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    const prompt =
      `Translate the following text from ${from} to ${to}. ` +
      `Output only the translation, without explanations, notes or extra formatting:\n\n${text}`;
    return this.chat(prompt, signal);
  }

  private async chat(prompt: string, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.apiKey !== '') headers.Authorization = `Bearer ${this.apiKey}`;

    // Manual linkage keeps this compatible with the Node 18 runtime of VS Code 1.85.
    const controller = new AbortController();
    const onAbort = (): void => controller.abort(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => {
      controller.abort(new Error(CHAT_TIMEOUT_MESSAGE));
    }, CHAT_TIMEOUT_MS);

    try {
      const endpoint = resolveChatCompletionsUrl(this.baseUrl);
      const response = await postChatCompletion(
        endpoint,
        headers,
        {
          model: this.model,
          messages: [
            { role: 'system', content: this.systemPrompt },
            { role: 'user', content: prompt },
          ],
        },
        this.disableThinking,
        controller.signal,
      );
      if (!response.ok) {
        const detail = await response.text().catch(() => '');
        throw new Error(
          `LLM request failed: HTTP ${response.status}${detail ? ` ${detail.slice(0, 200)}` : ''}`,
        );
      }

      const data = (await response.json()) as ChatCompletionResponse;
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content !== 'string') {
        throw new Error('LLM response is missing choices[0].message.content.');
      }
      return content.trim();
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
    }
  }
}

/**
 * Sends a minimal chat completion request to verify URL, API key and model.
 * Supports both content and reasoning_content replies for reasoning models.
 */
export async function testLlmConnection(
  options: TestLlmConnectionOptions,
): Promise<TestLlmConnectionResult> {
  const baseUrl = options.baseUrl.trim();
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(baseUrl);
  } catch {
    throw new Error('接口地址无效，请填写以 http:// 或 https:// 开头的完整地址。');
  }
  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    throw new Error('接口地址无效，仅支持 http:// 或 https:// 地址。');
  }

  const model = options.model.trim();
  if (model === '') throw new Error('模型名称不能为空。');

  const apiKey = options.apiKey.trim();
  if (apiKey === '' && !isLocalBaseUrl(baseUrl)) {
    throw new Error('远程接口需要 API Key，请填写 API Key 后再测试连接。');
  }

  const externalSignal = options.signal;
  externalSignal?.throwIfAborted();

  // Manual linkage keeps this compatible with the Node 18 runtime of VS Code 1.85.
  const controller = new AbortController();
  const onAbort = (): void => controller.abort(externalSignal?.reason);
  externalSignal?.addEventListener('abort', onAbort, { once: true });
  const timeoutMs = options.timeoutMs ?? CONNECTION_TIMEOUT_MS;
  const timer = setTimeout(() => {
    controller.abort(new Error('连接测试超时，请检查网络或接口响应后重试。'));
  }, timeoutMs);

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (apiKey !== '') headers.Authorization = `Bearer ${apiKey}`;
  const endpoint = resolveChatCompletionsUrl(baseUrl);
  const disableThinking = options.disableThinking !== false;
  const startedAt = Date.now();

  try {
    const response = await postChatCompletion(
      endpoint,
      headers,
      // No max_tokens: reasoning models may spend it all on reasoning_content.
      {
        model,
        messages: [{ role: 'user', content: CONNECTION_PROMPT }],
      },
      disableThinking,
      controller.signal,
    );
    if (!response.ok) {
      const detail = (await response.text().catch(() => '')).trim().replace(/\s+/g, ' ');
      throw new Error(
        `连接测试失败：HTTP ${response.status}${detail ? ` ${detail.slice(0, 200)}` : ''}`,
      );
    }

    let data: ChatCompletionResponse;
    try {
      data = (await response.json()) as ChatCompletionResponse;
    } catch {
      controller.signal.throwIfAborted();
      throw new Error('连接测试失败：响应不是有效的 JSON。');
    }
    const message = data?.choices?.[0]?.message;
    if (!message) {
      throw new Error('连接测试失败：响应缺少 choices[0].message。');
    }
    const content = typeof message.content === 'string' ? message.content.trim() : '';
    const reasoning = typeof message.reasoning_content === 'string' ? message.reasoning_content.trim() : '';
    const reply = content !== '' ? content : reasoning;
    if (reply === '') {
      throw new Error('连接测试失败：响应中没有可用的 content 或 reasoning_content。');
    }
    const responseModel = typeof data.model === 'string' ? data.model.trim() : '';
    return {
      latencyMs: Date.now() - startedAt,
      model: responseModel !== '' ? responseModel : model,
      reply: reply.slice(0, 40),
    };
  } finally {
    clearTimeout(timer);
    externalSignal?.removeEventListener('abort', onAbort);
  }
}
