import { describe, expect, test, vi } from 'vitest';
import { BUILTIN_DEFINITIONS } from '../parsers';
import type { ParserDefinition } from '../parsers/_declarative/types';
import {
  CSV_FORMATS_FILE_MAX_BYTES,
  CSV_FORMATS_FILE_MAX_ENTRIES,
  buildCsvFormatsFile,
  checkCsvFormatsFile,
  collidesWithAny,
  collidesWithBuiltin,
  markDuplicateNames,
  parseCsvFormatsFile,
  readCsvFormatsFile,
} from './csv-formats-file';
import { createSkeleton, decodeConfusables } from '../lib/confusables';
import { CONFUSABLES_DATA } from '../lib/confusables-data';

const skeleton = createSkeleton(decodeConfusables(CONFUSABLES_DATA));

function paypay(): ParserDefinition {
  return structuredClone(BUILTIN_DEFINITIONS.get('paypay')!);
}

function file(formats: unknown[], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { format: 'aoiko-csv-formats', version: 1, formats, ...extra };
}

function code(input: unknown): string | null {
  const result = checkCsvFormatsFile(input);
  return result.ok ? null : result.problem.code;
}

describe('ファイルの形', () => {
  test('正しいファイルは検証済みの定義を返す', () => {
    const def = paypay();
    const result = parseCsvFormatsFile(JSON.stringify(file([{ definition: def }])));
    expect(result).toEqual({ ok: true, definitions: [def] });
  });

  test('format と version が違えば断る', () => {
    expect(code(file([{ definition: paypay() }], { format: 'other' }))).toBe('wrong_format');
    expect(code(file([{ definition: paypay() }], { version: 2 }))).toBe('wrong_version');
    expect(code({ version: 1, formats: [{ definition: paypay() }] })).toBe('wrong_format');
  });

  test('未知のキーはどの階層でも断る', () => {
    expect(code(file([{ definition: paypay() }], { extra: 1 }))).toBe('invalid_envelope');
    expect(code(file([{ definition: paypay(), note: 'x' }]))).toBe('invalid_entry');
    expect(code(file([{ definition: { ...paypay(), extra: 1 } }]))).toBe('invalid_entry');
    expect(
      code(JSON.parse('{"format":"aoiko-csv-formats","version":1,"formats":[],"__proto__":{}}')),
    ).toBe('invalid_envelope');
  });

  test(`件数は 1〜${CSV_FORMATS_FILE_MAX_ENTRIES} 件`, () => {
    expect(code(file([]))).toBe('entry_count');
    const many = Array.from({ length: CSV_FORMATS_FILE_MAX_ENTRIES + 1 }, () => ({
      definition: paypay(),
    }));
    expect(code(file(many))).toBe('entry_count');
    expect(code(file(many.slice(0, CSV_FORMATS_FILE_MAX_ENTRIES)))).toBeNull();
  });

  test('1 件でも問題があれば何も受け付けない', () => {
    const result = checkCsvFormatsFile(
      file([{ definition: paypay() }, { definition: { ...paypay(), displayName: '' } }]),
    );
    expect(result.ok).toBe(false);
    if (!result.ok && result.problem.code === 'invalid_entry') {
      expect(result.problem.index).toBe(1);
      expect(result.problem.problems).toContainEqual({
        path: 'displayName',
        code: 'length_out_of_range',
      });
    } else {
      throw new Error('invalid_entry になっていない');
    }
  });

  test('新しい schemaVersion の定義は、未知のキーがあっても専用の問題として返す', () => {
    const newer = { ...paypay(), schemaVersion: 2 };
    expect(checkCsvFormatsFile(file([{ definition: paypay() }, { definition: newer }]))).toEqual({
      ok: false,
      problem: { code: 'newer_entry_version', index: 1 },
    });
    expect(checkCsvFormatsFile(file([{ definition: { ...newer, futureKey: 1 } }]))).toEqual({
      ok: false,
      problem: { code: 'newer_entry_version', index: 0 },
    });
  });

  test('schemaVersion が 0 や文字列なら新しいバージョンとは扱わない', () => {
    expect(code(file([{ definition: { ...paypay(), schemaVersion: 0 } }]))).toBe('invalid_entry');
    expect(code(file([{ definition: { ...paypay(), schemaVersion: '2' } }]))).toBe('invalid_entry');
  });

  test('builtinName は小文字・数字・ハイフンだけを受け付け、結果には残さない', () => {
    expect(code(file([{ builtinName: 'Pay Pay', definition: paypay() }]))).toBe('invalid_entry');
    expect(code(file([{ builtinName: 1, definition: paypay() }]))).toBe('invalid_entry');
    const ok = checkCsvFormatsFile(file([{ builtinName: 'paypay', definition: paypay() }]));
    expect(ok).toEqual({ ok: true, definitions: [paypay()] });
  });

  test('壊れた JSON や JSON でない値は断る', () => {
    expect(parseCsvFormatsFile('{').ok).toBe(false);
    const broken = parseCsvFormatsFile('{"format":');
    expect(!broken.ok && broken.problem.code).toBe('invalid_json');
    expect(code(null)).toBe('invalid_envelope');
    expect(code([])).toBe('invalid_envelope');
    expect(code('aoiko-csv-formats')).toBe('invalid_envelope');
  });

  test('素のオブジェクト・配列でないものや getter は断る', () => {
    const proto = Object.assign(Object.create({ inherited: true }) as object, file([]));
    expect(code(proto)).toBe('invalid_envelope');
    class Formats extends Array<unknown> {}
    const formats = new Formats();
    formats.push({ definition: paypay() });
    expect(code(file([], { formats }))).toBe('invalid_envelope');
    const entry = Object.create(null) as Record<string, unknown>;
    entry.definition = paypay();
    expect(code(file([entry]))).toBe('invalid_entry');
    const getter = file([{ definition: paypay() }]);
    Object.defineProperty(getter, 'version', { get: () => 1, enumerable: true });
    expect(code(getter)).toBe('invalid_envelope');
    const definitionWithProto = Object.assign(
      Object.create({ polluted: true }) as object,
      paypay(),
    );
    expect(code(file([{ definition: definitionWithProto }]))).toBe('invalid_entry');
  });
});

