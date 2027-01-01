import { describe, expect, test } from 'vitest';
import {
  AMOUNT_TOKEN_RE,
  endsWithAmount,
  extractFromOcrLayout,
  extractFromOcrText,
  ITEM_NAME_TAIL,
  REIWA_DATE_RE,
  splitTrailingAmount,
  TAX_RATE_MARK_TAIL,
  type OcrLayout,
} from './receipt-text-extract';
import { closedTotal } from './receipt-total-check';
import { elapsedMs, fresh, randomStrings, TIME_LIMIT_MS } from './regex-differential.test-helper';

describe('extractFromOcrText', () => {
  test('適格請求書登録番号（T+13）を抽出', () => {
    const r = extractFromOcrText('株式会社サンプル\nT1234567890123\n合計 ¥1,500');
    expect(r.invoiceNumber).toBe('T1234567890123');
  });

  test('登録番号が無ければ invoiceNumber は undefined', () => {
    const r = extractFromOcrText('店名\n合計 1500');
    expect(r.invoiceNumber).toBeUndefined();
  });
  // OS 内蔵の文字認識が先頭の T を落として返す（実測）。空のままだと帳簿では
  // 適格請求書でない扱いになり、仕入税額控除に効く。
  test('T が落ちた登録番号を、同じ行に手掛かりがあれば補う', () => {
    const r = extractFromOcrText('株式会社サンプル\n登録番号 1234567890123\n合計 ¥1,500');
    expect(r.invoiceNumber).toBe('T1234567890123');
  });

  test('インボイスの語でも補う', () => {
    const r = extractFromOcrText('インボイス番号 9876543210987\n合計 1000');
    expect(r.invoiceNumber).toBe('T9876543210987');
  });

  test('手掛かりの無い 13 桁は登録番号にしない', () => {
    const r = extractFromOcrText('レシート番号 1234567890123\n合計 1000');
    expect(r.invoiceNumber).toBeUndefined();
  });

  test('13 桁ちょうどでなければ補わない', () => {
    const r = extractFromOcrText('登録番号 123456789012345\n合計 1000');
    expect(r.invoiceNumber).toBeUndefined();
  });
  // 実測で踏んだ形。同じ領収書を離れて撮ると 1 桁多く返ってきた。先頭 13 桁を
  // 切り出すと形式は合ってしまい、別の番号でも利用者は誤りに気付けない。
  test('T の後ろが 13 桁より長ければ採用しない', () => {
    const r = extractFromOcrText('登録番号 T12345678901234\n合計 159');
    expect(r.invoiceNumber).toBeUndefined();
  });

  test('T の後ろが 13 桁より短ければ採用しない', () => {
    const r = extractFromOcrText('登録番号 T718030101695\n合計 159');
    expect(r.invoiceNumber).toBeUndefined();
  });

  test('T の前に数字が続いていても採用しない', () => {
    const r = extractFromOcrText('伝票 9T1234567890123\n合計 1000');
    expect(r.invoiceNumber).toBeUndefined();
  });

  test('T 付きが読めていれば補正は働かない', () => {
    const r = extractFromOcrText('登録番号 T1234567890123\n別番号 9999999999999\n合計 1000');
    expect(r.invoiceNumber).toBe('T1234567890123');
  });
  // 実際のレシートで踏んだ形：店の電話が「0499 年 99 月 99 日」として先に一致し、
  // 後ろにある本物の日付まで届かなかった。番号は作り物に置き換えてある。
  test('電話番号を日付と取り違えて諦めない', () => {
    const r = extractFromOcrText('みどり町店 0499-99-9999\n2026年05月14日（水）09:32\n合計 ¥248');
    expect(r.date).toBe('2026-05-14');
  });

  test('19xx/20xx 以外の 4 桁は年として採らない', () => {
    const r = extractFromOcrText('注文 0499-99-9999\n合計 1000');
    expect(r.date).toBe('');
  });

  test('西暦日付（YYYY/MM/DD）を抽出', () => {
    const r = extractFromOcrText('2026/05/20\n合計 1000');
    expect(r.date).toBe('2026-05-20');
  });

  test('和暦（令和N年M月D日）を西暦に変換', () => {
    const r = extractFromOcrText('令和8年5月20日\n合計 1000');
    expect(r.date).toBe('2026-05-20');
  });

  test('和暦「令和元年」を 2019 に変換', () => {
    const r = extractFromOcrText('令和元年12月3日\n合計 500');
    expect(r.date).toBe('2019-12-03');
  });

  test('YYYY年M月D日形式（区切り混在）', () => {
    const r = extractFromOcrText('2026年5月1日 14:23\n合計 800');
    expect(r.date).toBe('2026-05-01');
  });

  test('日付が無ければ date は空文字（today に推定しない）', () => {
    const r = extractFromOcrText('合計 1000');
    expect(r.date).toBe('');
  });

  test('合計行から金額を抽出（カンマ・¥ 対応）', () => {
    const r = extractFromOcrText('店名\n小計 ￥1,200\n合計 ￥1,320');
    expect(r.totalAmount).toBe('1320');
  });

  test('小計のみで合計が無い場合は totalAmount 空（推測しない）', () => {
    const r = extractFromOcrText('小計 1,200\nお預り 2,000\nお釣り 800');
    expect(r.totalAmount).toBe('');
  });

  test('お預り/お釣り/釣銭/現金/ポイント/還元は合計と誤認しない', () => {
    const text =
      '小計 1,200\n' +
      'お預り 2,000\n' +
      'お釣り 800\n' +
      '釣銭 100\n' +
      '現金 2,000\n' +
      'ポイント還元 50';
    const r = extractFromOcrText(text);
    expect(r.totalAmount).toBe('');
  });

  test('「合計」キーワード行に複数金額があれば最後を採用', () => {
    const r = extractFromOcrText('合計 (税込) 1,200 円');
    expect(r.totalAmount).toBe('1200');
  });

  test('「お買上げ」「総額」「ご請求」もキーワードとして認識', () => {
    expect(extractFromOcrText('お買上げ 980 円').totalAmount).toBe('980');
    expect(extractFromOcrText('総額 ¥3,300').totalAmount).toBe('3300');
    expect(extractFromOcrText('ご請求金額 5500円').totalAmount).toBe('5500');
  });

  test('vendorName と items は弱推定しない（必ず空）', () => {
    const r = extractFromOcrText('カフェサンプル\n2026/05/20\n合計 500');
    expect(r.vendorName).toBe('');
    expect(r.items).toEqual([]);
  });

  test('OCR 全文を notes にプレフィル', () => {
    const text = '店名\n2026/05/20\n合計 500';
    const r = extractFromOcrText(text);
    expect(r.notes).toBe(text);
  });

  test('空入力でも例外を投げない（全欄空）', () => {
    const r = extractFromOcrText('');
    expect(r.date).toBe('');
    expect(r.totalAmount).toBe('');
    expect(r.vendorName).toBe('');
    expect(r.items).toEqual([]);
    expect(r.invoiceNumber).toBeUndefined();
  });

  test('解読不能なノイズでも例外を投げない', () => {
    const r = extractFromOcrText('@#$%^&*()_\nXXX YYY ZZZ');
    expect(r.totalAmount).toBe('');
    expect(r.date).toBe('');
  });

  test('合計が複数行存在する場合は最大値（税込 > 税抜想定）', () => {
    const r = extractFromOcrText('合計（税抜）1,000\n合計（税込）1,100');
    expect(r.totalAmount).toBe('1100');
  });

  test('無効日付（13月など）は採用しない', () => {
    const r = extractFromOcrText('2026/13/45\n合計 500');
    expect(r.date).toBe('');
  });
  // 実測の OCR 出力そのまま（tesseract-wasm + jpn）。`,` が `.` に化け、
  // 文字間に空白が入る。以前はこれで `2` と `200` に割れ、合計が 200 になっていた。
  test('桁区切りが . に化けても合計を取り違えない', () => {
    const r = extractFromOcrText(
      'あお いこ 商店\nT1234567890123\n2026 年 08 月 13 日\n小計 2.000 円\n消費 税 200 円\n合計 2.200 円\nお 釣り 800 円',
    );
    expect(r.totalAmount).toBe('2200');
    expect(r.date).toBe('2026-08-13');
    expect(r.invoiceNumber).toBe('T1234567890123');
  });
  // 同じ画像でも出方が揺れる。これも実測の OCR 出力そのまま（区切りが `.,` の 2 文字）。
  test('桁区切りが複数文字に化けても合計を取り違えない', () => {
    const r = extractFromOcrText('小計 2.000 円\n消費 税 200 円\n\n合計 2.,200 円');
    expect(r.totalAmount).toBe('2200');
  });

  test('3 桁ちょうどでない . は桁区切りとみなさない', () => {
    expect(extractFromOcrText('合計 2.20 円').totalAmount).toBe('20');
  });

  test('除外語の 1 文字誤読（税→柷）でも除外され、誤った値を合計にしない', () => {
    const r = extractFromOcrText('柷合計 ¥9999\n合計 ¥500');
    expect(r.totalAmount).toBe('500');
  });

  test('濁点が分離した誤読（ポ→ホ。）でも除外語として効く', () => {
    const r = extractFromOcrText('ホ。イント還元 200円\n合計 700円');
    expect(r.totalAmount).toBe('700');
  });

  test('2 文字の除外語は誤読を許さない（小計とは別語として扱う）', () => {
    expect(extractFromOcrText('小計 ¥100').totalAmount).toBe('');
    expect(extractFromOcrText('合計 ¥500').totalAmount).toBe('500');
  });

  test('通常の品名は誤って除外されない', () => {
    const r = extractFromOcrText('からあげ弁当 480円\n合計 480円');
    expect(r.totalAmount).toBe('480');
  });
});
// ある環境の文字認識に通したあと、行まとめを経た形の雛形。中身は作り物だが、
// 単語ごとに矩形が返るため空白を挟むと一文字ずつばらける点と、通貨記号が半角の
// `\\` で返り `円` が一度も出ない点は実測どおりに写してある。
describe('OS 内蔵の文字認識で一文字ずつ返る環境の形', () => {
  const sample = [
    'テスト薬局',
    '【領収証】',
    '登録番号T1234567890123',
    'ご利用ありがとうございます',
    'みどり町店0499ー99ー9999',
    '2026年05月14日(水)0932い。0001',
    '責N。00000000',
    '*#!ミネラルウォーター\\248',
    '合計/1点\\248',
    '(8%税対象\\248)',
    '(8%税*18)',
    '(税合計*18)',
    'クレジット\\248',
  ].join('\n');

  test('登録番号・日付・合計をそのまま取り出せる', () => {
    const r = extractFromOcrText(sample);
    expect(r.invoiceNumber).toBe('T1234567890123');
    expect(r.date).toBe('2026-05-14');
    expect(r.totalAmount).toBe('248');
  });
  // 店の電話が日付より前に出る。年を 19xx / 20xx に限っていないと
  // `0499ー99ー9999` が日付として先に当たる。
  test('店の電話番号を日付と取り違えない', () => {
    expect(extractFromOcrText(sample).date).toBe('2026-05-14');
  });
  // 金額の末尾の 0 が大文字の O として返る（実測の `¥460` → `f46O`）。数字が途中で
  // 切れて一桁少なくなる。
  test('金額末尾の O を 0 として読む', () => {
    expect(extractFromOcrText('あおい商店\n合計 f46O').totalAmount).toBe('460');
  });
  // 数字に挟まれた位置も直す。
  test('数字に挟まれた O も 0 として読む', () => {
    expect(extractFromOcrText('あおい商店\n合計 ¥1O0').totalAmount).toBe('100');
  });
  // O の前が数字でなければ触らない。伝票番号やレジ番号を金額に化けさせない。
  test('見出しの O は直さない', () => {
    expect(extractFromOcrText('あおい商店\n責No.999\n合計 ¥386').totalAmount).toBe('386');
  });
  // 劣化した画像では字間に空白が入る（実測の `合 計 ¥460`）。潰さずに語で見ると
  // 一致が外れる。
  test('合計の字間に空白が入っても取れる', () => {
    expect(extractFromOcrText('あおい商店\n合 計 ¥386').totalAmount).toBe('386');
  });
  // 除外語も同じ扱いにしないと、字間に空白が入った集計行が合計をすり抜ける。
  test('字間に空白が入った税合計を合計にしない', () => {
    expect(extractFromOcrText('あおい商店\n（税 合 計 ¥35）').totalAmount).toBe('');
  });
});
// 全行を読んで確かめた合計で置き換える層（receipt-total-check.ts）を通した結果。
// 入力は雛形で、中身はすべて作り物。
type ReceiptCase = [id: string, rows: string[], text: string, layout: string];
type NoSpaceCase = [id: string, rows: string[], text: string, layout: string, noSpace: string];
const store = 'テスト商店';
const items = ['ランチ ¥1,000', 'ドリンク ¥500'];
// 行ごとに空白で区切った語を、同じ高さに並べた座標付きの入力にする。
function layoutOf(rows: string[]): OcrLayout {
  return {
    text: rows.join('\n'),
    lines: rows.map((text, i) => {
      const y = 0.05 + i * 0.04;
      return {
        text,
        x: 0.05,
        y,
        width: 0.6,
        height: 0.03,
        words: text.split(' ').map((word, k) => ({
          text: word,
          x: 0.05 + k * 0.15,
          y,
          width: 0.025 * [...word].length,
          height: 0.03,
        })),
      };
    }),
  };
}
const OCR_CASES: [id: string, text: string, total: string][] = [
  [
    'tesseract:r1',
    'あお い 商 店\n2026 年 5 月 1 日\n\nお 茶 1, 100 円\nパン 540 円\n\nご 請求 額 1, 640 円\n現金 \\3.000\n\nお 釣り \\1.360\n\nお 買上 げ \\3, 000\n\n',
    '1640',
  ],
  [
    'tesseract:r2',
    'あお い 商 店\n\n2026 年 5 月 1 日\n\nパン 945\n\nヨー グル ト 310\n\n小計 1.,255 円\n\n総合 計 1.255 円\n\nお 買上 げ 1, 000 円 ご と に 抽選 券 1 枚\n\n',
    '1255',
  ],
  [
    'tesseract:r5',
    'あお い 商 店\n2026 年 5 月 1 日\n\nカッ プ 麺 150 円\n\nパン 210 円\n\n牛乳 2 コ X 単 190 380 円\nお に ぎり 230 円\n\nお 買上 げ 点 数 4 点\n総合 計 \\970\n\n現金 \\2.000\n\nお 釣り \\1.030\n\n次 回 お 買上 げ 時 \\500\n\n',
    '970',
  ],
  [
    'tesseract:r6',
    'あお い 商 店\n\n2026 年 5 月 1 日\n\nお 茶 140 円\n\nコー ヒー 2 コ X 単 170 340 円\n\n小計 \\480\n\nお 支払 合計 4 8 0 円\n\nお 買上 げ 金 額 3.000 円 以上 で 駐車 券\n\n',
    '480',
  ],
  [
    'tesseract:r8',
    'あお い 商 店\n\n2026 年 5 月 1 日\n\nコー ヒー 3 コ X 単 170 510\nお に ぎり 100\n\n合計 610 円\n\n次 回 お 買上 げ 時 \\100\n\n',
    '610',
  ],
  [
    'vision:r1',
    'あおい商店\n2026年5月1日\nお茶1，100円\nパン 540円\nご請求額1,640円\n現金￥3,000\nお釣り¥1,360\nお買上げ¥3,000',
    '1640',
  ],
  [
    'vision:r1m',
    '2026年5月1日\nお茶1、100円\nパン540円\nご請求額1,640円\n現金￥3,000\nお釣り¥1,360\nお買上げ¥3,000',
    '1640',
  ],
  [
    'vision:r2',
    'あおい商店\n2026年5月1日\nパン 945\nヨーグルト 310\n小計 1,255円\n総合計 1,255円\nお買上げ1，000円ごとに抽選券1枚',
    '1255',
  ],
  [
    'vision:r5',
    'あおい商店\n2026年5月1日\nカップ麺 150円\nパン 210円\n牛乳 2コ✕単190 380円\nおにぎり 230円\nお買上げ点数 4点\n総合計 ￥970\n現金￥2,000\nお釣り￥1,030\n次回お買上げ時¥500',
    '970',
  ],
  [
    'vision:r6',
    'あおい商店\n2026年5月1日\nお茶 140円\nコーヒー2コX単170 340円\n小計￥480\nお支払合計 480円\nお買上げ金額 3,000円以上で駐車券',
    '480',
  ],
  [
    'vision:r6m',
    '2026年5月1日\nお茶 140円\nコーヒー2コX単170340円\n小計 ¥480\nお支払合計 480円\nお買上げ金額 3,000円以上で駐車券',
    '480',
  ],
  [
    'vision:r8',
    'あおい商店\n2026年5月1日\nコーヒー 3コX単170 510\nおにぎり 100\n合計 610円\n次回お買上げ時¥100',
    '610',
  ],
];

