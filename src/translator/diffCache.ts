import { createHash } from 'node:crypto';

export class LruCache<K, V> {
  private readonly map = new Map<K, V>();

  constructor(private readonly capacity = 2000) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new RangeError('LruCache capacity must be a positive integer');
    }
  }

  get size(): number {
    return this.map.size;
  }

  get(key: K): V | undefined {
    if (!this.map.has(key)) return undefined;
    const value = this.map.get(key) as V;
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }

  set(key: K, value: V): void {
    if (this.map.has(key)) this.map.delete(key);
    this.map.set(key, value);
    if (this.map.size > this.capacity) {
      const oldest = this.map.keys().next();
      if (!oldest.done) this.map.delete(oldest.value);
    }
  }
}

export function buildCacheKey(
  engineId: string,
  modelKey: string,
  from: string,
  to: string,
  text: string,
): string {
  const hash = createHash('sha256').update(text, 'utf8').digest('hex');
  return `${engineId}|${modelKey}|${from}|${to}|${hash}`;
}

export type ParagraphKind = 'blank' | 'cached' | 'pending';

export interface ParagraphSlot {
  kind: ParagraphKind;
  source: string;
  /** Present for cached slots. */
  translation?: string;
  /** Index into ParagraphPlan.pending; shared by duplicate paragraphs in one run. */
  uniqueIndex?: number;
}

export interface ParagraphPlan {
  slots: ParagraphSlot[];
  pending: string[];
}

/**
 * Splits text by "\n" (accepting "\r\n") and classifies each paragraph as
 * blank, cached or pending. Identical pending paragraphs in the same document
 * share one pending entry.
 */
export function planParagraphs(
  text: string,
  lookup: (paragraph: string) => string | undefined,
): ParagraphPlan {
  const slots: ParagraphSlot[] = [];
  const pending: string[] = [];
  const pendingIndex = new Map<string, number>();

  for (const paragraph of text.split(/\r?\n/)) {
    if (paragraph.trim() === '') {
      slots.push({ kind: 'blank', source: paragraph });
      continue;
    }
    const cached = lookup(paragraph);
    if (cached !== undefined) {
      slots.push({ kind: 'cached', source: paragraph, translation: cached });
      continue;
    }
    let uniqueIndex = pendingIndex.get(paragraph);
    if (uniqueIndex === undefined) {
      uniqueIndex = pending.length;
      pending.push(paragraph);
      pendingIndex.set(paragraph, uniqueIndex);
    }
    slots.push({ kind: 'pending', source: paragraph, uniqueIndex });
  }
  return { slots, pending };
}
