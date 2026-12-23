import test from 'node:test';
import assert from 'node:assert/strict';
import { LruCache, buildCacheKey, planParagraphs } from '../src/translator/diffCache';

test('LruCache evicts the least recently used entry and refreshes on get', () => {
  const cache = new LruCache<string, number>(2);
  cache.set('a', 1);
  cache.set('b', 2);
  assert.equal(cache.get('a'), 1); // 'a' becomes most recent
  cache.set('c', 3); // evicts 'b'
  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('a'), 1);
  assert.equal(cache.get('c'), 3);
  assert.equal(cache.size, 2);

  cache.set('a', 10); // updating an existing key must not grow the cache
  cache.set('d', 4); // evicts 'c'
  assert.equal(cache.get('c'), undefined);
  assert.equal(cache.get('a'), 10);
  assert.equal(cache.get('d'), 4);
  assert.equal(cache.size, 2);
});

test('LruCache defaults to a capacity of 2000', () => {
  const cache = new LruCache<number, number>();
  for (let i = 0; i < 2005; i++) cache.set(i, i);
  assert.equal(cache.size, 2000);
  assert.equal(cache.get(0), undefined);
  assert.equal(cache.get(4), undefined);
  assert.equal(cache.get(5), 5);
  assert.equal(cache.get(2004), 2004);
});

test('buildCacheKey contains engine, model, languages and a sha256 digest', () => {
  const key = buildCacheKey('llm', 'model-key', 'zh-Hans', 'en', '你好');
  const parts = key.split('|');
  assert.equal(parts.length, 5);
  assert.deepEqual(parts.slice(0, 4), ['llm', 'model-key', 'zh-Hans', 'en']);
  assert.match(parts[4], /^[0-9a-f]{64}$/);

  assert.equal(key, buildCacheKey('llm', 'model-key', 'zh-Hans', 'en', '你好'));
  assert.notEqual(key, buildCacheKey('llm', 'other-model', 'zh-Hans', 'en', '你好'));
  assert.notEqual(key, buildCacheKey('llm', 'model-key', 'en', 'zh-Hans', '你好'));
  assert.notEqual(key, buildCacheKey('llm', 'model-key', 'zh-Hans', 'en', '你好。'));
});

test('planParagraphs passes blank lines through and dedupes pending paragraphs', () => {
  const plan = planParagraphs('Hello\n\nHello\n  \nWorld\nHello', () => undefined);
  assert.deepEqual(plan.pending, ['Hello', 'World']);
  assert.deepEqual(
    plan.slots.map((slot) => slot.kind),
    ['pending', 'blank', 'pending', 'blank', 'pending', 'pending'],
  );
  assert.equal(plan.slots[0].uniqueIndex, 0);
  assert.equal(plan.slots[2].uniqueIndex, 0);
  assert.equal(plan.slots[4].uniqueIndex, 1);
  assert.equal(plan.slots[5].uniqueIndex, 0);
  assert.equal(plan.slots[1].source, '');
  assert.equal(plan.slots[3].source, '  ');
});

test('only inserted, changed or reordered paragraphs become pending', () => {
  const cached = new Map<string, string>([
    ['Alpha', 'A'],
    ['Beta', 'B'],
    ['Gamma', 'C'],
  ]);
  const lookup = (paragraph: string): string | undefined => cached.get(paragraph);

  assert.deepEqual(planParagraphs('Alpha\n\nBeta\nGamma', lookup).pending, []);

  // Reorder, delete Beta, insert Delta and duplicate Alpha.
  const plan = planParagraphs('Gamma\n\nAlpha\nDelta\nAlpha', lookup);
  assert.deepEqual(plan.pending, ['Delta']);
  assert.deepEqual(
    plan.slots.map((slot) => slot.kind),
    ['cached', 'blank', 'cached', 'pending', 'cached'],
  );
  assert.deepEqual(
    plan.slots.filter((slot) => slot.kind === 'cached').map((slot) => slot.translation),
    ['C', 'A', 'A'],
  );

  // Editing one paragraph only schedules that paragraph.
  assert.deepEqual(planParagraphs('Alpha\nBeta edited\nGamma', lookup).pending, ['Beta edited']);
});

test('planParagraphs normalizes CRLF line endings before cache lookup', () => {
  const cached = new Map<string, string>([['Hello', '你好']]);
  const lookup = (paragraph: string): string | undefined => cached.get(paragraph);

  const plan = planParagraphs('Hello\r\n\r\nWorld\r\n', lookup);
  assert.deepEqual(
    plan.slots.map((slot) => slot.kind),
    ['cached', 'blank', 'pending', 'blank'],
  );
  assert.deepEqual(
    plan.slots.map((slot) => slot.source),
    ['Hello', '', 'World', ''],
  );
  assert.deepEqual(plan.pending, ['World']);
  assert.equal(plan.slots[0].translation, '你好');
  assert.equal(
    plan.slots.some((slot) => slot.source.includes('\r')),
    false,
  );

  // The same document with LF endings must produce the same plan.
  assert.deepEqual(planParagraphs('Hello\n\nWorld\n', lookup).slots, plan.slots);
});