describe('ファイルの読み込み', () => {
  test(`${CSV_FORMATS_FILE_MAX_BYTES} バイトを超えるファイルは中身を読まずに断る`, async () => {
    const big = new Blob(['x']);
    Object.defineProperty(big, 'size', { value: CSV_FORMATS_FILE_MAX_BYTES + 1 });
    const text = vi.spyOn(big, 'text');
    const result = await readCsvFormatsFile(big);
    expect(result).toEqual({
      ok: false,
      problem: { code: 'too_large', size: CSV_FORMATS_FILE_MAX_BYTES + 1 },
    });
    expect(text).not.toHaveBeenCalled();
  });

  test('上限ちょうどまでは読む', async () => {
    const body = JSON.stringify(file([{ definition: paypay() }]));
    const blob = new Blob([body]);
    Object.defineProperty(blob, 'size', { value: CSV_FORMATS_FILE_MAX_BYTES });
    const result = await readCsvFormatsFile(blob);
    expect(result.ok).toBe(true);
  });

  test('書き出した文字列はそのまま読み込める', () => {
    const def = paypay();
    const text = buildCsvFormatsFile([
      { builtinName: 'paypay', definition: def },
      { definition: def },
    ]);
    expect(JSON.parse(text)).toEqual({
      format: 'aoiko-csv-formats',
      version: 1,
      formats: [{ builtinName: 'paypay', definition: def }, { definition: def }],
    });
    expect(parseCsvFormatsFile(text)).toEqual({ ok: true, definitions: [def, def] });
  });
});

