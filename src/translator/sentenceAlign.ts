export interface TextRange {
  start: number;
  end: number;
}

export interface AlignedSentences {
  sourceRange: TextRange;
  targetRange: TextRange | null;
}

/**
 * Splits one paragraph into trimmed sentence ranges relative to the paragraph.
 * Self-contained (no module-level helpers) so its source can be injected into
 * the webview and both environments share the same rules.
 */
export function splitParagraphSentences(paragraph: string): TextRange[] {
  const ALWAYS_TERMINATORS = new Set(['。', '！', '？', '…', '；', ';']);
  const CONDITIONAL_TERMINATORS = new Set(['.', '!', '?']);
  const ALL_TERMINATORS = new Set(['。', '！', '？', '…', '；', ';', '.', '!', '?']);
  const CLOSERS = new Set(['”', '’', '"', "'", '）', '】', '》', '」', '』', ')', ']']);
  const ABBREVIATION_PATTERN = /(?:^|[^A-Za-z])(?:mrs|mr|ms|prof|dr|jr|sr|etc|vs|e\.g|i\.e)\.$/i;
  const isWhitespace = (ch: string): boolean => /\s/.test(ch);
  const isDigit = (ch: string): boolean => ch >= '0' && ch <= '9';
  const isAbbreviationDot = (text: string, dotIndex: number): boolean => {
    const prefix = text.slice(Math.max(0, dotIndex - 8), dotIndex + 1);
    return ABBREVIATION_PATTERN.test(prefix);
  };
  const isSentenceTerminator = (text: string, index: number): boolean => {
    const ch = text[index];
    if (ALWAYS_TERMINATORS.has(ch)) return true;
    if (!CONDITIONAL_TERMINATORS.has(ch)) return false;
    const nextChar = index + 1 < text.length ? text[index + 1] : '';
    if (nextChar !== '' && !isWhitespace(nextChar) && !CLOSERS.has(nextChar)) return false;
    if (ch === '.') {
      const prevChar = index > 0 ? text[index - 1] : '';
      const after = index + 1 < text.length ? text[index + 1] : '';
      if (isDigit(prevChar) && isDigit(after)) return false;
      if (isAbbreviationDot(text, index)) return false;
    }
    return true;
  };

  const ranges: TextRange[] = [];
  const length = paragraph.length;
  let start = 0;
  while (start < length) {
    while (start < length && isWhitespace(paragraph[start])) start += 1;
    if (start >= length) break;

    let index = start;
    let terminator = -1;
    while (index < length) {
      if (isSentenceTerminator(paragraph, index)) {
        terminator = index;
        break;
      }
      index += 1;
    }

    let contentEnd: number;
    let nextStart: number;
    if (terminator === -1) {
      contentEnd = length;
      nextStart = length;
    } else {
      let cursor = terminator + 1;
      while (
        cursor < length &&
        (ALL_TERMINATORS.has(paragraph[cursor]) || CLOSERS.has(paragraph[cursor]))
      ) {
        cursor += 1;
      }
      contentEnd = cursor;
      nextStart = cursor;
      while (nextStart < length && isWhitespace(paragraph[nextStart])) nextStart += 1;
    }
    while (contentEnd > start && isWhitespace(paragraph[contentEnd - 1])) contentEnd -= 1;
    if (contentEnd > start) ranges.push({ start, end: contentEnd });
    if (nextStart <= start) break;
    start = nextStart;
  }
  return ranges;
}

/**
 * Finds the sentence at sourceOffset and the matching target sentence range.
 * Self-contained so the webview can reuse the exact same logic.
 */
export function findAlignedSentences(
  sourceText: string,
  sourceOffset: number,
  targetText: string,
): AlignedSentences | null {
  const splitParagraphs = (text: string): Array<{ text: string; start: number }> => {
    const paragraphs: Array<{ text: string; start: number }> = [];
    let start = 0;
    for (let index = 0; index <= text.length; index += 1) {
      if (index === text.length || text[index] === '\n') {
        paragraphs.push({ text: text.slice(start, index), start });
        start = index + 1;
      }
    }
    return paragraphs;
  };

  const sourceParagraphs = splitParagraphs(sourceText);
  const targetParagraphs = splitParagraphs(targetText);
  const offset = Math.max(0, Math.min(sourceOffset, sourceText.length));

  let paragraphIndex = 0;
  for (let index = 0; index < sourceParagraphs.length; index += 1) {
    const paragraph = sourceParagraphs[index];
    const paragraphEnd = paragraph.start + paragraph.text.length;
    if (offset <= paragraphEnd) {
      paragraphIndex = index;
      break;
    }
    paragraphIndex = index;
  }

  const sourceParagraph = sourceParagraphs[paragraphIndex];
  if (sourceParagraph.text.trim() === '') return null;
  const sourceSentences = splitParagraphSentences(sourceParagraph.text);
  if (sourceSentences.length === 0) return null;
  const totalSource = sourceSentences.length;
  const localOffset = offset - sourceParagraph.start;

  let sentenceIndex = totalSource - 1;
  for (let index = 0; index < totalSource; index += 1) {
    const sentence = sourceSentences[index];
    if (localOffset >= sentence.start && localOffset <= sentence.end) {
      sentenceIndex = index;
      break;
    }
    if (localOffset < sentence.start) {
      if (index === 0) {
        sentenceIndex = 0;
      } else {
        const previous = sourceSentences[index - 1];
        const distancePrevious = localOffset - previous.end;
        const distanceNext = sentence.start - localOffset;
        sentenceIndex = distancePrevious <= distanceNext ? index - 1 : index;
      }
      break;
    }
  }

  const sourceRange: TextRange = {
    start: sourceParagraph.start + sourceSentences[sentenceIndex].start,
    end: sourceParagraph.start + sourceSentences[sentenceIndex].end,
  };

  const targetParagraph = targetParagraphs[paragraphIndex];
  if (!targetParagraph) return { sourceRange, targetRange: null };
  const targetSentences = splitParagraphSentences(targetParagraph.text);
  if (targetSentences.length === 0) return { sourceRange, targetRange: null };

  let targetRange: TextRange;
  if (totalSource === targetSentences.length) {
    const sentence = targetSentences[sentenceIndex];
    targetRange = {
      start: targetParagraph.start + sentence.start,
      end: targetParagraph.start + sentence.end,
    };
  } else {
    const startIndex = Math.floor((sentenceIndex * targetSentences.length) / totalSource);
    const endIndex = Math.max(
      startIndex,
      Math.floor(((sentenceIndex + 1) * targetSentences.length) / totalSource) - 1,
    );
    targetRange = {
      start: targetParagraph.start + targetSentences[startIndex].start,
      end: targetParagraph.start + targetSentences[endIndex].end,
    };
  }
  return { sourceRange, targetRange };
}
