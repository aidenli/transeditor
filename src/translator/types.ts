export type EngineId = 'llm';

export interface Language {
  code: string;
  label: string;
}

export const LANGUAGES: readonly Language[] = [
  { code: 'zh-Hans', label: '简体中文' },
  { code: 'zh-Hant', label: '繁體中文' },
  { code: 'en', label: 'English' },
  { code: 'ja', label: '日本語' },
  { code: 'ko', label: '한국어' },
  { code: 'fr', label: 'Français' },
  { code: 'de', label: 'Deutsch' },
  { code: 'es', label: 'Español' },
  { code: 'ru', label: 'Русский' },
  { code: 'pt', label: 'Português' },
  { code: 'it', label: 'Italiano' },
  { code: 'ar', label: 'العربية' },
  { code: 'vi', label: 'Tiếng Việt' },
  { code: 'th', label: 'ไทย' },
  { code: 'id', label: 'Bahasa Indonesia' },
  { code: 'nl', label: 'Nederlands' },
];

export interface TranslateBatchRequest {
  texts: string[];
  from: string;
  to: string;
  signal: AbortSignal;
}

export interface TranslationEngine {
  readonly id: EngineId;
  /** Part of the cache key so changing model/endpoint never reuses stale translations. */
  readonly modelKey: string;
  translate(req: TranslateBatchRequest): Promise<string[]>;
}
