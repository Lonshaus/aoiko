import { describe, expect, test, vi } from 'vitest';
import { BUILTIN_DEFINITIONS } from '../parsers';
import type { ParserDefinition } from '../parsers/_declarative/types';
import {
  CSV_FORMATS_FILE_MAX_BYTES,
  CSV_FORMATS_FILE_MAX_ENTRIES,
  buildCsvFormatsFile,
  checkCsvFormatsFile,
  collidesWithBuiltin,
  parseCsvFormatsFile,
  readCsvFormatsFile,
} from './csv-formats-file';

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

describe('組み込みの名前との衝突', () => {
  test('NFKC で揃えると同じ名前を衝突とみなす', () => {
    const names = ['PayPay（クレジット決済）', '三井住友カード'];
    expect(collidesWithBuiltin('PayPay(クレジット決済)', names)).toBe(true);
    expect(collidesWithBuiltin('ＰａｙＰａｙ（クレジット決済）', names)).toBe(true);
    expect(collidesWithBuiltin('三井住友カード', names)).toBe(true);
    expect(collidesWithBuiltin('三井住友カード 2', names)).toBe(false);
    expect(collidesWithBuiltin('自作の形式', names)).toBe(false);
  });

  test('空白・幅・大文字小文字・表示されない文字の違いは衝突とみなす', () => {
    const names = [...BUILTIN_DEFINITIONS.values()].map((d) => d.displayName);
    expect(names).toContain('楽天カード');
    expect(collidesWithBuiltin('楽天カード ', names)).toBe(true);
    expect(collidesWithBuiltin('楽天 カード', names)).toBe(true);
    expect(collidesWithBuiltin('楽天\u3000カード', names)).toBe(true);
    expect(collidesWithBuiltin('楽天カード\ufe00', names)).toBe(true);
    expect(collidesWithBuiltin('楽天\u200bカード', names)).toBe(true);
    expect(collidesWithBuiltin('楽天ｶｰﾄﾞ', names)).toBe(true);
    expect(collidesWithBuiltin('ＰＡＹＰＡＹ（クレジット決済）', names)).toBe(true);
    expect(collidesWithBuiltin('paypay(クレジット決済)', names)).toBe(true);
    expect(collidesWithBuiltin('Pay Pay ( クレジット 決済 )', names)).toBe(true);
    expect(collidesWithBuiltin('楽天銀行', names)).toBe(false);
    expect(collidesWithBuiltin('自作の形式', names)).toBe(false);
  });
});