const SUM_LABEL_CASES: ReceiptCase[] = [
  [
    'sum:合計',
    ['ランチ 1,000', 'ドリンク 500', '合計 ¥1,500', '消費税 ¥150', '総合計 ¥1,650'],
    '1500',
    '1500',
  ],
  [
    'sum:商品合計',
    ['ランチ 1,000', 'ドリンク 500', '商品合計 ¥1,500', '消費税 ¥150', '総合計 ¥1,650'],
    '',
    '',
  ],
  [
    'sum:本体合計',
    ['ランチ 1,000', 'ドリンク 500', '本体合計 ¥1,500', '消費税 ¥150', '総合計 ¥1,650'],
    '',
    '',
  ],
  [
    'sum:10%対象合計',
    ['ランチ 1,000', 'ドリンク 500', '10%対象合計 ¥1,500', '消費税 ¥150', '総合計 ¥1,650'],
    '',
    '',
  ],
  [
    'okaikei',
    ['ランチ 1,000', 'ドリンク 500', '合計 ¥1,500', '消費税 ¥150', 'お会計 ¥1,650'],
    '1500',
    '1500',
  ],
];

const TAX_ORDER_CASES: ReceiptCase[] = [
  [
    'a',
    [
      'ランチ 1,000',
      'ドリンク 500',
      '本体合計 ¥1,500',
      '10%対象 ¥1,500 消費税 ¥150',
      '合計 ¥1,650',
      '現金 ¥2,000',
    ],
    '1650',
    '1650',
  ],
  [
    'b',
    ['ランチ 1,000', 'ドリンク 500', '合計 ¥1,500', '(外税 ¥150)', 'ご請求額 ¥1,650'],
    '1650',
    '1500',
  ],
  [
    'c',
    ['ランチ 1,000', 'ドリンク 500', '合計 ¥1,500', '送料 ¥500(税込)', 'ご請求額 ¥2,000'],
    '2000',
    '1500',
  ],
];

