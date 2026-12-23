import test from 'node:test';
import assert from 'node:assert/strict';
import { findAlignedSentences, splitParagraphSentences } from '../src/translator/sentenceAlign';

function slices(paragraph: string): string[] {
  return splitParagraphSentences(paragraph).map((range) => paragraph.slice(range.start, range.end));
}

test('splitParagraphSentences handles Chinese, English and Japanese sentences', () => {
  assert.deepEqual(slices('今天天气很好。我们一起去公园散步！好吗？'), [
    '今天天气很好。',
    '我们一起去公园散步！',
    '好吗？',
  ]);
  assert.deepEqual(slices('Hello world. How are you? Fine!'), [
    'Hello world.',
    'How are you?',
    'Fine!',
  ]);
  assert.deepEqual(slices('こんにちは。元気ですか？はい！'), [
    'こんにちは。',
    '元気ですか？',
    'はい！',
  ]);
  assert.deepEqual(slices('第一句；第二句;第三句'), ['第一句；', '第二句;', '第三句']);
});

test('splitParagraphSentences protects decimals and common abbreviations', () => {
  assert.deepEqual(slices('The value is 1.5 and pi is 3.14.'), ['The value is 1.5 and pi is 3.14.']);
  assert.deepEqual(slices('Mr. Smith went home. He slept.'), ['Mr. Smith went home.', 'He slept.']);
  assert.deepEqual(
    slices('We use e.g. apples and i.e. oranges in etc. lists. Next sentence.'),
    ['We use e.g. apples and i.e. oranges in etc. lists.', 'Next sentence.'],
  );
  assert.deepEqual(
    slices('Dr. A met Prof. B in room v1.2. Mrs. C, Jr., and Sr. D left.'),
    ['Dr. A met Prof. B in room v1.2.', 'Mrs. C, Jr., and Sr. D left.'],
  );
});

test('splitParagraphSentences absorbs closers and trims surrounding whitespace', () => {
  assert.deepEqual(slices('他说：“你好。”然后走了。  '), ['他说：“你好。”', '然后走了。']);
  assert.deepEqual(slices('He said, "Hello." Then left.  '), ['He said, "Hello."', 'Then left.']);
  assert.deepEqual(slices('  Hello world  '), ['Hello world']);
  const ranges = splitParagraphSentences('  第一句。 第二句。 ');
  assert.deepEqual(ranges, [
    { start: 2, end: 6 },
    { start: 7, end: 11 },
  ]);
});

test('splitParagraphSentences returns a single sentence when there is no terminator, and [] for blanks', () => {
  assert.deepEqual(splitParagraphSentences('hello world'), [{ start: 0, end: 11 }]);
  assert.deepEqual(splitParagraphSentences(''), []);
  assert.deepEqual(splitParagraphSentences('   \n\t '), []);
});

test('findAlignedSentences maps 1:1 sentences across paragraphs', () => {
  const source = 'First sentence. Second sentence.\nThird paragraph.';
  const target = '第一句。第二句。\n第三段。';

  const secondOffset = source.indexOf('Second') + 3;
  assert.deepEqual(findAlignedSentences(source, secondOffset, target), {
    sourceRange: {
      start: source.indexOf('Second'),
      end: source.indexOf('Second') + 'Second sentence.'.length,
    },
    targetRange: {
      start: target.indexOf('第二句'),
      end: target.indexOf('第二句') + '第二句。'.length,
    },
  });

  const thirdOffset = source.indexOf('Third') + 2;
  assert.deepEqual(findAlignedSentences(source, thirdOffset, target), {
    sourceRange: {
      start: source.indexOf('Third'),
      end: source.length,
    },
    targetRange: {
      start: target.indexOf('第三段'),
      end: target.length,
    },
  });
});

test('findAlignedSentences maps merged and split sentences proportionally', () => {
  const source = 'One. Two.';
  const target = '一。二。三。';
  const first = findAlignedSentences(source, 1, target);
  assert.ok(first);
  assert.equal(source.slice(first.sourceRange.start, first.sourceRange.end), 'One.');
  assert.equal(target.slice(first.targetRange!.start, first.targetRange!.end), '一。');

  const second = findAlignedSentences(source, source.indexOf('Two') + 1, target);
  assert.ok(second);
  assert.equal(source.slice(second.sourceRange.start, second.sourceRange.end), 'Two.');
  assert.equal(target.slice(second.targetRange!.start, second.targetRange!.end), '二。三。');

  const threeToOne = findAlignedSentences('A. B. C.', 1, '全部。');
  assert.ok(threeToOne);
  assert.equal('全部。'.slice(threeToOne.targetRange!.start, threeToOne.targetRange!.end), '全部。');
});

test('findAlignedSentences snaps cursors in whitespace and handles edge cases', () => {
  const source = 'Hello.   World.';
  // Offset 7 is in the gap: 1 char after "Hello." and 2 chars before "World.".
  const before = findAlignedSentences(source, 7, '你好。  世界。');
  assert.ok(before);
  assert.equal(source.slice(before.sourceRange.start, before.sourceRange.end), 'Hello.');
  // Offset 8 is closer to "World.".
  const after = findAlignedSentences(source, 8, '你好。  世界。');
  assert.ok(after);
  assert.equal(source.slice(after.sourceRange.start, after.sourceRange.end), 'World.');

  // Leading and trailing whitespace snap to the only sentence.
  assert.equal(slices('  Hello.  ')[0], 'Hello.');
  const leading = findAlignedSentences('  Hello.', 0, '你好。');
  assert.ok(leading);
  assert.equal('  Hello.'.slice(leading.sourceRange.start, leading.sourceRange.end), 'Hello.');
  const trailing = findAlignedSentences('Hello.  ', 8, '你好。  ');
  assert.ok(trailing);
  assert.equal('Hello.  '.slice(trailing.sourceRange.start, trailing.sourceRange.end), 'Hello.');

  // Empty target paragraph: source range still resolves, target range is null.
  assert.deepEqual(findAlignedSentences('Hello. World.', 1, ''), {
    sourceRange: { start: 0, end: 6 },
    targetRange: null,
  });

  // Blank source paragraph returns null.
  assert.equal(findAlignedSentences('Hello.\n\nWorld.', 'Hello.\n'.length, '你好。\n\n世界。'), null);
  assert.equal(findAlignedSentences('', 0, '你好。'), null);
  assert.equal(findAlignedSentences('   ', 1, '你好。'), null);
});
