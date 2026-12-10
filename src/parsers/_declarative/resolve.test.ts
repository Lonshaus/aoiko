import { describe, expect, test } from 'vitest';
import { BUILTIN_DEFINITIONS, PARSERS } from '../index';
import { readSample } from '../fixtures/_read';
import {
  fingerprintOf,
  isFingerprintCurrent,
  resolveFormats,
  sameFingerprint,
  unusableRows,
  type FormatFingerprint,
  type ResolvedFormat,
} from './resolve';
import type { ParserDefinition } from './types';

function builtin(name: string): ParserDefinition {
  return structuredClone(BUILTIN_DEFINITIONS.get(name)!);
}

function customId(n: number): string {
  return `custom-00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

function customRow(
  n: number,
  definition: Partial<ParserDefinition> = {},
  updatedAt = 2,
): Record<string, unknown> {
  return {
    id: customId(n),
    definition: { ...builtin('paypay'), displayName: `自作${n}`, ...definition },
    createdAt: 1,
    updatedAt,
  };
}

function editedRow(
  name: string,
  definition: Partial<ParserDefinition> = {},
  updatedAt = 2,
): Record<string, unknown> {
  return {
    id: `builtin:${name}`,
    builtinName: name,
    definition: { ...builtin(name), ...definition },
    createdAt: 1,
    updatedAt,
  };
}

function names(formats: ResolvedFormat[]): string[] {
  return formats.map((f) => f.parser.name);
}

function find(formats: ResolvedFormat[], name: string): ResolvedFormat {
  const found = formats.find((f) => f.parser.name === name);
  if (found === undefined) {
    throw new Error(`${name} が無い`);
  }
  return found;
}

function samplePath(name: string): string {
  return name === 'aupay-card'
    ? 'src/parsers/aupay-card/aupay-card-sample.csv'
    : `src/parsers/fixtures/${name}-sample.csv`;
}

describe('設定が off', () => {
  test('組み込みの 13 形式だけを今と同じ順に並べる', () => {
    const formats = resolveFormats(BUILTIN_DEFINITIONS, [], false);
    expect(names(formats)).toEqual(PARSERS.map((p) => p.name));
    expect(formats).toHaveLength(13);
    for (const f of formats) {
      expect(f.origin).toBe('builtin');
      expect(f.recordId).toBeNull();
      expect(f.updatedAt).toBe(0);
    }
  });

  test('表に行があっても使わない', () => {
    const rows = [editedRow('paypay', { displayName: '編集' }), customRow(1)];
    const formats = resolveFormats(BUILTIN_DEFINITIONS, rows, false);
    expect(names(formats)).toEqual(PARSERS.map((p) => p.name));
    expect(find(formats, 'paypay').parser.displayName).toBe(
      BUILTIN_DEFINITIONS.get('paypay')!.displayName,
    );
  });

  test.each(PARSERS.map((p) => p.name))(
    '%s は組み込みの parser と同じ名前・科目・文字コードで、検体を同じ結果に読む',
    (name) => {
      const original = PARSERS.find((p) => p.name === name)!;
      const resolved = find(resolveFormats(BUILTIN_DEFINITIONS, [], false), name).parser;
      expect(resolved.displayName).toBe(original.displayName);
      expect(resolved.accountCode).toBe(original.accountCode);
      expect(resolved.encoding).toBe(original.encoding);
      const text = readSample(samplePath(name), original.encoding);
      expect(resolved.parse(text)).toEqual(original.parse(text));
    },
  );
});

describe('設定が on', () => {
  test('編集した組み込みは同じ名前のまま置き換わる', () => {
    const formats = resolveFormats(
      BUILTIN_DEFINITIONS,
      [editedRow('paypay', { displayName: '編集した PayPay' }, 50)],
      true,
    );
    expect(formats).toHaveLength(13);
    const paypay = find(formats, 'paypay');
    expect(paypay.origin).toBe('edited');
    expect(paypay.recordId).toBe('builtin:paypay');
    expect(paypay.updatedAt).toBe(50);
    expect(paypay.parser.displayName).toBe('編集した PayPay');
  });

  test('自作の形式を加え、科目の種類・表示名・名前の順に並べる', () => {
    const rows = [
      customRow(3, { accountCode: '9999', displayName: 'ん' }),
      customRow(1, { accountCode: '1130', displayName: 'あ銀行' }),
      customRow(2, { accountCode: '2120', displayName: 'あカード' }),
      customRow(4, { accountCode: '2120', displayName: 'あカード' }),
    ];
    const formats = resolveFormats(BUILTIN_DEFINITIONS, rows, true);
    expect(formats).toHaveLength(17);
    const kindOf = (code: string): number =>
      ['1110', '1120', '1130', '1140'].includes(code) ? 0 : code === '2120' ? 1 : 9;
    const expected = [...formats].sort(
      (a, b) =>
        kindOf(a.parser.accountCode) - kindOf(b.parser.accountCode) ||
        a.parser.displayName.localeCompare(b.parser.displayName, 'ja') ||
        (a.parser.name < b.parser.name ? -1 : 1),
    );
    expect(names(formats)).toEqual(names(expected));
    const order = names(formats);
    expect(order.indexOf(customId(2))).toBeLessThan(order.indexOf(customId(4)));
    expect(order.at(-1)).toBe(customId(3));
    expect(find(formats, customId(1)).origin).toBe('custom');
    expect(find(formats, customId(1)).recordId).toBe(customId(1));
  });

  test('形の崩れた行と定義の通らない行は使わない', () => {
    const rows: unknown[] = [
      null,
      'custom',
      [customRow(9)],
      { ...customRow(1), id: 'my-format' },
      { ...customRow(2), createdAt: '1' },
      { ...editedRow('paypay'), builtinName: 'smbc' },
      customRow(3, { schemaVersion: 2 as 1 }),
      customRow(4, { displayName: '' }),
      { ...customRow(5), definition: { ...builtin('paypay'), extra: true } },
      {
        ...customRow(6),
        definition: JSON.parse(
          JSON.stringify(builtin('paypay')).replace('{', '{"__proto__":{"x":1},'),
        ) as object,
      },
      {
        ...customRow(7),
        definition: Object.assign(Object.create(null) as object, builtin('paypay')),
      },
    ];
    const formats = resolveFormats(BUILTIN_DEFINITIONS, rows, true);
    expect(names(formats)).toEqual(PARSERS.map((p) => p.name));
    expect(formats.every((f) => f.origin === 'builtin')).toBe(true);
  });

  test('組み込みに無い名前の builtin: 行は、その名前の自作の形式として並べる', () => {
    const row = {
      id: 'builtin:old-bank',
      builtinName: 'old-bank',
      definition: { ...builtin('paypay'), displayName: '旧銀行' },
      createdAt: 1,
      updatedAt: 7,
    };
    const formats = resolveFormats(BUILTIN_DEFINITIONS, [row], true);
    const orphan = find(formats, 'old-bank');
    expect(orphan.origin).toBe('custom');
    expect(orphan.recordId).toBe('builtin:old-bank');
    expect(orphan.updatedAt).toBe(7);
  });

  test('同じ名前の 2 件目は、行の順に関わらず id の昇順で後の方を捨てる', () => {
    const orphan = {
      id: `builtin:${customId(1)}`,
      builtinName: customId(1),
      definition: { ...builtin('paypay'), displayName: '先' },
      createdAt: 1,
      updatedAt: 1,
    };
    const custom = customRow(1, { displayName: '後' });
    for (const rows of [
      [orphan, custom],
      [custom, orphan],
    ]) {
      const formats = resolveFormats(BUILTIN_DEFINITIONS, rows, true);
      expect(formats.filter((f) => f.parser.name === customId(1))).toHaveLength(1);
      expect(find(formats, customId(1)).parser.displayName).toBe('先');
      expect(new Set(names(formats)).size).toBe(formats.length);
    }
  });

  test('__proto__ や toString という科目コードでも並べられる', () => {
    const rows = [
      customRow(1, { accountCode: '__proto__' }),
      customRow(2, { accountCode: 'toString' }),
      customRow(3, { accountCode: 'valueOf' }),
    ];
    const formats = resolveFormats(BUILTIN_DEFINITIONS, rows, true);
    expect(formats).toHaveLength(16);
    expect(names(formats).slice(-3).sort()).toEqual([customId(1), customId(2), customId(3)]);
  });
});

describe('形式の指紋', () => {
  function fingerprint(rows: unknown[], enabled: boolean, name: string): FormatFingerprint {
    return fingerprintOf(find(resolveFormats(BUILTIN_DEFINITIONS, rows, enabled), name), enabled);
  }

  const base = fingerprint([editedRow('paypay', {}, 10)], true, 'paypay');

  test('同じ状態なら同じ', () => {
    expect(sameFingerprint(base, fingerprint([editedRow('paypay', {}, 10)], true, 'paypay'))).toBe(
      true,
    );
  });

  test.each<[string, FormatFingerprint]>([
    ['編集（updatedAt）', fingerprint([editedRow('paypay', {}, 11)], true, 'paypay')],
    ['組み込みに戻す', fingerprint([], true, 'paypay')],
    ['設定を off にする', fingerprint([editedRow('paypay', {}, 10)], false, 'paypay')],
    [
      '科目コードを変える',
      fingerprintOf(
        {
          ...find(
            resolveFormats(BUILTIN_DEFINITIONS, [editedRow('paypay', {}, 10)], true),
            'paypay',
          ),
          parser: {
            ...find(
              resolveFormats(BUILTIN_DEFINITIONS, [editedRow('paypay', {}, 10)], true),
              'paypay',
            ).parser,
            accountCode: '1140',
          },
        },
        true,
      ),
    ],
  ])('%s で変わる', (_label, other) => {
    expect(sameFingerprint(base, other)).toBe(false);
  });

  test('組み込みのままでも設定の on / off で変わる', () => {
    expect(sameFingerprint(fingerprint([], false, 'smbc'), fingerprint([], true, 'smbc'))).toBe(
      false,
    );
  });

  test('6 つの欄をそれぞれ比べる', () => {
    const fields: Partial<FormatFingerprint>[] = [
      { name: 'x' },
      { origin: 'custom' },
      { recordId: 'builtin:x' },
      { updatedAt: 99 },
      { accountCode: '9999' },
      { enabled: false },
    ];
    for (const change of fields) {
      expect(sameFingerprint(base, { ...base, ...change })).toBe(false);
    }
  });
});

describe('isFingerprintCurrent', () => {
  const builtinOff = fingerprintOf(
    find(resolveFormats(BUILTIN_DEFINITIONS, [], false), 'smbc'),
    false,
  );
  const builtinOn = { ...builtinOff, enabled: true };
  const edited = fingerprintOf(
    find(resolveFormats(BUILTIN_DEFINITIONS, [editedRow('smbc', {}, 10)], true), 'smbc'),
    true,
  );
  const custom = fingerprintOf(
    find(resolveFormats(BUILTIN_DEFINITIONS, [customRow(1, {}, 10)], true), customId(1)),
    true,
  );

  test('組み込み：設定が同じなら行は見ない（off）', () => {
    expect(isFingerprintCurrent(builtinOff, false, [editedRow('smbc')])).toBe(true);
    expect(isFingerprintCurrent(builtinOff, true, [])).toBe(false);
  });

  test('組み込み：on のときは使える builtin: 行が無いことを確かめる', () => {
    expect(isFingerprintCurrent(builtinOn, true, [])).toBe(true);
    expect(isFingerprintCurrent(builtinOn, true, [customRow(1)])).toBe(true);
    expect(isFingerprintCurrent(builtinOn, true, [editedRow('smbc')])).toBe(false);
    expect(isFingerprintCurrent(builtinOn, true, [editedRow('smbc', { displayName: '' })])).toBe(
      true,
    );
    expect(isFingerprintCurrent({ ...builtinOn, recordId: 'builtin:smbc' }, true, [])).toBe(false);
    expect(isFingerprintCurrent({ ...builtinOn, updatedAt: 1 }, true, [])).toBe(false);
  });

  test('編集した組み込み：行・updatedAt・科目コードが同じときだけ', () => {
    expect(isFingerprintCurrent(edited, true, [editedRow('smbc', {}, 10)])).toBe(true);
    expect(isFingerprintCurrent(edited, false, [editedRow('smbc', {}, 10)])).toBe(false);
    expect(isFingerprintCurrent(edited, true, [])).toBe(false);
    expect(isFingerprintCurrent(edited, true, [editedRow('smbc', {}, 11)])).toBe(false);
    expect(
      isFingerprintCurrent(edited, true, [editedRow('smbc', { accountCode: '1140' }, 10)]),
    ).toBe(false);
    expect(isFingerprintCurrent(edited, true, [editedRow('smbc', { displayName: '' }, 10)])).toBe(
      false,
    );
  });

  test('自作の形式：同じ名前で先に来る行があれば今のものではない', () => {
    expect(isFingerprintCurrent(custom, true, [customRow(1, {}, 10)])).toBe(true);
    const orphan = {
      id: `builtin:${customId(1)}`,
      builtinName: customId(1),
      definition: builtin('paypay'),
      createdAt: 1,
      updatedAt: 10,
    };
    expect(isFingerprintCurrent(custom, true, [customRow(1, {}, 10), orphan])).toBe(false);
    expect(isFingerprintCurrent({ ...custom, recordId: null }, true, [customRow(1, {}, 10)])).toBe(
      false,
    );
  });
});

describe('unusableRows', () => {
  test('使える行は含めず、形が正しくない行と定義が通らない行を id の昇順で返す', () => {
    const rows = [
      customRow(3),
      customRow(2, { displayName: ' 先頭に空白' }),
      { ...customRow(1), createdAt: 'x' },
      editedRow('paypay', { schemaVersion: 2 } as unknown as Partial<ParserDefinition>),
    ];
    expect(unusableRows(rows)).toEqual([
      { id: 'builtin:paypay', name: 'PayPay（クレジット決済）' },
      { id: customId(1), name: '自作1' },
      { id: customId(2), name: ' 先頭に空白' },
    ]);
  });

  test('名前を読めない行は name が null になる', () => {
    const rows = [
      { id: customId(1), definition: null, createdAt: 1, updatedAt: 1 },
      { id: customId(2), definition: { displayName: 5 }, createdAt: 1, updatedAt: 1 },
    ];
    expect(unusableRows(rows)).toEqual([
      { id: customId(1), name: null },
      { id: customId(2), name: null },
    ]);
  });

  test('id が文字列でなくても主キーとして有効なら含め、IndexedDB の並び（数値、日付、文字列、配列）で返す', () => {
    const date = new Date(0);
    const rows = [
      { id: customId(1), definition: { displayName: '文字列' }, createdAt: 1, updatedAt: 1 },
      { id: ['a', 1], definition: { displayName: '配列' }, createdAt: 1, updatedAt: 1 },
      { id: 7, definition: { displayName: '数値' }, createdAt: 1, updatedAt: 1 },
      { id: -1, definition: {}, createdAt: 1, updatedAt: 1 },
      { id: date, definition: { displayName: '日付' }, createdAt: 1, updatedAt: 1 },
    ];
    expect(unusableRows(rows)).toEqual([
      { id: -1, name: null },
      { id: 7, name: '数値' },
      { id: date, name: '日付' },
      { id: customId(1), name: '文字列' },
      { id: ['a', 1], name: '配列' },
    ]);
  });

  test('主キーにできない id の行と、行ですらないものは含めない', () => {
    const rows = [
      { id: undefined, definition: {}, createdAt: 1, updatedAt: 1 },
      { id: true, definition: {}, createdAt: 1, updatedAt: 1 },
      { id: {}, definition: {}, createdAt: 1, updatedAt: 1 },
      { id: [undefined], definition: {}, createdAt: 1, updatedAt: 1 },
      { definition: {}, createdAt: 1, updatedAt: 1 },
      'custom',
      null,
    ];
    expect(unusableRows(rows)).toEqual([]);
  });

  test('NaN・無効な日付と、それを含む配列、同じ配列を 2 回含む配列、深すぎる配列は主キーにできない', () => {
    const cyclic: unknown[] = [];
    cyclic.push(cyclic);
    const sparse = [1, , 2];
    const shared = ['s'];
    let deep: unknown = 'leaf';
    for (let i = 0; i < 20000; i++) {
      deep = [deep];
    }
    const rows = [
      NaN,
      new Date(NaN),
      [NaN],
      [[new Date(NaN)]],
      ['a', [1, [NaN]]],
      cyclic,
      sparse,
      [shared, shared],
      deep,
    ].map((id) => ({ id, definition: { displayName: 'x' }, createdAt: 1, updatedAt: 1 }));
    expect(unusableRows(rows)).toEqual([]);
  });

  test('有効な数値・文字列・日付・配列は主キーとして残る（無限大と入れ子の配列を含む）', () => {
    const date = new Date(5);
    const ids = [Infinity, 0, 'a', date, [1, ['b', date]], []];
    const rows = ids.map((id) => ({
      id,
      definition: { displayName: 'x' },
      createdAt: 1,
      updatedAt: 1,
    }));
    expect(unusableRows(rows).map((r) => r.id)).toEqual([
      0,
      Infinity,
      date,
      'a',
      [],
      [1, ['b', date]],
    ]);
  });

  test('行そのものに __proto__ の自前の項目がある行は、使えない行として出し、使う形式には入れない', () => {
    // JSON.parse は __proto__ を prototype の設定ではなく自前の項目として作る（IndexedDB から読んだ行と同じ）
    const withProto = JSON.parse(
      JSON.stringify(customRow(1)).replace('{', '{"__proto__":{"extra":1},'),
    ) as unknown;
    expect(Object.getOwnPropertyDescriptor(withProto, '__proto__')).toBeDefined();
    expect(resolveFormats(new Map(), [customRow(1)], true)).toHaveLength(1);
    expect(unusableRows([customRow(1)])).toEqual([]);

    expect(unusableRows([withProto])).toEqual([{ id: customId(1), name: '自作1' }]);
    expect(resolveFormats(new Map(), [withProto], true)).toEqual([]);
  });

  test('画面に出す名前は、制御文字と見えない文字を置き換え、40 文字までにする', () => {
    const rlo = String.fromCharCode(0x202e);
    const rows = [
      customRow(1, { displayName: `a${rlo}b\u0000c\u2028d` }),
      customRow(2, { displayName: 'あ'.repeat(41) }),
      customRow(3, { displayName: 'あ'.repeat(40) }),
    ].map((r) => ({ ...r, createdAt: 'x' }));
    expect(unusableRows(rows).map((r) => r.name)).toEqual([
      'a\ufffdb\ufffdc\ufffdd',
      `${'あ'.repeat(40)}…`,
      'あ'.repeat(40),
    ]);
  });
});
