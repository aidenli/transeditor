const KANA_PATTERN = /[\u3040-\u309F\u30A0-\u30FF]/g;
const HANGUL_PATTERN = /[\uAC00-\uD7AF\u1100-\u11FF]/g;
const HAN_PATTERN = /[\u4E00-\u9FFF]/g;
const CYRILLIC_PATTERN = /[\u0400-\u04FF]/g;
const ARABIC_PATTERN = /[\u0600-\u06FF]/g;
const THAI_PATTERN = /[\u0E00-\u0E7F]/g;
const LATIN_PATTERN = /\p{Script=Latin}/gu;
const VIETNAMESE_STRONG_PATTERN = /[đĐơƠưƯăĂ]|[\u1EA0-\u1EF9]/;

const TRADITIONAL_ONLY = new Set(
  '這裡個們為說時會對國學來麼樣開關還進過發現問題點電話語讀寫買賣東車見覺聽讓給從無與業員實應該種幾頭長門風飛馬魚鳥龍書畫請謝歡嗎爺媽兒愛錢銀機場網際標準確認證試驗設計處資軟體數據庫連線傳輸統環境產質價選擇購運輸達適島灣華僑鄉親鄰醫藥護養廳飲熱鬧靜燈陽陰雲霧颱閃腦螢鍵盤預檔夾園氣間'.split(
    '',
  ),
);

const SIMPLIFIED_ONLY = new Set(
  '这个们为说时会对国学来么样开关还进过发现问题点电话语读写买卖东车见觉听让给从无与业员实应该种几头长门风飞马鱼鸟龙书画请谢欢吗爷妈儿爱钱银机场网际标准确认证试验设计处资体数据库连线传输统环产质价选择购运输达适岛湾华侨乡亲邻医药护养厅饮热闹静灯阳阴云雾台闪脑萤键盘预档夹园气间'.split(
    '',
  ),
);

interface LatinLanguage {
  code: string;
  stopwords: ReadonlySet<string>;
  /** Distinctive-letter weights; shared accented vowels are mostly left to stopwords. */
  weights: Readonly<Record<string, number>>;
}

function language(code: string, stopwords: string, weights: Record<string, number> = {}): LatinLanguage {
  return { code, stopwords: new Set(stopwords.split(' ')), weights };
}

// 20-30 high-frequency stopwords per Latin-script language, stored without diacritics.
const LATIN_LANGUAGES: readonly LatinLanguage[] = [
  language(
    'en',
    'the be to of and a in that have it for not on with as you do at this but by from they we is are was were i how',
  ),
  language(
    'es',
    'el la los las de del un una y que en por para con no se su sus al lo como mas pero si ya cuando este esta hola tambien',
    { ñ: 4, '¿': 3, '¡': 3 },
  ),
  language(
    'fr',
    'le la les de des du un une et est en que qui dans pour pas sur au aux ce comment avec vous nous je il elle sont mais tres',
    { œ: 4, ç: 2, è: 1, ê: 1, ë: 1, ï: 1, î: 1 },
  ),
  language(
    'de',
    'der die das den dem des ein eine und ist nicht ich du er sie es wir sind mit von zu auf fur sich auch wird werden hat haben wie',
    { ß: 4, ä: 2, ö: 2, ü: 2 },
  ),
  language(
    'pt',
    'o a os as de do da dos das um uma e que em no na por para com nao se seu sua ao como mais mas voce esta sao',
    { ã: 4, õ: 4 },
  ),
  language(
    'it',
    'il lo la i gli le un uno una di del della dei delle e che in nel nella per con non si suo sua sono come piu ma',
    { ì: 3, ò: 2, ù: 1 },
  ),
  language(
    'id',
    'yang dan di ke dari ini itu dengan untuk pada adalah tidak akan juga dalam saya kami kita kamu anda dia mereka bisa sudah ada apa siapa bagaimana mengapa mana',
  ),
  language(
    'nl',
    'de het een en van in is dat op te zijn met voor niet aan er om ook als bij nog maar door over tot je ik hij zij wij',
  ),
  language(
    'vi',
    'va la cua co khong duoc nguoi nay nhung cac mot cho voi trong da se dang toi ban xin chao cam on nhu khi',
  ),
];