const RECAP_CASES: ReceiptCase[] = [
  [
    'after:10%対象合計:(外税 ¥150)',
    ['ランチ 1,000', 'ドリンク 500', '合計 ¥1,650', '(外税 ¥150)', '10%対象合計 ¥1,500'],
    '1650',
    '1650',
  ],
  [
    'before:10%対象合計:(外税 ¥150)',
    ['ランチ 1,000', 'ドリンク 500', '(外税 ¥150)', '合計 ¥1,650', '10%対象合計 ¥1,500'],
    '1650',
    '1650',
  ],
  [
    'after:10%対象合計:10%対象 ¥1,500 消費税 ¥150',
    [
      'ランチ 1,000',
      'ドリンク 500',
      '合計 ¥1,650',
      '10%対象 ¥1,500 消費税 ¥150',
      '10%対象合計 ¥1,500',
    ],
    '1650',
    '1650',
  ],
  [
    'before:10%対象合計:10%対象 ¥1,500 消費税 ¥150',
    [
      'ランチ 1,000',
      'ドリンク 500',
      '10%対象 ¥1,500 消費税 ¥150',
      '合計 ¥1,650',
      '10%対象合計 ¥1,500',
    ],
    '1650',
    '1650',
  ],
  [
    'after:10%対象合計:消費税 ¥150(10%)',
    ['ランチ 1,000', 'ドリンク 500', '合計 ¥1,650', '消費税 ¥150(10%)', '10%対象合計 ¥1,500'],
    '1650',
    '1650',
  ],
  [
    'before:10%対象合計:消費税 ¥150(10%)',
    ['ランチ 1,000', 'ドリンク 500', '消費税 ¥150(10%)', '合計 ¥1,650', '10%対象合計 ¥1,500'],
    '1650',
    '1650',
  ],
  [
    'after:商品合計:(外税 ¥150)',
    ['ランチ 1,000', 'ドリンク 500', '合計 ¥1,650', '(外税 ¥150)', '商品合計 ¥1,500'],
    '1650',
    '1650',
  ],
  [
    'before:商品合計:(外税 ¥150)',
    ['ランチ 1,000', 'ドリンク 500', '(外税 ¥150)', '合計 ¥1,650', '商品合計 ¥1,500'],
    '1650',
    '1650',
  ],
  [
    'after:商品合計:10%対象 ¥1,500 消費税 ¥150',
    [
      'ランチ 1,000',
      'ドリンク 500',
      '合計 ¥1,650',
      '10%対象 ¥1,500 消費税 ¥150',
      '商品合計 ¥1,500',
    ],
    '1650',
    '1650',
  ],
  [
    'before:商品合計:10%対象 ¥1,500 消費税 ¥150',
    [
      'ランチ 1,000',
      'ドリンク 500',
      '10%対象 ¥1,500 消費税 ¥150',
      '合計 ¥1,650',
      '商品合計 ¥1,500',
    ],
    '1650',
    '1650',
  ],
  [
    'after:商品合計:消費税 ¥150(10%)',
    ['ランチ 1,000', 'ドリンク 500', '合計 ¥1,650', '消費税 ¥150(10%)', '商品合計 ¥1,500'],
    '1650',
    '1650',
  ],
  [
    'before:商品合計:消費税 ¥150(10%)',
    ['ランチ 1,000', 'ドリンク 500', '消費税 ¥150(10%)', '合計 ¥1,650', '商品合計 ¥1,500'],
    '1650',
    '1650',
  ],
  [
    'after:本体合計:(外税 ¥150)',
    ['ランチ 1,000', 'ドリンク 500', '合計 ¥1,650', '(外税 ¥150)', '本体合計 ¥1,500'],
    '1650',
    '1650',
  ],
  [
    'before:本体合計:(外税 ¥150)',
    ['ランチ 1,000', 'ドリンク 500', '(外税 ¥150)', '合計 ¥1,650', '本体合計 ¥1,500'],
    '1650',
    '1650',
  ],
  [
    'after:本体合計:10%対象 ¥1,500 消費税 ¥150',
    [
      'ランチ 1,000',
      'ドリンク 500',
      '合計 ¥1,650',
      '10%対象 ¥1,500 消費税 ¥150',
      '本体合計 ¥1,500',
    ],
    '1650',
    '1650',
  ],
  [
    'before:本体合計:10%対象 ¥1,500 消費税 ¥150',
    [
      'ランチ 1,000',
      'ドリンク 500',
      '10%対象 ¥1,500 消費税 ¥150',
      '合計 ¥1,650',
      '本体合計 ¥1,500',
    ],
    '1650',
    '1650',
  ],
  [
    'after:本体合計:消費税 ¥150(10%)',
    ['ランチ 1,000', 'ドリンク 500', '合計 ¥1,650', '消費税 ¥150(10%)', '本体合計 ¥1,500'],
    '1650',
    '1650',
  ],
  [
    'before:本体合計:消費税 ¥150(10%)',
    ['ランチ 1,000', 'ドリンク 500', '消費税 ¥150(10%)', '合計 ¥1,650', '本体合計 ¥1,500'],
    '1650',
    '1650',
  ],
  [
    'naizei',
    ['ランチ 1,000', 'ドリンク 500', '本体合計 ¥1,500', '合計(内税) ¥1,650'],
    '1650',
    '1650',
  ],
];

const PAYMENT_RECAP_CASES: ReceiptCase[] = [
  [
    'R1',
    [
      'ランチ ¥1,000',
      'ドリンク ¥500',
      '合計 ¥1,650 (税込)',
      '(外税 ¥150)',
      '10%対象合計 ¥1,500',
      '現金 ¥2,000',
      'お釣り ¥350',
    ],
    '1650',
    '1650',
  ],
  [
    'R2',
    [
      'ランチ ¥1,000',
      'ドリンク ¥500',
      '合計 ¥1,650 (税込)',
      '10%対象 ¥1,500 消費税 ¥150',
      '本体合計 ¥1,500',
      '現金 ¥2,000',
      'お釣り ¥350',
    ],
    '1650',
    '1650',
  ],
  [
    'R3',
    [
      'ランチ ¥1,000',
      'ドリンク ¥500',
      '(外税 ¥150)',
      '合計 ¥1,65O',
      '本体合計 ¥1,500',
      '現金 ¥2,000',
    ],
    '1650',
    '1650',
  ],
  [
    'P1',
    [
      'ランチ ¥1,000',
      'ドリンク ¥500',
      '本体合計 ¥1,500',
      'ポイントカード提示なし',
      '消費税 ¥150',
      '合計 ¥1,650',
    ],
    '1650',
    '1650',
  ],
  [
    'P2',
    ['ランチ ¥1,000', 'ドリンク ¥500', '本体合計 ¥1,500', 'SDカード ¥2,000', '合計 ¥3,650'],
    '3650',
    '3650',
  ],
];

const DATE_AND_SPLIT_CASES: ReceiptCase[] = [
  [
    'colon',
    [
      store,
      '2026年5月1日 12:34',
      'ランチ ¥1,000',
      'ドリンク ¥500',
      '小計 ¥1,500',
      '合計 1:650',
      '現金 ¥2,000',
      'お釣り ¥350',
    ],
    '650',
    '650',
  ],
  ['dateTot', [store, '2026年5月1日', 'ガム ¥1', '合計 ¥1', '現金 ¥1'], '1', '1'],
  ['dateTot2', [store, '5月12日 12:34', 'パン ¥12', '合計 ¥12'], '12', '12'],
  [
    'split1',
    [store, ...items, '合計 ¥1,500', '電子マネー ¥150', '現金 ¥2,000', 'お釣り ¥650'],
    '1500',
    '1500',
  ],
  [
    'split2',
    [
      store,
      ...items,
      '本体合計 ¥1,500',
      '現金 ¥2,000',
      'お釣り ¥500',
      '(外税 ¥150)',
      'ご請求 ¥1,650',
    ],
    '1650',
    '1650',
  ],
  [
    'split3',
    [store, ...items, '合計 ¥1,500', '現金 ¥2,000', 'お釣り ¥500', '消費税 ¥150', '総合計 ¥1,650'],
    '1500',
    '1500',
  ],
  ['tenderTax', [store, ...items, '合計 ¥1,500', 'お預り ¥2,000', 'お釣 ¥350'], '1500', '1500'],
  ['spaced', [store, 'お茶 140 円', 'パン 3 4 0 円', '合計 4 8 0 円'], '480', '480'],
  [
    'spaced2',
    [store, '2026 年 5 月 1 日', 'お茶 1 4 0 円', '合計 \\1 4 0', '現金 \\1.000'],
    '4',
    '4',
  ],
  [
    'dateSlash',
    [store, '2026/05/01 12:34', 'パン ¥1,200', '合計 ¥1,200', '現金 ¥2,000', 'お釣り ¥800'],
    '1200',
    '1200',
  ],
  [
    'idNo',
    [
      store,
      'No.1650',
      'ランチ ¥1,000',
      'ドリンク ¥500',
      '合計 ¥1,500',
      '消費税 ¥150',
      'お会計 1650',
    ],
    '1500',
    '1500',
  ],
];

const COLON_CASES: ReceiptCase[] = [
  [
    'A',
    [
      store,
      ...items,
      '本体合計 ¥1,500',
      '現金 ¥2,000',
      'お釣り ¥350',
      '(外税 ¥150)',
      'ご請求 ¥1:650',
    ],
    '650',
    '650',
  ],
  ['B', [store, ...items, '本体合計 ¥1,500', '合計(内税) ¥1:650'], '650', '650'],
];

const DATE_MISREAD_CASES: ReceiptCase[] = [
  ['dateAmt', [store, ...items, '本体合計 ¥1,500', '5月1日 1:650'], '', '1000'],
  [
    'dateAmt2',
    [store, '2026年5月1日 1,650', 'ランチ ¥1,000', 'ドリンク ¥500', '本体合計 ¥1,500'],
    '',
    '1000',
  ],
  [
    'taxColon',
    [store, ...items, '本体合計 ¥1,500', '(外税 ¥1:50)', 'ご請求 ¥1,650'],
    '1650',
    '1650',
  ],
  ['feeColon', [store, ...items, '合計 ¥1,500', '送料 ¥1:000', 'ご請求 ¥2:500'], '1500', '1500'],
  [
    'timeOnly',
    [store, '12:34', 'ランチ ¥1,000', 'ドリンク ¥500', '本体合計 ¥1,500', 'お会計 12:34'],
    '',
    '1000',
  ],
  ['dateTotal', [store, ...items, '本体合計 ¥1,500', '2026/05/01 合計1650'], '', '1000'],
];

const PAYMENT_ARITHMETIC_CASES: ReceiptCase[] = [
  ['hiddenTax', [store, ...items, '本体合計 ¥1,500', '総合計(内消費税) ¥1,650'], '', '1000'],
  [
    'lateCash',
    [
      store,
      ...items,
      '本体合計 ¥1,500',
      '現金 ¥2,000',
      'お釣り ¥350',
      '消費税 ¥150',
      '合計 ¥1,650',
    ],
    '1650',
    '1650',
  ],
  [
    'lateCard',
    [store, ...items, '本体合計 ¥1,500', 'クレジット ¥1,650', '合計 ¥1,650'],
    '1650',
    '1650',
  ],
  ['cashNoChange', [store, ...items, '合計 ¥1,500', '現金 ¥1,500'], '1500', '1500'],
  ['cashShort', [store, ...items, '本体合計 ¥1,500', '現金 ¥1,000'], '', '1000'],
  [
    'splitOk',
    [store, ...items, '合計 ¥1,500', '電子マネー ¥500', '現金 ¥1,000', 'お釣り ¥0'],
    '1500',
    '1500',
  ],
  [
    'splitBad',
    [store, ...items, '本体合計 ¥1,500', '電子マネー ¥650', '現金 ¥1,000', 'お釣り ¥0'],
    '',
    '1000',
  ],
  [
    'echo',
    [store, ...items, '合計 ¥1,500', '現金 ¥2,000', 'お釣り ¥500', 'お買上げ ¥2,000'],
    '1500',
    '1500',
  ],
  [
    'telAfter',
    [store, ...items, '合計 ¥1,500', '現金 ¥2,000', 'お釣り ¥500', 'TEL 03-1234-5678'],
    '1500',
    '1500',
  ],
  [
    'recap',
    [store, ...items, '本体合計 ¥1,500', '現金 ¥2,000', 'お釣り ¥350', '¥1,650', 'お会計'],
    '',
    '1650',
  ],
];

