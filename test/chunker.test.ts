import test from 'node:test';
import assert from 'node:assert/strict';
import { joinTranslatedUnits, packIntoBatches, splitTextIntoUnits } from '../src/translator/chunker';

test('short text is returned as a single unit', () => {
  assert.deepEqual(splitTextIntoUnits('hello', 10), ['hello']);
  assert.deepEqual(splitTextIntoUnits('你好', 2), ['你好']);
});

test('long text is split at sentence boundaries and fits maxChars', () => {
  const text = '第一句。第二句！Third sentence? Fourth one!';
  const units = splitTextIntoUnits(text, 8);
  assert.ok(units.length > 1);
  for (const unit of units) assert.ok(unit.length <= 8, `unit too long: ${JSON.stringify(unit)}`);
  assert.equal(units.join(''), text);
  assert.equal(units[0], '第一句。第二句！');
});

test('long sentences without punctuation are safely hard-cut', () => {
  const text = 'abcdefghijklmnopqrstuvwxyz';
  const units = splitTextIntoUnits(text, 5);
  assert.deepEqual(units, ['abcde', 'fghij', 'klmno', 'pqrst', 'uvwxy', 'z']);
  assert.equal(units.join(''), text);
});

test('long sentences split on whitespace without losing characters', () => {
  const text = 'alpha beta gamma delta epsilon';
  const units = splitTextIntoUnits(text, 12);
  for (const unit of units) assert.ok(unit.length <= 12);
  assert.equal(units.join(''), text);
  assert.ok(units.every((unit) => unit.trim().length > 0));
});

test('emoji surrogate pairs never break across units', () => {
  const text = '😀'.repeat(10); // 20 UTF-16 code units
  const units = splitTextIntoUnits(text, 3);
  assert.ok(units.length > 1);
  assert.equal(units.join(''), text);
  for (const unit of units) {
    assert.ok(unit.length <= 3);
    assert.equal(unit, '😀');
    const first = unit.charCodeAt(0);
    const last = unit.charCodeAt(unit.length - 1);
    assert.ok(!(last >= 0xd800 && last <= 0xdbff), 'unit ends with a high surrogate');
    assert.ok(!(first >= 0xdc00 && first <= 0xdfff), 'unit starts with a low surrogate');
  }
});

test('mixed text keeps surrogate pairs intact even with maxChars 1', () => {
  const text = 'a😀b';
  const units = splitTextIntoUnits(text, 1);
  assert.deepEqual(units, ['a', '😀', 'b']);
  assert.equal(units.join(''), text);
});

test('packIntoBatches respects character and item limits', () => {
  const items = ['aa', 'bb', 'cc', 'dd'];
  assert.deepEqual(packIntoBatches(items, (item) => item, 4), [
    ['aa', 'bb'],
    ['cc', 'dd'],
  ]);
  assert.deepEqual(packIntoBatches(items, (item) => item, 100, 3), [['aa', 'bb', 'cc'], ['dd']]);
});

test('packIntoBatches puts an oversized item into its own batch', () => {
  const items = ['a', 'very-long-item', 'b'];
  assert.deepEqual(packIntoBatches(items, (item) => item, 4), [['a'], ['very-long-item'], ['b']]);
});

test('joinTranslatedUnits inserts a space between adjacent English chunks', () => {
  assert.equal(
    joinTranslatedUnits([
      'The system processes all batches.',
      'The system then verifies completeness.',
      'Then send the result.',
    ]),
    'The system processes all batches. The system then verifies completeness. Then send the result.',
  );
  assert.equal(joinTranslatedUnits(['completeness.', 'Then']), 'completeness. Then');
  assert.equal(joinTranslatedUnits(['Note,', 'next']), 'Note, next');
  assert.equal(joinTranslatedUnits(['end:', '"quoted"']), 'end: "quoted"');
  assert.equal(joinTranslatedUnits(['(see above)', '[1]']), '(see above) [1]');
  assert.equal(joinTranslatedUnits(['Hello', 'World']), 'Hello World');
});

test('joinTranslatedUnits never adds spaces for CJK output', () => {
  assert.equal(
    joinTranslatedUnits(['第一句。', '第二句。', '第三句！']),
    '第一句。第二句。第三句！',
  );
  assert.equal(joinTranslatedUnits(['最初の文。', '次の文です。']), '最初の文。次の文です。');
  assert.equal(joinTranslatedUnits(['中文，', '继续']), '中文，继续');
  assert.equal(joinTranslatedUnits(['中文。', 'Next sentence.']), '中文。Next sentence.');
});

test('joinTranslatedUnits keeps existing whitespace and skips empty chunks', () => {
  assert.equal(joinTranslatedUnits(['Hello. ', 'World.']), 'Hello. World.');
  assert.equal(joinTranslatedUnits(['Hello.', ' World.']), 'Hello. World.');
  assert.equal(joinTranslatedUnits(['Hello.\n', 'World.']), 'Hello.\nWorld.');
  assert.equal(joinTranslatedUnits(['Hello. ', ' World.']), 'Hello.  World.');
  assert.equal(joinTranslatedUnits(['First.', '', 'Second.']), 'First. Second.');
  assert.equal(joinTranslatedUnits([]), '');
});
