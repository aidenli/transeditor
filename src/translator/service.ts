import { LruCache, buildCacheKey, planParagraphs } from './diffCache';
import { joinTranslatedUnits, packIntoBatches, splitTextIntoUnits } from './chunker';
import type { TranslationEngine } from './types';

export interface TranslationProgress {
  text: string;
  completedBatches: number;
  totalBatches: number;
  cacheHits: number;
  translatedParagraphs: number;
}

export interface TranslateDocumentOptions {
  text: string;
  from: string;
  to: string;
  engine: TranslationEngine;
  signal: AbortSignal;
  concurrency: number;
  maxCharsPerBatch: number;
  existingTargetText?: string;
  onProgress?: (progress: TranslationProgress) => void;
}

export interface TranslateDocumentResult {
  text: string;
  skippedReason?: 'same-language';
  cacheHits: number;
  translatedParagraphs: number;
}

interface PendingParagraph {
  source: string;
  units: string[];
  translated: Array<string | undefined>;
  done: boolean;
}

interface BatchItem {
  paragraph: number;
  unit: number;
}

/** Resolves/rejects with the promise, but rejects immediately when the signal aborts. */
function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      try {
        signal.throwIfAborted();
      } catch (error) {
        reject(error);
      }
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

export class TranslationService {
  constructor(private readonly cache = new LruCache<string, string>()) {}

  async translateDocument(options: TranslateDocumentOptions): Promise<TranslateDocumentResult> {
    const {
      text,
      from,
      to,
      engine,
      signal,
      concurrency,
      maxCharsPerBatch,
      existingTargetText,
      onProgress,
    } = options;

    if (from === to) {
      return { text, skippedReason: 'same-language', cacheHits: 0, translatedParagraphs: 0 };
    }
    if (text === '') {
      return { text: '', cacheHits: 0, translatedParagraphs: 0 };
    }
    signal.throwIfAborted();

    const keyOf = (paragraph: string): string =>
      buildCacheKey(engine.id, engine.modelKey, from, to, paragraph);
    const plan = planParagraphs(text, (paragraph) => this.cache.get(keyOf(paragraph)));

    const pending: PendingParagraph[] = plan.pending.map((source) => {
      const units = splitTextIntoUnits(source, maxCharsPerBatch);
      return {
        source,
        units,
        translated: new Array<string | undefined>(units.length).fill(undefined),
        done: false,
      };
    });

    const occurrences = new Array<number>(pending.length).fill(0);
    let cacheHits = 0;
    for (const slot of plan.slots) {
      if (slot.kind === 'cached') cacheHits += 1;
      if (slot.kind === 'pending' && slot.uniqueIndex !== undefined) occurrences[slot.uniqueIndex] += 1;
    }

    const items: BatchItem[] = [];
    for (let paragraph = 0; paragraph < pending.length; paragraph++) {
      for (let unit = 0; unit < pending[paragraph].units.length; unit++) {
        items.push({ paragraph, unit });
      }
    }
    const batches = packIntoBatches(
      items,
      (item) => pending[item.paragraph].units[item.unit],
      maxCharsPerBatch,
    );

    const totalBatches = batches.length;
    let completedBatches = 0;
    let translatedParagraphs = 0;
    const existingLines = existingTargetText ? existingTargetText.split(/\r?\n/) : [];

    const render = (): string =>
      plan.slots
        .map((slot, slotIndex) => {
          if (slot.kind === 'blank') return slot.source;
          if (slot.kind === 'cached') return slot.translation ?? slot.source;
          const paragraph = pending[slot.uniqueIndex ?? 0];
          if (paragraph.done) return joinTranslatedUnits(paragraph.translated as string[]);
          return existingLines[slotIndex] ?? '';
        })
        .join('\n');

    const emit = (): void => {
      onProgress?.({
        text: render(),
        completedBatches,
        totalBatches,
        cacheHits,
        translatedParagraphs,
      });
    };

    emit();

    if (totalBatches === 0) {
      return { text: render(), cacheHits, translatedParagraphs };
    }

    let nextBatch = 0;
    let failed = false;

    const worker = async (): Promise<void> => {
      while (true) {
        if (failed) return;
        signal.throwIfAborted();
        const batchIndex = nextBatch;
        if (batchIndex >= totalBatches) return;
        nextBatch += 1;

        const batch = batches[batchIndex];
        const texts = batch.map((item) => pending[item.paragraph].units[item.unit]);
        let results: string[];
        try {
          results = await raceAbort(engine.translate({ texts, from, to, signal }), signal);
        } catch (error) {
          failed = true;
          throw error;
        }

        signal.throwIfAborted();
        if (failed) return;
        if (!Array.isArray(results) || results.length !== texts.length) {
          failed = true;
          throw new Error(
            `Translation engine "${engine.id}" returned an invalid result count for ${texts.length} inputs.`,
          );
        }

        for (let index = 0; index < batch.length; index++) {
          const item = batch[index];
          pending[item.paragraph].translated[item.unit] = results[index];
        }
        completedBatches += 1;

        const touched = new Set<number>();
        for (const item of batch) touched.add(item.paragraph);
        for (const paragraphIndex of touched) {
          const paragraph = pending[paragraphIndex];
          if (paragraph.done || !paragraph.translated.every((value) => value !== undefined)) continue;
          paragraph.done = true;
          const translation = joinTranslatedUnits(paragraph.translated as string[]);
          this.cache.set(keyOf(paragraph.source), translation);
          translatedParagraphs += occurrences[paragraphIndex];
        }
        emit();
      }
    };

    const normalizedConcurrency = Number.isFinite(concurrency) ? Math.floor(concurrency) : 0;
    const workerCount =
      normalizedConcurrency <= 0
        ? totalBatches
        : Math.min(normalizedConcurrency, totalBatches);
    await Promise.all(Array.from({ length: workerCount }, () => worker()));

    return { text: render(), cacheHits, translatedParagraphs };
  }
}