const TAX_INCLUDED_CASES: ReceiptCase[] = [
  [
    'C1tess',
    [
      store,
      '2026 年 5 月 1 日',
      'ランチ \\1, 000',
      'ドリンク \\500',
      '本体合計 \\1, 500',
      'お買上げ(内税) \\1, 650',
    ],
    '650',
    '650',
  ],
  [
    'C1vis',
    [
      store,
      '2026年5月1日',
      'ランチ ¥1,000',
      'ドリンク ¥500',
      '本体合計 ¥1,500',
      'お買上げ(内税) ¥1、650',
    ],
    '650',
    '650',
  ],
  [
    'C1colon',
    [
      store,
      '2026年5月1日',
      'ランチ ¥1,000',
      'ドリンク ¥500',
      '本体合計 ¥1,500',
      'お買上げ(内税) ¥1:650',
    ],
    '650',
    '650',
  ],
  [
    'C2',
    [
      store,
      '2026年5月1日',
      'ランチ ¥1,000',
      'ドリンク ¥500',
      '本体合計 ¥1,500',
      '言十(内税) ¥1,650',
    ],
    '',
    '1650',
  ],
  [
    'C3',
    [
      store,
      ...items,
      '本体合計 ¥1,500',
      'お預り ¥1,650',
      'お釣り ¥150',
      'ポイント利用 ¥150',
      '消費税 ¥150',
      '合計 ¥1,650',
    ],
    '1650',
    '1650',
  ],
];

const PROMO_AND_SUBTOTAL_CASES: ReceiptCase[] = [
  [
    'promoCoin',
    [
      store,
      'パン ¥1,800',
      'お茶 ¥927',
      '本体合計 ¥2,727',
      '合計 ¥ニ,〇〇〇',
      'お買上げ金額 3,000円以上で駐車券',
    ],
    '3000',
    '3000',
  ],
  [
    'promoCoin2',
    [store, 'パン ¥1,800', 'お茶 ¥927', '本体合計 ¥2,727', '合計', 'お買上げ ¥3,000以上で次回割引'],
    '3000',
    '3000',
  ],
  ['naiRow', [store, ...items, '本体合計 ¥1,500', '税込 ¥1,650'], '', '1650'],
  ['naiRow2', [store, ...items, '本体合計 ¥1,500', '(内 ¥1,650)'], '', '1000'],
  [
    'countEq',
    [store, ...items, '本体合計 ¥1,500', 'お買上げ点数 2点', '合計(内税) ¥1,65O'],
    '1650',
    '2',
  ],
];

const DIGITLESS_TOTAL_CASES: ReceiptCase[] = [
  ['kwThenAmt', [store, ...items, '本体合計 ¥1,500', '合計', '¥1,500'], '', '1500'],
  [
    'kwThenPay',
    [store, ...items, '本体合計 ¥1,500', '合計', '現金 ¥2,000', 'お釣り ¥500'],
    '',
    '1500',
  ],
  ['meisai', [store, ...items, '合計 ¥1,500', 'お買上明細は上記のとおりです'], '1500', '1500'],
  ['naiTax', [store, ...items, '合計 ¥1,500', '(内消費税等 ¥136)'], '1500', '1500'],
  [
    'noTotal',
    [store, ...items, '合計 ¥1,500', '現金 ¥2,000', 'お釣り ¥500', '登録番号 T1234567890123'],
    '1500',
    '1500',
  ],
];

const TENDER_ECHO_CASES: ReceiptCase[] = [
  ['X1', [store, ...items, '本体合計 ¥1,500', '現金 ¥1,650', '総合計 ¥1,650'], '', '1000'],
  ['X2', [store, ...items, '本体合計 ¥1,500', '現金 ¥1,650', '合計 \\1, 650'], '650', '650'],
  [
    'X2azukari',
    [store, ...items, '本体合計 ¥1,500', 'お預り ¥1,650', '合計 \\1, 650'],
    '650',
    '650',
  ],
];

const TAX_AFTER_TOTAL_CASES: ReceiptCase[] = [
  ['Y1', [store, ...items, '総合計 ¥1,650 (税込)', '(外税 ¥150)', '本体合計 ¥1,500'], '', '1000'],
  [
    'Y2',
    [
      store,
      'ランチ \\1, 000',
      'ドリンク \\500',
      '合計 \\1, 650 (税込)',
      '(外税 \\150)',
      '10%対象合計 \\1, 500',
    ],
    '650',
    '650',
  ],
  [
    'Y3',
    [store, ...items, '総合計 ¥1,650 (税込)', '(外税 ¥150)', '本体合計 ¥1,500', '現金 ¥1,650'],
    '',
    '1000',
  ],
  ['Y4', [store, ...items, 'お会計 ¥1,650 |', '(外税 ¥150)', '本体合計 ¥1,500'], '', '1000'],
];

const PROMO_WORDING_CASES: ReceiptCase[] = [
  ['P1', [store, ...items, '本体合計 ¥1,500', '合計 ¥1,650 次回もご利用ください'], '1650', '1650'],
  [
    'P2',
    [store, ...items, '本体合計 ¥1,500', '合計 ¥1,650（5,000円以上で送料無料）'],
    '5000',
    '5000',
  ],
  ['P3', [store, ...items, '本体合計 ¥1,500', 'お会計 ¥1,650 次回もご利用ください'], '', '1000'],
  ['P4', [store, ...items, '合計 ¥1,650 次回もご利用ください', '本体合計 ¥1,500'], '1650', '1650'],
];

const CARD_DISCOUNT_CASES: ReceiptCase[] = [
  ['D1', [store, ...items, '商品合計 ¥1,500', 'カード割引 100', 'クレジット ¥1,400'], '', '1400'],
  [
    'D2',
    [store, ...items, '商品合計 ¥1,500', 'カード割引 100', 'お預り ¥2,000', 'お釣 ¥600'],
    '',
    '1000',
  ],
  ['D3', [store, ...items, 'お会計 ¥1,500', 'カード割引 100', 'クレジット ¥1,400'], '', '1500'],
];

