const SENTENCE_PATTERN = /[^。！？.!?;；]*[。！？.!?;；]\s*|[^。！？.!?;；]+/g;

/**
 * Splits text into units no longer than maxChars. Units concatenate back to the
 * original text; use joinTranslatedUnits to stitch their translations.
 */
export function splitTextIntoUnits(text: string, maxChars: number): string[] {
  if (maxChars < 1) throw new RangeError('maxChars must be >= 1');
  if (text.length <= maxChars) return [text];

  const sentences = text.match(SENTENCE_PATTERN) ?? [text];
  const units: string[] = [];
  let current = '';

  const flush = (): void => {
    if (current !== '') {
      units.push(current);
      current = '';
    }
  };

  for (const sentence of sentences) {
    if (sentence.length <= maxChars) {
      if (current.length + sentence.length > maxChars) flush();
      current += sentence;
      continue;
    }
    flush();
    units.push(...splitLongSentence(sentence, maxChars));
  }
  flush();
  return units;
}

/**
 * Splits one oversized sentence by whitespace, then hard-cuts tokens that are
 * still too long. Whitespace travels with its preceding word so nothing is lost.
 */
function splitLongSentence(sentence: string, maxChars: number): string[] {
  const tokens = sentence.match(/\S+\s*|\s+/g) ?? [sentence];
  const units: string[] = [];
  let current = '';

  for (const token of tokens) {
    if (token.length > maxChars) {
      if (current !== '') {
        units.push(current);
        current = '';
      }
      units.push(...hardCut(token, maxChars));
      continue;
    }
    if (current.length + token.length > maxChars) {
      units.push(current);
      current = '';
    }
    current += token;
  }
  if (current !== '') units.push(current);
  return units;
}

/** Never splits a UTF-16 surrogate pair across two units. */
function hardCut(text: string, maxChars: number): string[] {
  const units: string[] = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(start + maxChars, text.length);
    if (end < text.length) {
      const last = text.charCodeAt(end - 1);
      if (last >= 0xd800 && last <= 0xdbff) {
        end = end - 1 > start ? end - 1 : Math.min(start + 2, text.length);
      }
    }
    units.push(text.slice(start, end));
    start = end;
  }
  return units;
}

/**
 * Packs items into batches respecting both the total character budget and the
 * item count. A single oversized item gets its own batch.
 */
export function packIntoBatches<T>(
  items: T[],
  getText: (item: T) => string,
  maxChars: number,
  maxItems = 20,
): T[][] {
  if (maxChars < 1) throw new RangeError('maxChars must be >= 1');
  if (maxItems < 1) throw new RangeError('maxItems must be >= 1');

  const batches: T[][] = [];
  let current: T[] = [];
  let chars = 0;

  for (const item of items) {
    const length = getText(item).length;
    if (current.length > 0 && (chars + length > maxChars || current.length >= maxItems)) {
      batches.push(current);
      current = [];
      chars = 0;
    }
    current.push(item);
    chars += length;
  }
  if (current.length > 0) batches.push(current);
  return batches;
}

const JOIN_AFTER = /[.!?;:,A-Za-z0-9)]$/;
const JOIN_BEFORE = /^[A-Za-z0-9(\["']/;

/**
 * Stitches translated units. A single space is added only when the junction
 * looks like Latin prose and neither side already provides whitespace, so CJK
 * output stays unspaced.
 */
export function joinTranslatedUnits(units: string[]): string {
  let result = '';
  let previous = '';
  for (const unit of units) {
    if (unit === '') continue;
    if (previous !== '' && JOIN_AFTER.test(previous) && JOIN_BEFORE.test(unit)) {
      result += ' ';
    }
    result += unit;
    previous = unit;
  }
  return result;
}
