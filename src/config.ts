import * as vscode from 'vscode';
import { isValidHexColor, normalizeHexColor } from './highlightColor';

export { isValidHexColor, normalizeHexColor } from './highlightColor';

export const API_KEY_SECRET = 'transeditor.llm.apiKey';

export interface TransEditorConfig {
  debounceMs: number;
  concurrency: number;
  ui: {
    highlightColor: string;
  };
  llm: {
    baseUrl: string;
    model: string;
    systemPrompt: string;
    disableThinking: boolean;
    maxCharsPerBatch: number;
  };
}

export interface SaveConfigInput {
  baseUrl: string;
  apiKey: string;
  model: string;
  systemPrompt: string;
  disableThinking: boolean;
  debounceMs: number;
  concurrency: number;
  maxCharsPerBatch: number;
  highlightColor: string;
}

export function readConfig(): TransEditorConfig {
  const config = vscode.workspace.getConfiguration('transeditor');
  return {
    debounceMs: config.get<number>('debounceMs', 1000),
    concurrency: config.get<number>('concurrency', 0),
    ui: {
      highlightColor: normalizeHexColor(config.get<string>('ui.highlightColor', '#FDE68A')),
    },
    llm: {
      baseUrl: config.get<string>('llm.baseUrl', 'https://api.openai.com/v1'),
      model: config.get<string>('llm.model', 'gpt-4o-mini'),
      systemPrompt: config.get<string>(
        'llm.systemPrompt',
        'You are a precise translator. Translate faithfully without adding explanations, notes, or extra formatting.',
      ),
      disableThinking: config.get<boolean>('llm.disableThinking', true),
      maxCharsPerBatch: config.get<number>('llm.maxCharsPerBatch', 3000),
    },
  };
}

export async function getApiKey(context: vscode.ExtensionContext): Promise<string> {
  return (await context.secrets.get(API_KEY_SECRET)) ?? '';
}

export async function setApiKey(context: vscode.ExtensionContext, apiKey: string): Promise<void> {
  const trimmed = apiKey.trim();
  if (trimmed === '') {
    await context.secrets.delete(API_KEY_SECRET);
  } else {
    await context.secrets.store(API_KEY_SECRET, trimmed);
  }
}

function clamp(value: number, min: number, max: number, fallback: number): number {
  const numeric = Number.isFinite(value) ? value : fallback;
  return Math.min(max, Math.max(min, numeric));
}

export async function saveConfig(
  context: vscode.ExtensionContext,
  input: SaveConfigInput,
): Promise<void> {
  if (!isValidHexColor(input.highlightColor)) {
    throw new Error('高亮颜色格式无效，请使用 #RRGGBB 或 #RGB。');
  }
  const config = vscode.workspace.getConfiguration('transeditor');
  const target = vscode.ConfigurationTarget.Global;
  await config.update('debounceMs', clamp(input.debounceMs, 300, 5000, 1000), target);
  await config.update('concurrency', clamp(Math.floor(input.concurrency), 0, 50, 0), target);
  await config.update(
    'llm.maxCharsPerBatch',
    clamp(input.maxCharsPerBatch, 500, 12000, 3000),
    target,
  );
  await config.update('llm.baseUrl', input.baseUrl.trim(), target);
  await config.update('llm.model', input.model.trim(), target);
  await config.update('llm.systemPrompt', input.systemPrompt, target);
  await config.update(
    'llm.disableThinking',
    typeof input.disableThinking === 'boolean' ? input.disableThinking : true,
    target,
  );
  await config.update('ui.highlightColor', normalizeHexColor(input.highlightColor), target);
  await setApiKey(context, input.apiKey);
}