const TRICKY_ROW_CASES: NoSpaceCase[] = [
  [
    'A1_thanks',
    [store, ...items, '本体合計 ¥1,500', '合計 1,650円 毎度ありがとうございます'],
    '1650',
    '1650',
    '1650',
  ],
  [
    'A2_perTotal',
    [store, ...items, '本体合計 ¥1,500', '合計 1,650円につき16ポイント進呈'],
    '',
    '1000',
    '',
  ],
  [
    'A3_nextTotal',
    [store, ...items, '本体合計 ¥1,500', '次回もご利用ください 合計 ¥1,650'],
    '',
    '1000',
    '',
  ],
  [
    'A4_nextKaikei',
    [store, ...items, '本体合計 ¥1,500', '次回ご請求額 ¥1,650'],
    '1650',
    '1650',
    '1650',
  ],
  [
    'A5_thresholdTotal',
    [store, ...items, '本体合計 ¥1,500', 'お支払 ¥1,650 以上で領収いたしました'],
    '',
    '1000',
    '',
  ],
  [
    'A6_promoFirst',
    [store, ...items, 'お会計 1,650円ごとに1ポイント', '本体合計 ¥1,500'],
    '',
    '1000',
    '',
  ],
  ['A7_unit', [store, ...items, '本体合計 ¥1,500', '合計 2点 ¥1,650'], '1650', '1650', '1650'],
  [
    'A8_merged',
    [store, ...items, '本体合計 ¥1,500', 'お買上げ1,000円ごとに抽選券1枚 合計 ¥1,650'],
    '',
    '1000',
    '',
  ],
  [
    'A9_okaiagePer',
    [store, ...items, '本体合計 ¥1,500', 'お買上げ ¥1,650 1,000円ごとに1ポイント'],
    '',
    '1000',
    '',
  ],
  [
    'A10_okaiageNext',
    [store, ...items, '本体合計 ¥1,500', 'お買上げ ¥1,650 次回100円引'],
    '100',
    '100',
    '100',
  ],
  [
    'X1_sentenceOnly',
    [store, ...items, '本体合計 ¥1,500', 'お買上げ 1,650円につき16ポイント'],
    '',
    '1000',
    '',
  ],
  [
    'X2_echoInconsistent',
    [store, ...items, '本体合計 ¥1,500', 'お預り ¥1,650', 'お釣り ¥150', '総合計 ¥1,650'],
    '1500',
    '1000',
    '1500',
  ],
  [
    'X3_nextOnly',
    [store, ...items, '本体合計 ¥1,500', '次回お買上げ時 ¥1,650'],
    '1650',
    '1650',
    '1650',
  ],
  ['B1_total', [store, ...items, '本体合計 ¥1,500', 'TOTAL ¥1,650'], '', '1650', ''],
  ['B2_ryoshu', [store, ...items, '本体合計 ¥1,500', '領収金額 ¥1,650'], '', '1650', ''],
  ['B3_bare', [store, ...items, '本体合計 ¥1,500', '¥1,650'], '', '1650', '1650'],
  ['B4_kei', [store, ...items, '計 ¥1,650', '本体合計 ¥1,500'], '', '1650', ''],
  ['B5_zeikomi', [store, ...items, '本体合計 ¥1,500', '税込 ¥1,650'], '', '1650', ''],
  ['B6_split', [store, ...items, '本体合計 ¥1,500', '合計', '¥1,650'], '', '1500', '1500'],
  ['B7_splitRev', [store, ...items, '本体合計 ¥1,500', '¥1,650', '合計'], '', '1650', '1650'],
  ['B8_paren', [store, ...items, '本体合計 ¥1,500', '(税込合計 ¥1,650)'], '', '1000', ''],
  ['C1_naiBig', [store, ...items, '本体合計 ¥1,500', '(内 ¥1,650)'], '', '1000', ''],
  [
    'C2_taishoBig',
    [store, ...items, '本体合計 ¥1,500', '10%対象 ¥1,500 消費税 ¥150', '税込対象額 ¥1,650'],
    '',
    '1000',
    '',
  ],
  ['C3_offInfo', [store, ...items, '合計 ¥1,500', '10%OFF対象 ¥1,350'], '1500', '1500', '1500'],
  ['C4_hikiInfo', [store, ...items, '合計 ¥1,500', '10%引対象額 ¥1,350'], '1500', '1500', '1500'],
  [
    'C5_minusInfo',
    [store, ...items, '合計 ¥1,500', '割引対象 -100', '現金 ¥1,400'],
    '1500',
    '1500',
    '1500',
  ],
  ['C6_tennai', [store, ...items, '合計 ¥1,500', '店内利用料 ¥500'], '1500', '1500', '1500'],
  [
    'D1_exactLate',
    [store, ...items, '本体合計 ¥1,500', '現金 ¥1,650', '総合計 ¥1,650'],
    '',
    '1000',
    '',
  ],
  [
    'D2_echoPart',
    [
      store,
      ...items,
      '本体合計 ¥1,500',
      'お預り ¥1,650',
      'お釣り ¥150',
      'ポイント利用 ¥150',
      '合計 ¥1,650',
    ],
    '1650',
    '1650',
    '1650',
  ],
  [
    'D3_echoPartDigitlessName',
    [
      store,
      ...items,
      '本体合計 ¥1,500',
      'お預り ¥1,650',
      'お釣り ¥150',
      '商品券 150',
      '総合計 ¥1,650',
    ],
    '',
    '1000',
    '',
  ],
  [
    'D4_elecLate',
    [store, ...items, '本体合計 ¥1,500', 'クレジット ¥1,650', '合計 ¥1,650'],
    '1650',
    '1650',
    '1650',
  ],
  [
    'D5_twoTender',
    [store, ...items, '本体合計 ¥1,500', '現金 ¥1,000', 'お預り ¥650', '合計 ¥1,650'],
    '1650',
    '1650',
    '1650',
  ],
  [
    'D6_changeFirst',
    [store, ...items, '本体合計 ¥1,500', 'お釣り ¥350', '現金 ¥2,000', '合計 ¥1,650'],
    '1650',
    '1650',
    '1650',
  ],
  [
    'D7_echoBeforeChange',
    [store, ...items, '本体合計 ¥1,500', 'お預り ¥1,650', '総合計 ¥1,650', 'お釣り ¥150'],
    '',
    '1000',
    '',
  ],
  [
    'D8_cardNo',
    [store, ...items, '合計 ¥1,500', 'クレジット ¥1,500', 'カード番号 ****1234'],
    '1500',
    '1500',
    '1500',
  ],
  [
    'D9_tenderIsTruth',
    [store, 'ランチ ¥2,000', '合計 ¥2,000', '現金 ¥2,000', 'お釣り ¥0'],
    '2000',
    '2000',
    '2000',
  ],
  [
    'D10_changeIsItem',
    [store, ...items, '合計 ¥1,500', '現金 ¥2,000', 'お釣り ¥500'],
    '1500',
    '1500',
    '1500',
  ],
  ['E1_taxAfter', [store, ...items, '合計 ¥1,500', '消費税 ¥150'], '1500', '1500', '1500'],
  ['E2_feeAfter', [store, ...items, '合計 ¥1,500', '送料 ¥500'], '1500', '1500', '1500'],
  [
    'E3_discAfter',
    [store, ...items, '合計 ¥1,500', '値引 -100', '現金 ¥1,400'],
    '1500',
    '1500',
    '1500',
  ],
  [
    'E4_secondTotal',
    [store, ...items, '合計 ¥1,500', '消費税 ¥150', 'お会計 ¥1,650'],
    '1500',
    '1500',
    '1500',
  ],
  [
    'E5_pointAfter',
    [store, ...items, '合計 ¥1,500', 'ポイント利用 100', '現金 ¥1,400'],
    '1500',
    '1500',
    '1500',
  ],
  ['E6_subAfter', [store, ...items, '合計 ¥1,500', '小計 ¥1,650'], '1500', '1500', '1500'],
  [
    'F1_dateAmt',
    [store, '2026年5月1日 1,650', 'ランチ ¥1,000', 'ドリンク ¥500', '本体合計 ¥1,500'],
    '',
    '1000',
    '',
  ],
  ['F2_dateColon', [store, ...items, '本体合計 ¥1,500', '5月1日 1:650'], '', '1000', ''],
  [
    'F3_timestampLast',
    [store, ...items, '本体合計 ¥1,500', '2026/05/01 16:50'],
    '1500',
    '1000',
    '1500',
  ],
  [
    'F4_telLike',
    [store, 'TEL 03-1234-1650', 'ランチ ¥1,000', 'ドリンク ¥500', '本体合計 ¥1,500', '合計 ¥1,650'],
    '1650',
    '1650',
    '1650',
  ],
  [
    'F5_noHeader',
    [store, 'No.1650', 'ランチ ¥1,000', 'ドリンク ¥500', '本体合計 ¥1,500'],
    '',
    '1000',
    '',
  ],
  [
    'F6_dateReg',
    [store, '2026年5月1日 12:34 レジ01', 'ランチ ¥1,000', 'ドリンク ¥500', '合計 ¥1,500'],
    '1500',
    '1500',
    '1500',
  ],
  ['G1_colonTotal', [store, ...items, '本体合計 ¥1,500', '合計 ¥1:650'], '650', '650', '650'],
  [
    'G2_spaceTotal',
    [store, 'ランチ \\1, 000', 'ドリンク \\500', '本体 合計 \\1, 500', '合計 \\1, 650'],
    '650',
    '650',
    '1650',
  ],
  ['G3_oTotal', [store, ...items, '本体合計 ¥1,500', '合計 ¥1,65O'], '1650', '1650', '1650'],
  ['G4_splitDigits', [store, ...items, '本体合計 ¥1,500', '合計 1 6 5 0 円'], '5', '5', '1650'],
  [
    'G5_itemColon',
    [store, 'ランチ ¥1:000', 'ドリンク ¥650', '合計 ¥650', 'お会計 ¥1,650'],
    '650',
    '650',
    '650',
  ],
  ['G6_dotTotal', [store, ...items, '本体合計 ¥1,500', '合計 1.,650 円'], '1650', '1650', '1650'],
  [
    'H1_percentTotal',
    [store, ...items, '本体合計 ¥1,500', '合計 110% ¥1,650'],
    '1650',
    '1650',
    '1650',
  ],
  [
    'H2_percentOff',
    [store, ...items, '合計 ¥1,500', '会員 10%OFF', 'お会計 ¥1,350'],
    '1500',
    '1500',
    '1500',
  ],
  [
    'J1_countYen',
    [store, 'ガム ¥1', 'アメ ¥1', 'お買上げ点数 2点', '本体合計 ¥1,500'],
    '2',
    '2',
    '2',
  ],
  ['J2_countAsTotal', [store, ...items, '本体合計 ¥1,500', '合計 165点'], '165', '165', '165'],
  [
    'L1_absorbedTotal',
    [store, '牛乳 200', '会員割 －100', '領収金額 ￥100', '本体合計 ¥200'],
    '',
    '100',
    '',
  ],
  [
    'L2_infoTail',
    [
      store,
      '牛乳 190円',
      'パン 280円',
      '小計 470円',
      '割引 50',
      'TOTAL 420円 8%対象',
      '担当:50',
      '本体合計 ¥470',
    ],
    '',
    '',
    '',
  ],
  [
    'L3_infoLabel',
    [store, '牛乳 190円', 'パン 280円', '割引 50', 'TOTAL(内税) ¥420', '担当:50', '本体合計 ¥470'],
    '',
    '420',
    '',
  ],
  [
    'L4_mergedThreshold',
    [store, 'ヨーグルト 210円', '本体合計 ¥210', 'TOTAL ¥231 100円につき1ポイント'],
    '',
    '',
    '',
  ],
  [
    'L5_mergedThreshold2',
    [store, 'パン 10円', '10%対象合計 ¥10', 'お買上げ ¥11 100円につき1ポイント'],
    '',
    '',
    '',
  ],
  [
    'L6_mergedUnit',
    [store, 'ガム 10円', '本体合計 10円', 'お買上げ 16 5ポイント進呈 100円につき1ポイント'],
    '',
    '',
    '',
  ],
  ['L7_mergedPercent', [store, ...items, '本体合計 ¥1,500', '内税対象 ¥1,650 10%'], '', '1000', ''],
  ['L8_mergedCount', [store, 'ガム 10円', '本体合計 10円', '合計 16 2点'], '2', '2', '162'],
  [
    'L9_noiseCancel',
    [store, ...items, 'ポイント 100', '値引 -100', 'TOTAL ¥1,400', '本体合計 ¥1,500'],
    '',
    '1400',
    '',
  ],
  ['L10_sameAsSum', [store, 'ランチ ¥500', 'ドリンク ¥500', '合計 ¥1,000'], '1000', '1000', '1000'],
  ['K1_fix', [store, 'お茶 1, 100 円', 'パン 540 円', '合計 1, 640 円'], '1640', '1640', '1640'],
  ['K2_fixTax', [store, ...items, '(外税 ¥150)', '合計 ¥1,650'], '1650', '1650', '1650'],
  [
    'K3_fixNaizei',
    [store, 'ランチ ¥1,100', 'ドリンク ¥550', '合計(内税) ¥1,650', '次回お買上げ時 ¥500'],
    '1650',
    '1650',
    '1650',
  ],
];

function expectReceiptCases(cases: (ReceiptCase | NoSpaceCase)[]) {
  const named = cases.map(([id, rows, text, layout]) => ({ id, rows, text, layout }));
  test.each(named)('$id: テキストでは合計が「$text」になる', ({ rows, text }) => {
    expect(extractFromOcrText(rows.join('\n')).totalAmount).toBe(text);
  });
  test.each(named)('$id: 座標付きでは合計が「$layout」になる', ({ rows, layout }) => {
    expect(extractFromOcrLayout(layoutOf(rows)).totalAmount).toBe(layout);
  });
}