describe.each([
  ['似た形の文字の対応表なし', null],
  ['似た形の文字の対応表あり', skeleton],
] as const)('名前の比べ方（%s）', (_label, sk) => {
  test('NFKC で揃えると同じ名前を組み込みとの衝突とみなす', () => {
    const names = ['PayPay（クレジット決済）', '三井住友カード'];
    expect(collidesWithBuiltin('PayPay(クレジット決済)', names, sk)).toBe(true);
    expect(collidesWithBuiltin('ＰａｙＰａｙ（クレジット決済）', names, sk)).toBe(true);
    expect(collidesWithBuiltin('三井住友カード', names, sk)).toBe(true);
    expect(collidesWithBuiltin('三井住友カード 2', names, sk)).toBe(false);
    expect(collidesWithBuiltin('自作の形式', names, sk)).toBe(false);
  });

  test('空白・幅・大文字小文字・表示されない文字の違いは衝突とみなす', () => {
    const names = [...BUILTIN_DEFINITIONS.values()].map((d) => d.displayName);
    expect(names).toContain('楽天カード');
    expect(collidesWithBuiltin('楽天カード ', names, sk)).toBe(true);
    expect(collidesWithBuiltin('楽天 カード', names, sk)).toBe(true);
    expect(collidesWithBuiltin('楽天\u3000カード', names, sk)).toBe(true);
    expect(collidesWithBuiltin('楽天カード\ufe00', names, sk)).toBe(true);
    expect(collidesWithBuiltin('楽天\u200bカード', names, sk)).toBe(true);
    expect(collidesWithBuiltin('楽天ｶｰﾄﾞ', names, sk)).toBe(true);
    expect(collidesWithBuiltin('ＰＡＹＰＡＹ（クレジット決済）', names, sk)).toBe(true);
    expect(collidesWithBuiltin('paypay(クレジット決済)', names, sk)).toBe(true);
    expect(collidesWithBuiltin('Pay Pay ( クレジット 決済 )', names, sk)).toBe(true);
    expect(collidesWithBuiltin('楽天銀行', names, sk)).toBe(false);
    expect(collidesWithBuiltin('自作の形式', names, sk)).toBe(false);
  });

  test('collidesWithAny は NFKC・空白・大文字小文字・表示されない文字を揃えて比べる', () => {
    const names = ['自作の銀行', 'My Bank'];
    expect(collidesWithAny('自作の銀行', names, sk)).toBe(true);
    expect(collidesWithAny('自作の\u200b銀行 ', names, sk)).toBe(true);
    expect(collidesWithAny('ＭＹ　ＢＡＮＫ', names, sk)).toBe(true);
    expect(collidesWithAny('自作の銀行2', names, sk)).toBe(false);
    expect(collidesWithAny('自作の銀行', [], sk)).toBe(false);
  });

  test('markDuplicateNames はすでにある名前と同じ項目と、ファイルの中の別の項目と同じ名前の項目に印を付ける', () => {
    expect(markDuplicateNames(['A銀行', 'B銀行', 'ａ銀行', 'C銀行'], ['B銀行'], sk)).toEqual([
      true,
      true,
      true,
      false,
    ]);
  });

  test('項目が 1 件だけで、すでにある名前とも同じでなければ印を付けない', () => {
    expect(markDuplicateNames(['A銀行'], ['B銀行'], sk)).toEqual([false]);
    expect(markDuplicateNames([], ['B銀行'], sk)).toEqual([]);
  });
});

describe('似た形の文字の名前', () => {
  const builtins = [...BUILTIN_DEFINITIONS.values()].map((d) => d.displayName);

  test.each([
    ['JCB\u529bード', '片仮名の カ の代わりに漢字の 力'],
    ['JCBカ\u4e00ド', '長音の ー の代わりに漢字の 一'],
    ['P\u0430ypayカード', 'Latin の a の代わりに Cyrillic の а'],
    ['\u0420ayPayカード', 'Latin の P の代わりに Cyrillic の Р'],
    ['SBl新生銀行', '大文字の I の代わりに小文字の l'],
    ['sbi新生銀行', '小文字'],
    ['JCBｶｰﾄﾞ', '半角の片仮名'],
  ])('「%s」（%s）は組み込みとの衝突とみなす', (name) => {
    expect(collidesWithBuiltin(name, builtins, skeleton)).toBe(true);
  });

  test.each(['JCBカード（個人用）', '楽天銀行', '力ード銀行'])(
    '「%s」は組み込みとの衝突とみなさない',
    (name) => {
      expect(collidesWithBuiltin(name, builtins, skeleton)).toBe(false);
    },
  );

  test('対応表が無いときは、似た形の別の文字を衝突とみなさない', () => {
    expect(collidesWithBuiltin('JCB\u529bード', builtins, null)).toBe(false);
    expect(collidesWithBuiltin('\u0420ayPayカード', builtins, null)).toBe(false);
  });

  test('編集した組み込みの名前も、似た形の文字で比べる', () => {
    expect(collidesWithBuiltin('自分のP\u0430yPay', builtins, skeleton)).toBe(false);
    expect(collidesWithBuiltin('自分のP\u0430yPay', [...builtins, '自分のPayPay'], skeleton)).toBe(
      true,
    );
  });

  test('自作の名前どうしでも、似た形の文字を重なりとみなす', () => {
    expect(collidesWithAny('自作の\u529bード', ['自作のカード'], skeleton)).toBe(true);
    expect(collidesWithAny('自作の\u529bード', ['自作のカード'], null)).toBe(false);
  });

  test('ファイルの中の似た形の名前どうし、すでにある名前と似た形の名前に印を付ける', () => {
    expect(
      markDuplicateNames(
        ['\u0420ay銀行', 'Pay銀行', '自作の\u529bード', '別の銀行'],
        ['自作のカード'],
        skeleton,
      ),
    ).toEqual([true, true, true, false]);
    expect(
      markDuplicateNames(['\u0420ay銀行', 'Pay銀行', '自作の\u529bード'], ['自作のカード'], null),
    ).toEqual([false, false, false]);
  });
});
