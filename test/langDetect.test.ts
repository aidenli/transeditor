import test from 'node:test';
import assert from 'node:assert/strict';
import { detectLanguage } from '../src/translator/langDetect';
import { LANGUAGES } from '../src/translator/types';

const SAMPLES: ReadonlyArray<readonly [string, string]> = [
  ['zh-Hans', '今天天气很好，我们一起去公园散步。'],
  ['zh-Hant', '今天天氣很好，我們一起去公園散步。'],
  ['en', 'Hello, how are you today?'],
  ['ja', 'こんにちは、今日はいい天気ですね。'],
  ['ko', '안녕하세요, 오늘 날씨가 좋네요.'],
  ['fr', 'Bonjour, comment allez-vous ?'],
  ['de', 'Guten Tag, wie geht es Ihnen?'],
  ['es', 'Hola, ¿cómo estás hoy?'],
  ['ru', 'Привет, как дела?'],
  ['pt', 'Olá, como você está?'],
  ['it', 'Ciao, come stai oggi?'],
  ['ar', 'مرحبا بالعالم، كيف حالك؟'],
  ['vi', 'Xin chào, tôi là người Việt Nam.'],
  ['th', 'สวัสดีครับ วันนี้อากาศดีมาก'],
  ['id', 'Selamat pagi, apa kabar?'],
  ['nl', 'Goedemorgen, hoe gaat het met je?'],
];

test('detects a typical sample for every supported language', () => {
  for (const [expected, sample] of SAMPLES) {
    assert.equal(detectLanguage(sample), expected, sample);
    assert.ok(LANGUAGES.some((language) => language.code === expected));
  }
  assert.equal(new Set(SAMPLES.map(([code]) => code)).size, LANGUAGES.length);
});

test('distinguishes Japanese from Chinese even when kanji dominate', () => {
  assert.equal(detectLanguage('日本語の文章です。'), 'ja');
  assert.equal(detectLanguage('これはテストです'), 'ja');
  assert.equal(detectLanguage('这是中文文本。'), 'zh-Hans');
});

test('distinguishes simplified and traditional Chinese with a simplified tie-break', () => {
  assert.equal(detectLanguage('今天天气很好，我们一起去公园散步。'), 'zh-Hans');
  assert.equal(detectLanguage('今天天氣很好，我們一起去公園散步。'), 'zh-Hant');
  assert.equal(detectLanguage('這是一個測試'), 'zh-Hant');
  assert.equal(detectLanguage('中文'), 'zh-Hans');
  assert.equal(detectLanguage('這这'), 'zh-Hans');
});

test('uses script dominance for mixed Chinese and English', () => {
  assert.equal(detectLanguage('这是一个中文为主的句子，里面混入了一些 English words。'), 'zh-Hans');
  assert.equal(detectLanguage('Hello world, this is mostly English with 中文.'), 'en');
  assert.equal(detectLanguage('今天天气很好 hello'), 'zh-Hans');
  assert.equal(detectLanguage('Привет world'), 'ru');
});

test('uses distinctive characters for Latin-script languages', () => {
  assert.equal(detectLanguage('Straße'), 'de');
  assert.equal(detectLanguage('schöne'), 'de');
  assert.equal(detectLanguage('mañana'), 'es');
  assert.equal(detectLanguage('informação'), 'pt');
  assert.equal(detectLanguage('français'), 'fr');
  assert.equal(detectLanguage('più'), 'it');
});

test('handles common short Latin sentences without distinctive accents', () => {
  assert.equal(detectLanguage('Hola, soy un estudiante.'), 'es');
  assert.equal(detectLanguage('Bonjour, je suis un étudiant.'), 'fr');
  assert.equal(detectLanguage('Ich bin ein Student.'), 'de');
  assert.equal(detectLanguage('Ciao, come stai?'), 'it');
  assert.equal(detectLanguage('Saya seorang mahasiswa.'), 'id');
  assert.equal(detectLanguage('Hallo, ik ben een student.'), 'nl');
});

test('detects Vietnamese with strong diacritics or Vietnamese stopwords', () => {
  assert.equal(detectLanguage('Xin chào'), 'vi');
  assert.equal(detectLanguage('Tôi là người Việt Nam'), 'vi');
  assert.equal(detectLanguage('Tiếng Việt'), 'vi');
  // NFD-decomposed Vietnamese must normalize to the same result.
  assert.equal(detectLanguage('Tiê\u0301ng Viê\u0323t'), 'vi');
});

test('falls back to English for undecidable Latin text', () => {
  assert.equal(detectLanguage('hello'), 'en');
  assert.equal(detectLanguage('OpenAI'), 'en');
  assert.equal(detectLanguage('The café is nice.'), 'en');
});

test('returns null for empty, numeric or symbol-only input', () => {
  assert.equal(detectLanguage(''), null);
  assert.equal(detectLanguage('   \n\t'), null);
  assert.equal(detectLanguage('1234567890'), null);
  assert.equal(detectLanguage('!!!???...'), null);
  assert.equal(detectLanguage('😀🎉🚀'), null);
  assert.equal(detectLanguage('12.34% + 56 = 68'), null);
  assert.equal(detectLanguage('١٢٣٤٥'), null);
});