describe('実際の文字認識の出力から合計を読む', () => {
  test.each(OCR_CASES.map(([id, text, total]) => ({ id, text, total })))(
    '$id の合計は「$total」になる',
    ({ text, total }) => {
      expect(extractFromOcrText(text).totalAmount).toBe(total);
    },
  );
});

describe('税・内訳の行が合計の前後にある領収書', () => {
  expectReceiptCases([
    ...SUM_LABEL_CASES,
    ...TAX_ORDER_CASES,
    ...RECAP_CASES,
    ...PAYMENT_RECAP_CASES,
  ]);
});

describe('日付・時刻・誤読・支払の計算を含む領収書', () => {
  expectReceiptCases([
    ...DATE_AND_SPLIT_CASES,
    ...COLON_CASES,
    ...DATE_MISREAD_CASES,
    ...PAYMENT_ARITHMETIC_CASES,
  ]);
});

describe('内税・預り・小計・案内の行を含む領収書', () => {
  expectReceiptCases([
    ...TAX_INCLUDED_CASES,
    ...PROMO_AND_SUBTOTAL_CASES,
    ...DIGITLESS_TOTAL_CASES,
    ...TENDER_ECHO_CASES,
    ...TAX_AFTER_TOTAL_CASES,
    ...PROMO_WORDING_CASES,
  ]);
});

describe('カード割引の行を支払に数えない', () => {
  expectReceiptCases(CARD_DISCOUNT_CASES);
});

describe('合計の行のまわりの紛らわしい行', () => {
  expectReceiptCases(TRICKY_ROW_CASES);
  test.each(TRICKY_ROW_CASES.map(([id, rows, , , noSpace]) => ({ id, rows, noSpace })))(
    '$id: 行内に空白の無い座標付きでは合計が「$noSpace」になる',
    ({ rows, noSpace }) => {
      expect(
        extractFromOcrLayout(layoutOf(rows.map((row) => row.replace(/ /g, '')))).totalAmount,
      ).toBe(noSpace);
    },
  );
});

describe('税率ごとの金額', () => {
  const mixed = [
    store,
    '2026年5月1日 12:34',
    'パン 軽 ¥540',
    '文具 ¥1,100',
    '合計 ¥1,640',
    '8%対象 ¥540',
    '10%対象 ¥1,100',
  ];
  const standardOnly = [
    store,
    '2026年5月1日 12:34',
    'ノート ¥1,000',
    '合計 ¥1,000',
    '10%対象 ¥1,000',
  ];
  const unconfirmed = ['合計 250円', 'TOTAL(税込)', '¥275', '10%対象 ¥250 消費税 ¥25'];
  const noRateRows = [store, '2026年5月1日 12:34', 'ノート ¥1,000', '合計 ¥1,000'];
  const readers: [
    string,
    (rows: string[]) => ReturnType<typeof extractFromOcrText>,
    { vendorName: string; items: { description: string; amount: string }[] },
  ][] = [
    ['テキスト', (rows) => extractFromOcrText(rows.join('\n')), { vendorName: '', items: [] }],
    [
      '座標付き',
      (rows) => extractFromOcrLayout(layoutOf(rows)),
      { vendorName: store, items: [{ description: 'ノート', amount: '1000' }] },
    ],
  ];

  describe.each(readers)('%s', (_, read, expected) => {
    test('混在した領収書は 2 税率の金額を読む', () => {
      const r = read(mixed);
      expect(r.totalAmount).toBe('1640');
      expect(r.amountsByRate).toEqual([
        { rate: 0.08, amount: '540' },
        { rate: 0.1, amount: '1100' },
      ]);
    });

    test('10% だけの領収書は 1 税率の金額を読む', () => {
      const r = read(standardOnly);
      expect(r.totalAmount).toBe('1000');
      expect(r.amountsByRate).toEqual([{ rate: 0.1, amount: '1000' }]);
    });

    test('合計を全行から確かめられない領収書には付けない', () => {
      const r = read(unconfirmed);
      expect('amountsByRate' in r).toBe(false);
    });

    test('税率の行が無い領収書には付けず、ほかの項目は変えない', () => {
      const r = read(noRateRows);
      expect('amountsByRate' in r).toBe(false);
      expect(r).toEqual({
        date: '2026-05-01',
        vendorName: expected.vendorName,
        totalAmount: '1000',
        items: expected.items,
        notes: noRateRows.join('\n'),
      });
    });
  });

  test('税率の金額を付けても、ほかの項目は税率の金額が無いときと同じ', () => {
    const { amountsByRate, ...rest } = extractFromOcrText(mixed.join('\n'));
    expect(amountsByRate).toBeDefined();
    expect(rest).toEqual({
      date: '2026-05-01',
      vendorName: '',
      totalAmount: '1640',
      items: [],
      notes: mixed.join('\n'),
    });
  });
});
// 書き換える前の式。書き換えた式が呼び出し側の使う値で同じ結果を返すかを比べる基準にする。
const OLD_REIWA_DATE_RE =
  /(?:令和|R)\s*(元|\d{1,2})\s*[/\-.年]?\s*(\d{1,2})\s*[/\-.月]\s*(\d{1,2})\s*日?/g;