function countMatches(text: string, pattern: RegExp): number {
  const matches = text.match(pattern);
  return matches === null ? 0 : matches.length;
}

function normalizeWord(word: string): string {
  return word
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase();
}

function detectChinese(text: string): 'zh-Hant' | 'zh-Hans' {
  let traditional = 0;
  let simplified = 0;
  for (const char of text) {
    if (TRADITIONAL_ONLY.has(char)) traditional += 1;
    else if (SIMPLIFIED_ONLY.has(char)) simplified += 1;
  }
  // Ties and "no exclusive characters" both default to Simplified Chinese.
  return traditional > simplified ? 'zh-Hant' : 'zh-Hans';
}

function detectLatin(text: string): string {
  const lower = text.toLowerCase();
  const tokens = (lower.match(/\p{L}+/gu) ?? []).map(normalizeWord);

  let bestCode = 'en';
  let bestScore = 0;
  for (const languageOption of LATIN_LANGUAGES) {
    let score = 0;
    for (const token of tokens) {
      if (languageOption.stopwords.has(token)) score += 1;
    }
    for (const [char, weight] of Object.entries(languageOption.weights)) {
      score += (lower.split(char).length - 1) * weight;
    }
    if (score > bestScore) {
      bestScore = score;
      bestCode = languageOption.code;
    }
  }
  return bestCode;
}

/**
 * Local, dependency-free language detection. Returns a LANGUAGES code or null
 * when the text has no letters or cannot be judged reliably.
 */
export function detectLanguage(text: string): string | null {
  if (text === '') return null;

  const normalized = text.normalize('NFC');
  // Drop numbers, punctuation, symbols, separators and control chars.
  const effective = normalized.replace(/[\p{N}\p{P}\p{S}\p{Z}\p{C}]/gu, '');
  if (effective === '') return null;

  const counts = {
    kana: countMatches(effective, KANA_PATTERN),
    hangul: countMatches(effective, HANGUL_PATTERN),
    han: countMatches(effective, HAN_PATTERN),
    cyrillic: countMatches(effective, CYRILLIC_PATTERN),
    arabic: countMatches(effective, ARABIC_PATTERN),
    thai: countMatches(effective, THAI_PATTERN),
    latin: countMatches(effective, LATIN_PATTERN),
  };
  if (counts.kana + counts.hangul + counts.han + counts.cyrillic + counts.arabic + counts.thai + counts.latin === 0) {
    return null;
  }

  // Kana beats Han so Japanese with many kanji still resolves to ja.
  if (counts.kana > 0) return 'ja';
  if (counts.hangul > 0) return 'ko';

  if (
    counts.han > 0 &&
    counts.han >= Math.max(counts.latin, counts.cyrillic, counts.arabic, counts.thai)
  ) {
    return detectChinese(normalized);
  }
  if (
    counts.cyrillic > 0 &&
    counts.cyrillic >= Math.max(counts.latin, counts.han, counts.arabic, counts.thai)
  ) {
    return 'ru';
  }
  if (
    counts.arabic > 0 &&
    counts.arabic >= Math.max(counts.latin, counts.han, counts.cyrillic, counts.thai)
  ) {
    return 'ar';
  }
  if (
    counts.thai > 0 &&
    counts.thai >= Math.max(counts.latin, counts.han, counts.cyrillic, counts.arabic)
  ) {
    return 'th';
  }

  if (counts.latin > 0) {
    if (VIETNAMESE_STRONG_PATTERN.test(normalized)) return 'vi';
    return detectLatin(normalized);
  }
  return null;
}