const OLD_AMOUNT_TOKEN_RE = /(?:[¥￥\\])?\s*(\d{1,3}(?:[,.]+\d{3})+|\d+)(?:\s*円)?/g;
const OLD_ITEM_NAME_TAIL = /[\s¥￥\\*＊]+$/;
const OLD_TAX_RATE_MARK_TAIL = /[\s軽減※*＊#＃]+$/;
const OLD_TRAILING_AMOUNT_RE =
  /^(.*?)[\s]*([¥￥\\]?\s*\d{1,3}(?:[,.]+\d{3})*|[¥￥\\]?\s*\d+)[\s軽減※*＊#＃]*$/;
const OLD_AMOUNT_ON_THE_RIGHT_RE = /(?:^|\s)[¥￥\\*＊]*\s*[-−－▲△]?\s*[\d,.]+$/;
// extractDate が使う値：一致の位置と、年・月・日の取り出し
const reiwaUse = (re: RegExp, s: string) =>
  [...s.matchAll(fresh(re))].map((m) => [m.index, m[0], m[1], m[2], m[3]]);
// parseAmounts が使う値：一致ごとの数字の部分
const amountUse = (re: RegExp, s: string) => [...s.matchAll(fresh(re))].map((m) => m[1]);

describe('書き換えた式は元の式と同じ値を返す', () => {
  test('和暦の日付', () => {
    const inputs = randomStrings(
      [
        'R',
        'R1',
        '令和',
        '令和7年',
        '元',
        '1',
        '7',
        '12',
        ' ',
        '  ',
        '\n',
        '/',
        '-',
        '.',
        '年',
        '月',
        '5月',
        '日',
        'x',
      ],
      32,
    );
    let matched = 0;
    for (const s of inputs) {
      const expected = reiwaUse(OLD_REIWA_DATE_RE, s);
      expect(reiwaUse(REIWA_DATE_RE, s), JSON.stringify(s)).toEqual(expected);
      matched += expected.length;
    }
    expect(matched).toBeGreaterThan(1_000);
  });

  test('金額の token', () => {
    const inputs = randomStrings(
      ['¥', '￥', '\\', '1', '0', '5', '000', ',', '.', ' ', '  ', '\t', '\n', '円', 'a', '合計'],
      41,
    );
    let matched = 0;
    for (const s of inputs) {
      const expected = amountUse(OLD_AMOUNT_TOKEN_RE, s);
      expect(amountUse(AMOUNT_TOKEN_RE, s), JSON.stringify(s)).toEqual(expected);
      matched += expected.length;
    }
    expect(matched).toBeGreaterThan(10_000);
  });

  test.each([
    [
      '品名の末尾',
      OLD_ITEM_NAME_TAIL,
      ITEM_NAME_TAIL,
      ['ア', ' ', '\t', '¥', '￥', '\\', '*', '＊', 'a', '1'],
      299,
    ],
    [
      '税率の印',
      OLD_TAX_RATE_MARK_TAIL,
      TAX_RATE_MARK_TAIL,
      ['1', '¥', ' ', '\t', '軽', '減', '※', '*', '＊', '#', '＃', 'a'],
      569,
    ],
  ] as const)('%s', (_, oldRe, newRe, alphabet, seed) => {
    let changed = 0;
    for (const s of randomStrings(alphabet, seed)) {
      const expected = s.replace(oldRe, '');
      expect(s.replace(newRe, ''), JSON.stringify(s)).toBe(expected);
      if (expected !== s) {
        changed += 1;
      }
    }
    expect(changed).toBeGreaterThan(5_000);
  });
  // extractItems が使う値：一致したかと、品名の側・金額の側。呼び出し側は trim した行を渡す。
  test('行末の金額で行を分ける', () => {
    const oldSplit = (s: string) => {
      const m = OLD_TRAILING_AMOUNT_RE.exec(s);
      return m ? [m[1], m[2]] : undefined;
    };
    const newSplit = (s: string) => {
      const r = splitTrailingAmount(s);
      return r ? [r.head, r.amount] : undefined;
    };
    const inputs = randomStrings(
      [
        'ア',
        'a',
        ' ',
        '  ',
        '\t',
        '\n',
        '\r',
        '\u3000',
        '\u2028',
        '¥',
        '￥',
        '\\',
        '1',
        '0',
        '123',
        '45',
        ',',
        '.',
        ',.',
        '軽',
        '減',
        '※',
        '*',
        '＊',
        '#',
        '＃',
        '-',
      ],
      576,
    );
    let matched = 0;
    for (const raw of inputs) {
      for (const s of [raw, raw.trim()]) {
        const expected = oldSplit(s);
        expect(newSplit(s), JSON.stringify(s)).toEqual(expected);
        if (expected) {
          matched += 1;
        }
      }
    }
    expect(matched).toBeGreaterThan(4_000);
  });
  // hasAmountOnTheRight が使う値：税率の印を落とした右端の語が金額の形か。
  test('右端の金額の形', () => {
    const inputs = randomStrings(
      [
        'ア',
        ' ',
        '\t',
        '\n',
        '¥',
        '￥',
        '\\',
        '*',
        '＊',
        '-',
        '−',
        '－',
        '▲',
        '△',
        '1',
        '0',
        ',',
        '.',
        'a',
        '軽',
        '※',
        '#',
      ],
      646,
    );
    let matched = 0;
    for (const raw of inputs) {
      for (const s of [raw, raw.replace(TAX_RATE_MARK_TAIL, '')]) {
        const expected = OLD_AMOUNT_ON_THE_RIGHT_RE.test(s);
        expect(endsWithAmount(s), JSON.stringify(s)).toBe(expected);
        if (expected) {
          matched += 1;
        }
      }
    }
    expect(matched).toBeGreaterThan(1_000);
  });
});

describe('長すぎる行', () => {
  const totalLine = (length: number): string => '合計' + ' '.repeat(length - 8) + '¥1,500';

  test('上限を超えた合計の行は読まず、全文は notes に残す', () => {
    expect(totalLine(257)).toHaveLength(257);
    expect(extractFromOcrText(totalLine(256)).totalAmount).toBe('1500');
    const text = `テスト商店\n${totalLine(257)}`;
    const r = extractFromOcrText(text);
    expect(r.totalAmount).toBe('');
    expect(r.notes).toBe(text);
  });

  test.each([
    [256, true],
    [257, false],
  ])(
    'CRLF の行も LF と同じ長さで数える（%i 文字の行で税率ごとの金額を付けるか：%s）',
    (length, kept) => {
      const long = '文具' + ' '.repeat(length - '文具¥1,100'.length) + '¥1,100';
      const rows = [store, 'パン 軽 ¥540', long, '合計 ¥1,640', '8%対象 ¥540', '10%対象 ¥1,100'];
      const lf = extractFromOcrText(rows.join('\n'));
      const crlf = extractFromOcrText(rows.join('\r\n'));
      expect(lf.totalAmount).toBe('1640');
      expect('amountsByRate' in lf).toBe(kept);
      expect({ ...crlf, notes: '' }).toEqual({ ...lf, notes: '' });
    },
  );
});

describe('照合の手間が行の長さで膨らまない', () => {
  test.each([
    ['数量と単価の形の長い数字', '1'.repeat(2000) + 'X' + '2'.repeat(4000) + 'Y'],
    ['行末の額の形の長い数字', 'ア' + '1'.repeat(20000) + 'X'],
    ['桁区切りの長い並び', '1' + ',000'.repeat(12000) + ','],
    ['点数の繰り返し', '点数'.repeat(60000) + '1X'],
    ['和暦の後ろの長い空白', 'R1' + ' '.repeat(100000) + 'X'],
    ['和暦の後ろの長い改行', 'R1' + '\n'.repeat(100000) + 'X'],
    ['合計の後ろの長い空白', '合計' + ' '.repeat(100000) + 'X'],
  ])('extractFromOcrText：%s', (_, text) => {
    expect(elapsedMs(() => extractFromOcrText(text))).toBeLessThan(TIME_LIMIT_MS);
  });

  test('金額の token の式', () => {
    const s = '合計' + ' '.repeat(100000) + 'X';
    expect(elapsedMs(() => [...s.matchAll(fresh(AMOUNT_TOKEN_RE))])).toBeLessThan(TIME_LIMIT_MS);
  });

  test('品名の末尾の式', () => {
    const s = 'ア' + '*'.repeat(100000) + 'ア';
    expect(elapsedMs(() => s.replace(ITEM_NAME_TAIL, ''))).toBeLessThan(TIME_LIMIT_MS);
  });

  test('税率の印の式', () => {
    const s = '1' + ' '.repeat(100000) + 'x';
    expect(elapsedMs(() => s.replace(TAX_RATE_MARK_TAIL, ''))).toBeLessThan(TIME_LIMIT_MS);
  });

  test.each([
    ['ア' + ' '.repeat(100000) + '...'],
    ['ア' + ' '.repeat(50000) + '¥' + ' '.repeat(50000) + '1X'],
    ['1' + ',000'.repeat(25000) + ' '.repeat(100000) + '1'],
  ])('行末の金額で行を分ける処理（%#）', (s) => {
    expect(elapsedMs(() => splitTrailingAmount(s))).toBeLessThan(TIME_LIMIT_MS);
  });

  test.each([
    ['ア' + ' '.repeat(100000) + '1X'],
    [' -'.repeat(50000) + '1X'],
    ['ア' + '¥'.repeat(100000) + '1'],
  ])('右端の金額の形を見る処理（%#）', (s) => {
    expect(elapsedMs(() => endsWithAmount(s))).toBeLessThan(TIME_LIMIT_MS);
  });
});

describe('飲食料品の税率 1% のレシート', () => {
  const text = (date: string, row: string): string =>
    ['テスト商店', date, 'パン ¥540', '文具 ¥1,100', '合計 ¥1,640', row, '10%対象 ¥1,100'].join(
      '\n',
    );

  test('「1%対象」の行から税率ごとの金額を読む', () => {
    expect(extractFromOcrText(text('2027-05-01', '1%対象 ¥540')).amountsByRate).toEqual([
      { rate: 0.01, amount: '540' },
      { rate: 0.1, amount: '1100' },
    ]);
  });

  test('日付が読めなくても率のある行は読む', () => {
    const found = extractFromOcrText(text('', '1%対象 ¥540'));
    expect(found.date).toBe('');
    expect(found.amountsByRate?.[0]?.rate).toBe(0.01);
  });
});

describe('「軽減」「標準」の内訳の見出し', () => {
  const food = { rate: 0.01, amount: '540' };
  const eight = { rate: 0.08, amount: '540' };
  const standard = { rate: 0.1, amount: '1100' };
  const receiptLines = (date: string, rows: string[], total = '1,640'): string[] => [
    'テスト商店',
    date,
    'パン 軽 ¥540',
    '文具 ¥1,100',
    `合計 ¥${total}`,
    ...rows,
  ];
  // 素のテキストと座標付きの両方の経路で同じ結果になることを確かめる
  function read(lines: string[]) {
    const fromText = extractFromOcrText(lines.join('\n'));
    const fromLayout = extractFromOcrLayout({
      text: lines.join('\n'),
      lines: lines.map((text, i) => ({
        text,
        words: [{ text, x: 0.1, y: 0.05 * (i + 1), width: 0.5, height: 0.02, confidence: 1 }],
        x: 0.1,
        y: 0.05 * (i + 1),
        width: 0.5,
        height: 0.02,
      })),
    });
    expect(fromLayout.amountsByRate).toEqual(fromText.amountsByRate);
    expect(fromLayout.totalAmount).toBe(fromText.totalAmount);
    return fromText;
  }

  test.each([
    ['2026年12月10日', eight],
    ['2027年3月31日', eight],
    ['2027年4月1日', food],
    ['2029年3月31日', food],
    ['2029年4月1日', eight],
  ])('「軽減対象」は %s のレシートなら取引日の税率で分ける', (date, reduced) => {
    for (const row of ['軽減対象 ¥540', '軽減税率対象 ¥540', '軽減税率対象額 ¥540']) {
      expect(read(receiptLines(date, [row, '10%対象 ¥1,100'])).amountsByRate).toEqual([
        reduced,
        standard,
      ]);
    }
  });

  test.each([
    ['軽減1%対象 ¥540', food],
    ['1%軽減税率対象 ¥540', food],
    ['軽減8%対象 ¥540', eight],
    ['8%軽減対象 ¥540', eight],
    ['(軽減税率8%対象 ¥540)', eight],
    ['1%対象 ¥540', food],
  ])('「%s」は率のとおりに分ける', (row, reduced) => {
    for (const date of ['2026年12月10日', '2027年5月1日']) {
      expect(read(receiptLines(date, [row, '10%対象 ¥1,100'])).amountsByRate).toEqual([
        reduced,
        standard,
      ]);
    }
  });

  test.each(['標準対象 ¥1,100', '10%標準対象 ¥1,100', '標準税率対象 ¥1,100'])(
    '「%s」は 10% として読む',
    (row) => {
      expect(read(receiptLines('2027年5月1日', ['軽減対象 ¥540', row])).amountsByRate).toEqual([
        food,
        standard,
      ]);
    },
  );

  test('見出しが合計の行より上にあっても分ける', () => {
    const lines = [
      'テスト商店',
      '2027年5月1日',
      'パン 軽 ¥540',
      '文具 ¥1,100',
      '軽減対象 ¥540',
      '標準対象 ¥1,100',
      '合計 ¥1,640',
    ];
    expect(read(lines).amountsByRate).toEqual([food, standard]);
  });

  test('10%・8%・1% の 3 税率のレシート', () => {
    const lines = [
      'テスト商店',
      '2027年5月1日',
      'パン 軽 ¥540',
      '新聞 軽 ¥1,080',
      '文具 ¥1,100',
      '合計 ¥2,720',
      '軽減1%対象 ¥540',
      '軽減8%対象 ¥1,080',
      '10%対象 ¥1,100',
    ];
    expect(read(lines).amountsByRate).toEqual([food, { rate: 0.08, amount: '1080' }, standard]);
  });

  test('日付が読めなければ、率の無い見出しのレシートは分けない', () => {
    const found = read(receiptLines('', ['軽減対象 ¥540', '10%対象 ¥1,100']));
    expect(found.date).toBe('');
    expect(found.totalAmount).toBe('1640');
    expect(found.amountsByRate).toBeUndefined();
  });

  test('合計を超える「軽減」の額があれば、合計を確かめたことにしない', () => {
    const lines = receiptLines('2027年5月1日', ['軽減対象 ¥5,400', '10%対象 ¥1,100']);
    expect(closedTotal(lines)).toBeUndefined();
    expect(read(lines).amountsByRate).toBeUndefined();
  });

  test('「軽減」で始まる品目の行は品目として数える', () => {
    const lines = ['テスト商店', '軽減パン ¥540', '文具 ¥1,100', '合計 ¥1,640'];
    expect(closedTotal(lines)?.total).toBe(1640);
  });

  test.each(['軽減 ¥540', '軽減対象商品 ¥540', '軽減分対象 ¥540'])(
    '決まった形でない「%s」が合計の後にあれば、合計を確かめたことにしない',
    (row) => {
      expect(closedTotal(receiptLines('2027年5月1日', [row]))).toBeUndefined();
    },
  );
});

describe('見出しの読みを足す前の結果は変わらない', () => {
  const both = [
    { rate: 0.08, amount: '540' },
    { rate: 0.1, amount: '1100' },
  ];
  const head = ['領収書', '2026年12月10日'];
  function read(lines: string[]) {
    const fromText = extractFromOcrText(lines.join('\n'));
    const fromLayout = extractFromOcrLayout({
      text: lines.join('\n'),
      lines: lines.map((text, i) => ({
        text,
        words: [{ text, x: 0.1, y: 0.05 * (i + 1), width: 0.5, height: 0.02, confidence: 1 }],
        x: 0.1,
        y: 0.05 * (i + 1),
        width: 0.5,
        height: 0.02,
      })),
    });
    expect(fromLayout.totalAmount).toBe(fromText.totalAmount);
    expect(fromLayout.amountsByRate).toEqual(fromText.amountsByRate);
    return fromText;
  }

  test.each([
    ['見出しだけ', ['軽減8%対象 ¥540', '標準10%対象 ¥1,100', '合計 ¥1,640'], '1640', both],
    [
      '現金と釣銭',
      ['軽減8%対象 ¥540', '標準10%対象 ¥1,100', '合計 ¥1,640', '現金 ¥2,000', 'お釣り ¥360'],
      '1640',
      both,
    ],
    ['税率が 1 つ', ['標準10%対象 ¥1,100', '合計 ¥1,100'], '1100', [both[1]!]],
    [
      '合計が 言十 と読まれた',
      ['軽減8%対象 ¥540', '標準10%対象 ¥1,100', '言十 ¥1,640'],
      '1640',
      both,
    ],
  ])('品目の行が無いレシート（%s）も合計と税率ごとの金額を読む', (_, rows, total, expected) => {
    const found = read([...head, ...rows]);
    expect(found.totalAmount).toBe(total);
    expect(found.amountsByRate).toEqual(expected);
  });

  test.each(['2026年12月10日', '2027年5月1日', '2029年4月1日'])(
    '率の無い「軽減」と税率のある行が合計の後に両方ある %s のレシートは分けない',
    (date) => {
      const found = read([
        '店',
        date,
        '新聞A ¥200',
        'ペン ¥500',
        '新聞B ¥300',
        '合計 ¥1,000',
        '軽減税率対象 ¥500',
        '8%対象 ¥500',
      ]);
      expect(found.totalAmount).toBe('1000');
      expect(found.amountsByRate).toBeUndefined();
    },
  );

  test('以前から分けられたレシートは、率の無い「軽減」を 8% のまま読む', () => {
    const found = read([
      '店',
      '2027年5月1日',
      '軽減対象 ¥540',
      '標準対象 ¥1,100',
      '合計 ¥1,640',
      '8%対象 ¥540',
    ]);
    expect(found.amountsByRate).toEqual(both);
  });
});

describe('1% を印字した行の読み方', () => {
  const food = { rate: 0.01, amount: '505' };
  const standard = { rate: 0.1, amount: '1100' };
  const bought = ['パン ¥505', 'ペン ¥1,100', '合計 ¥1,605'];
  function read(date: string, rows: string[]) {
    const lines = ['店', date, ...rows];
    const fromText = extractFromOcrText(lines.join('\n'));
    const fromLayout = extractFromOcrLayout({
      text: lines.join('\n'),
      lines: lines.map((text, i) => ({
        text,
        words: [{ text, x: 0.1, y: 0.05 * (i + 1), width: 0.5, height: 0.02, confidence: 1 }],
        x: 0.1,
        y: 0.05 * (i + 1),
        width: 0.5,
        height: 0.02,
      })),
    });
    expect(fromLayout.totalAmount).toBe(fromText.totalAmount);
    expect(fromLayout.amountsByRate).toEqual(fromText.amountsByRate);
    return fromText;
  }

  test('「軽減対象(1%)」は 8% の行が 0 円で並んでいても 1% と読む', () => {
    const found = read('2027年5月1日', [
      '軽減対象(1%) ¥505',
      '軽減対象(8%) ¥0',
      '標準対象(10%) ¥1,100',
      '合計 ¥1,605',
    ]);
    expect(found.amountsByRate?.filter((r) => r.amount !== '0')).toEqual([food, standard]);
  });

  test('期間の後の日付でも、印字した 1% のとおりに読む', () => {
    const found = read('2029年4月10日', [...bought, '軽減対象(1%) ¥505', '標準対象(10%) ¥1,100']);
    expect(found.amountsByRate).toEqual([food, standard]);
  });

  test.each([
    ['課税対象額(1%) ¥505', '課税対象額(10%) ¥1,100'],
    ['対象額 1% ¥505', '対象額 10% ¥1,100'],
    ['内税対象額(1%) ¥505', '内税対象額(10%) ¥1,100'],
  ])('率が語の後ろにある「%s」も 1% と読む', (one, ten) => {
    expect(read('2027年5月1日', [...bought, one, ten]).amountsByRate).toEqual([food, standard]);
  });

  test('日付が読めなくても「軽減税率対象(1%)」は 1% と読む', () => {
    const found = read('', [...bought, '軽減税率対象(1%) ¥505', '標準税率対象(10%) ¥1,100']);
    expect(found.date).toBe('');
    expect(found.amountsByRate).toEqual([food, standard]);
  });

  test.each(['1% 8%対象', '1%,8%対象', '1%と8%対象', '1%+8%対象'])(
    '2 つの税率を名指す「%s」の行があるレシートは分けない',
    (row) => {
      // 行の形によって、合計を確かめられる位置が合計の後か前かが違う
      for (const rows of [
        ['パン ¥505', '新聞 ¥108', '合計 ¥613', `${row} ¥613`],
        [`${row} ¥613`, '合計 ¥613'],
      ]) {
        const found = read('2027年5月1日', rows);
        expect(found.totalAmount).toBe('613');
        expect(found.amountsByRate).toBeUndefined();
      }
    },
  );

  test.each([
    '1%還元対象 ¥505',
    'ﾎﾟｲﾝﾄ1%対象 ¥505',
    'ポイント1%対象 ¥505',
    'P1%対象 ¥505',
    '1%値引対象 ¥505',
    '1%割引対象 ¥505',
    '1%クーポン対象 ¥505',
    '軽減ポイント1%対象 ¥505',
  ])('ポイントや値引の行「%s」は税率に数えない', (row) => {
    const sign = /値引|割引|クーポン/.test(row);
    const found = read('2027年5月1日', [
      sign ? 'パン ¥1,400' : 'パン ¥400',
      sign ? row.replace('¥505', '-¥505') : row,
      sign ? 'ペン ¥710' : 'ペン ¥700',
      '合計 ¥1,605',
      '8%対象 ¥505',
      '10%対象 ¥1,100',
    ]);
    expect(found.amountsByRate).toEqual([{ rate: 0.08, amount: '505' }, standard]);
  });

  test.each(['2026年5月1日', '2027年5月1日'])(
    '数えないポイントの行は、率の無い「軽減」の行にもしない（%s）',
    (date) => {
      const found = read(date, [
        'パン ¥400',
        '軽減ポイント1%対象 ¥505',
        'ペン ¥700',
        '合計 ¥1,605',
        '10%対象 ¥1,100',
      ]);
      expect(found.totalAmount).toBe('1605');
      expect(found.amountsByRate).toBeUndefined();
    },
  );

  test.each([
    ['軽減8.0%対象', '標準10.0%対象', 0.08],
    ['軽減8.0%対象', '10.0%対象', 0.08],
    ['軽減８．０％対象', '標準１０．０％対象', 0.08],
    ['軽減1.0%対象', '標準10.0%対象', 0.01],
    ['軽減１．０％対象', '１０．０％対象', 0.01],
  ])('小数で印字した「%s」「%s」も、日付ではなく印字のとおりに読む', (reduced, ten, rate) => {
    for (const date of ['2026年5月1日', '2027年5月1日', '2029年4月10日']) {
      const found = read(date, [`${reduced} ¥505`, `${ten} ¥1,100`, '合計 ¥1,605']);
      expect(found.amountsByRate).toEqual([{ rate, amount: '505' }, standard]);
    }
  });

  test.each(['P1.0%', 'Ｐ1.0%', 'P1.0％', 'Ｐ１．０％'])(
    '小数で印字したポイントの行「%s」は税率に数えない',
    (point) => {
      const alone = read('2027年5月1日', [
        `${point}対象 ¥505`,
        '標準対象(10%) ¥1,100',
        '合計 ¥1,605',
      ]);
      expect(alone.amountsByRate).toBeUndefined();
      const beside = read('2027年5月1日', [
        `${point} 軽減8%対象 ¥505`,
        `${point} 標準10%対象 ¥1,100`,
        '合計 ¥1,605',
      ]);
      expect(beside.amountsByRate).toEqual([{ rate: 0.08, amount: '505' }, standard]);
    },
  );

  test.each(['.1%対象', '0.1%対象', '０．８％対象', '1.08%対象', '11.0%対象'])(
    '「%s」は 1%・8%・10% のどれにも読まない',
    (row) => {
      const found = read('2027年5月1日', [`${row} ¥505`, '合計 ¥505']);
      expect(found.amountsByRate).toBeUndefined();
    },
  );

  test.each(['軽減3 1%対象', '軽減対象(01%)', '軽減1%.8%対象'])(
    '率を決められない「%s」の行は日付で補わず、分けない',
    (row) => {
      for (const date of ['2027年5月1日', '2029年4月10日']) {
        const found = read(date, [`${row} ¥505`, '標準対象(10%) ¥1,100', '合計 ¥1,605']);
        expect(found.totalAmount).toBe('1605');
        expect(found.amountsByRate).toBeUndefined();
      }
    },
  );

  test('全角の「Ｐ1%」の行も税率に数えない', () => {
    const found = read('2027年5月1日', ['Ｐ1%対象 ¥505', '標準対象(10%) ¥1,100', '合計 ¥1,605']);
    expect(found.amountsByRate).toBeUndefined();
  });

  test('率の無い「軽減」と 8% の行が合計の後に両方あれば分けない', () => {
    const found = read('2027年5月1日', [
      'パン ¥540',
      'ペン ¥1,100',
      '合計 ¥1,640',
      '軽減対象 ¥540',
      '8%対象 ¥540',
      '10%対象 ¥1,100',
    ]);
    expect(found.totalAmount).toBe('1640');
    expect(found.amountsByRate).toBeUndefined();
  });
});
