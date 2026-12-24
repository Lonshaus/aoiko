import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { db } from '../db/db';
import type { CsvFormatRecord, JournalEntry } from '../db/types';
import { buildPayload, type BackupPayload } from '../backup';
import { BOOK_TABLES, type BackupPartId } from '../backup/parts';
import { getSetting, setSetting } from '../lib/settings';
import { BUILTIN_DEFINITIONS } from '../parsers';
import type { ParserDefinition } from '../parsers/_declarative/types';
import { inspectBackupPayload, restoreFromJson, restoreFromPayload } from './restore';
import {
  BackupValidationError,
  MAX_CSV_FORMATS,
  csvFormatRowRejection,
  validateBackupPayload,
  validateBackupPayloadWithReport,
} from './restore-validate';

const CUSTOM_ID = /^custom-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function definition(): ParserDefinition {
  return structuredClone(BUILTIN_DEFINITIONS.get('paypay')!);
}

function customId(n: number): string {
  return `custom-00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`;
}

function customRow(n: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: customId(n),
    definition: definition(),
    createdAt: 1,
    updatedAt: 2,
    ...overrides,
  };
}

function entryOf(id: string): JournalEntry {
  return {
    id,
    date: '2026-01-05',
    year: 2026,
    description: id,
    status: 'confirmed',
    source: 'manual',
    createdAt: 1,
    confirmedAt: 1,
  };
}

function bookTables(overrides: Record<string, unknown[]> = {}): Record<string, unknown[]> {
  return { ...Object.fromEntries(BOOK_TABLES.map((name) => [name, []])), ...overrides };
}

function partial(parts: BackupPartId[], tables: Record<string, unknown[]>): BackupPayload {
  return { version: 2, exportedAt: '2026-12-01T00:00:00.000Z', parts, tables };
}

function withFormats(rows: unknown[], entries: unknown[] = []): BackupPayload {
  return partial(['books'], bookTables({ csvFormats: rows, journalEntries: entries }));
}

async function seedLocal(): Promise<void> {
  await db.journalEntries.add(entryOf('local'));
  await db.csvFormats.add({
    id: customId(999),
    definition: definition(),
    createdAt: 5,
    updatedAt: 6,
  });
}

async function expectLocalIntact(): Promise<void> {
  expect((await db.journalEntries.toArray()).map((e) => e.id)).toEqual(['local']);
  expect((await db.csvFormats.toArray()).map((r) => r.id)).toEqual([customId(999)]);
}

beforeEach(async () => {
  await db.delete();
  await db.open();
});

afterEach(async () => {
  await db.delete();
});

describe('csvFormats 表を持たない以前のバックアップ', () => {
  test('帳簿データを名乗る version 2 は検証を通り、復元すると csvFormats が空になる', async () => {
    await seedLocal();
    const tables = bookTables({ journalEntries: [entryOf('restored')] });
    delete tables.csvFormats;
    const payload = partial(['books'], tables);

    expect(inspectBackupPayload(payload).parts).toEqual(['books']);
    const result = await restoreFromPayload(payload, new Map(), new Set(['books']));

    expect(result.csvFormatsSkipped).toBe(0);
    expect(result.csvFormatsConverted).toBe(0);
    expect((await db.journalEntries.toArray()).map((e) => e.id)).toEqual(['restored']);
    await expect(db.csvFormats.count()).resolves.toBe(0);
  });

  test('区分の無い version 1 も復元でき、csvFormats が空になる', async () => {
    await seedLocal();
    const payload: BackupPayload = {
      version: 1,
      exportedAt: '2026-01-01T00:00:00.000Z',
      tables: { journalEntries: [entryOf('restored')], settings: [] },
    };

    await restoreFromJson(payload);

    expect((await db.journalEntries.toArray()).map((e) => e.id)).toEqual(['restored']);
    await expect(db.csvFormats.count()).resolves.toBe(0);
  });
});

describe('書き出しと復元の往復', () => {
  test('CSV 形式と使うかどうかの設定が戻る', async () => {
    const edited: CsvFormatRecord = {
      id: 'builtin:paypay',
      builtinName: 'paypay',
      definition: { ...definition(), displayName: '編集した PayPay' },
      createdAt: 10,
      updatedAt: 20,
    };
    const custom: CsvFormatRecord = {
      id: customId(1),
      definition: { ...definition(), displayName: '自作の形式' },
      createdAt: 30,
      updatedAt: 40,
    };
    await db.csvFormats.bulkAdd([edited, custom]);
    await setSetting('customCsvFormatsEnabled', true);
    const payload = JSON.parse(JSON.stringify(await buildPayload())) as BackupPayload;
    expect(payload.tables.csvFormats).toHaveLength(2);
    await db.delete();
    await db.open();

    const result = await restoreFromJson(payload);

    expect(result.csvFormatsSkipped).toBe(0);
    expect(result.csvFormatsConverted).toBe(0);
    expect(await db.csvFormats.orderBy('id').toArray()).toEqual([edited, custom]);
    await expect(getSetting('customCsvFormatsEnabled')).resolves.toBe(true);
  });
});

const MALFORMED_ROWS: [string, Record<string, unknown>][] = [
  ['id が数値', customRow(1, { id: 1 })],
  ['id が決まった形でない', customRow(1, { id: 'my-format' })],
  ['custom- の uuid に大文字', customRow(1, { id: 'custom-0000000A-0000-4000-8000-000000000001' })],
  ['custom- の uuid が短い', customRow(1, { id: 'custom-0000-4000' })],
  ['builtin: の名前が空', customRow(1, { id: 'builtin:', builtinName: '' })],
  ['builtin: の名前に大文字', customRow(1, { id: 'builtin:PayPay', builtinName: 'PayPay' })],
  ['builtin: なのに builtinName が無い', customRow(1, { id: 'builtin:paypay' })],
  ['builtinName が id と食い違う', customRow(1, { id: 'builtin:paypay', builtinName: 'smbc' })],
  ['custom- なのに builtinName がある', customRow(1, { builtinName: 'paypay' })],
  ['builtinName が文字列でない', customRow(1, { id: 'builtin:paypay', builtinName: 1 })],
  ['definition が配列', customRow(1, { definition: [] })],
  ['definition が文字列', customRow(1, { definition: 'x' })],
  ['definition が無い', customRow(1, { definition: undefined })],
  ['createdAt が文字列', customRow(1, { createdAt: '1' })],
  ['updatedAt が無い', customRow(1, { updatedAt: undefined })],
];

describe('形の崩れた行はバックアップごと断る', () => {
  test.each(MALFORMED_ROWS)('%s', async (_label, row) => {
    await seedLocal();
    const payload = JSON.parse(
      JSON.stringify(withFormats([customRow(2), row], [entryOf('restored')])),
    ) as BackupPayload;

    expect(() => validateBackupPayload(payload)).toThrow(BackupValidationError);
    await expect(restoreFromJson(payload)).rejects.toThrow(BackupValidationError);
    await expectLocalIntact();
  });

  test('definition の中の __proto__ は全消去の前に断る', async () => {
    await seedLocal();
    const text = JSON.stringify(withFormats([customRow(1)], [entryOf('restored')])).replace(
      '"schemaVersion":1',
      '"__proto__":{"polluted":true},"schemaVersion":1',
    );
    const payload = JSON.parse(text) as BackupPayload;
    const rows = payload.tables.csvFormats as { definition: object }[];
    expect(Object.hasOwn(rows[0]!.definition, '__proto__')).toBe(true);

    await expect(restoreFromJson(payload)).rejects.toThrow(BackupValidationError);
    await expectLocalIntact();
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('自分が書き出すバックアップ', () => {
  const edited: CsvFormatRecord = {
    id: 'builtin:smbc',
    builtinName: 'smbc',
    definition: { ...definition(), displayName: '編集した三井住友' },
    createdAt: 10,
    updatedAt: 20,
  };
  const custom = (n: number): CsvFormatRecord => ({
    id: customId(n),
    definition: { ...definition(), displayName: `自作の形式 ${n}` },
    createdAt: 30,
    updatedAt: 40,
  });
  const newer: CsvFormatRecord = {
    id: customId(50),
    definition: { ...definition(), schemaVersion: 2 } as unknown as ParserDefinition,
    createdAt: 50,
    updatedAt: 60,
  };
  const good = [edited, custom(40), newer];

  async function csvFormatsOf(): Promise<unknown[]> {
    const payload = await buildPayload();
    return JSON.parse(JSON.stringify(payload)).tables.csvFormats as unknown[];
  }

  test.each(MALFORMED_ROWS)(
    '形の崩れた行（%s）は書き出さず、残りは変えずに書き出して、復元できる',
    async (_label, row) => {
      await db.csvFormats.bulkAdd(good);
      await db.csvFormats.put(row as unknown as CsvFormatRecord);

      const rows = await csvFormatsOf();

      expect(JSON.stringify(rows)).toBe(JSON.stringify(good));
      const payload = JSON.parse(JSON.stringify(await buildPayload())) as BackupPayload;
      await db.delete();
      await db.open();
      const result = await restoreFromJson(payload);
      expect(result.csvFormatsSkipped).toBe(1);
      expect(result.csvFormatsConverted).toBe(0);
      expect(await db.csvFormats.orderBy('id').toArray()).toEqual([edited, custom(40)]);
    },
  );

  const JSON_ONLY_ROWS: [string, () => Record<string, unknown>][] = [
    ['createdAt が NaN（JSON で null になる）', () => ({ ...custom(60), createdAt: NaN })],
    [
      'updatedAt が Infinity（JSON で null になる）',
      () => ({ ...custom(61), updatedAt: Infinity }),
    ],
    [
      '定義が自前の __proto__ の欄を持つ',
      () => {
        const d = JSON.parse('{"__proto__":{"polluted":true}}') as Record<string, unknown>;
        return { ...custom(62), definition: Object.assign(d, definition()) };
      },
    ],
    [
      '行が自前の __proto__ の欄を持つ',
      () => Object.assign(JSON.parse('{"__proto__":1}') as object, custom(63)),
    ],
  ];

  test.each(JSON_ONLY_ROWS)(
    'JSON を通ってから復元が断る行（%s）は書き出さず、残りは変えずに書き出して、復元できる',
    async (_label, make) => {
      await db.csvFormats.bulkAdd(good);
      await db.csvFormats.put(make() as unknown as CsvFormatRecord);

      expect(JSON.stringify(await csvFormatsOf())).toBe(JSON.stringify(good));
      const payload = JSON.parse(JSON.stringify(await buildPayload())) as BackupPayload;
      await db.delete();
      await db.open();
      const result = await restoreFromJson(payload);
      expect(result.csvFormatsSkipped).toBe(1);
      expect(await db.csvFormats.orderBy('id').toArray()).toEqual([edited, custom(40)]);
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    },
  );

  test.each(JSON_ONLY_ROWS)('同じ判定が JSON を通した行を断る（%s）', (_label, make) => {
    const received = JSON.parse(JSON.stringify(make())) as unknown;
    expect(csvFormatRowRejection(received)).not.toBeNull();
    expect(() => validateBackupPayload(JSON.parse(JSON.stringify(withFormats([make()]))))).toThrow(
      BackupValidationError,
    );
  });

  test.each(MALFORMED_ROWS)(
    '復元が断る行かどうかと、書き出しが除く行かどうかは同じ判定（%s）',
    (_label, row) => {
      const broken = JSON.parse(JSON.stringify(withFormats([row])));
      expect(csvFormatRowRejection(row)).not.toBeNull();
      expect(() => validateBackupPayload(broken)).toThrow(BackupValidationError);
    },
  );

  test('読める行は、新しい schemaVersion や読めない定義でも判定が通り、復元は飛ばして数える', () => {
    const unreadable = { ...custom(41), definition: { ...definition(), displayName: '' } };
    for (const row of [...good, unreadable]) {
      expect(csvFormatRowRejection(row)).toBeNull();
    }
    const payload = JSON.parse(JSON.stringify(withFormats([...good, unreadable])));
    expect(validateBackupPayloadWithReport(payload).csvFormats.skipped).toBe(2);
  });

  test('有効な自作・編集した組み込み・新しい schemaVersion の行に、形の崩れた行が混ざっていても、前の 3 行だけを書き出して復元できる', async () => {
    const byId = new Map<unknown, Record<string, unknown>>();
    MALFORMED_ROWS.forEach(([, row], i) => {
      const id = row.id === customId(1) ? customId(100 + i) : row.id;
      byId.set(id, { ...row, id });
    });
    expect(byId.size).toBeGreaterThan(10);
    await db.csvFormats.bulkAdd(good);
    for (const row of byId.values()) {
      await db.csvFormats.put(row as unknown as CsvFormatRecord);
    }

    expect(JSON.stringify(await csvFormatsOf())).toBe(JSON.stringify(good));
    const payload = JSON.parse(JSON.stringify(await buildPayload())) as BackupPayload;
    await db.delete();
    await db.open();
    const result = await restoreFromJson(payload);
    expect(result.csvFormatsSkipped).toBe(1);
    expect(await db.csvFormats.orderBy('id').toArray()).toEqual([edited, custom(40)]);
  });

  test('すべて有効な行なら、書き出しは行を 1 件も除かない', async () => {
    await db.csvFormats.bulkAdd([edited, custom(1), custom(2)]);

    expect(JSON.stringify(await csvFormatsOf())).toBe(
      JSON.stringify([edited, custom(1), custom(2)]),
    );
  });
});

describe('このバージョンで使えない行', () => {
  test('組み込みに無い名前の builtin: 行は自作の形式として復元し、数える', async () => {
    const payload = withFormats([
      {
        id: 'builtin:not-a-parser',
        builtinName: 'not-a-parser',
        definition: definition(),
        createdAt: 3,
        updatedAt: 4,
      },
    ]);

    const result = await restoreFromJson(payload);

    expect(result.csvFormatsConverted).toBe(1);
    expect(result.csvFormatsSkipped).toBe(0);
    const rows = await db.csvFormats.toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toMatch(CUSTOM_ID);
    expect(rows[0]).not.toHaveProperty('builtinName');
    expect(rows[0]).toMatchObject({ definition: definition(), createdAt: 3, updatedAt: 4 });
  });

  test('組み込みにある名前の builtin: 行はそのまま復元する', async () => {
    const row = {
      id: 'builtin:smbc-card',
      builtinName: 'smbc-card',
      definition: structuredClone(BUILTIN_DEFINITIONS.get('smbc-card')!),
      createdAt: 1,
      updatedAt: 2,
    };

    const result = await restoreFromJson(withFormats([row]));

    expect(result.csvFormatsConverted).toBe(0);
    expect(await db.csvFormats.toArray()).toEqual([row]);
  });

  test('schemaVersion 2 と読めない定義は飛ばして数え、帳簿は復元する', async () => {
    await seedLocal();
    const payload = withFormats(
      [
        customRow(1, { definition: { ...definition(), schemaVersion: 2 } }),
        customRow(2, { definition: { ...definition(), accountCode: '' } }),
        customRow(3),
      ],
      [entryOf('restored')],
    );

    const result = await restoreFromJson(payload);

    expect(result.csvFormatsSkipped).toBe(2);
    expect(result.csvFormatsConverted).toBe(0);
    expect((await db.journalEntries.toArray()).map((e) => e.id)).toEqual(['restored']);
    expect((await db.csvFormats.toArray()).map((r) => r.id)).toEqual([customId(3)]);
  });

  test(`${MAX_CSV_FORMATS + 1} 行目以降はバックアップの順に飛ばして数える`, async () => {
    const rows = Array.from({ length: MAX_CSV_FORMATS + 5 }, (_, i) => customRow(i + 1));
    rows.splice(3, 0, customRow(9999, { definition: { ...definition(), schemaVersion: 2 } }));

    const result = await restoreFromJson(withFormats(rows));

    expect(result.csvFormatsSkipped).toBe(6);
    const ids = (await db.csvFormats.toArray()).map((r) => r.id);
    expect(ids).toHaveLength(MAX_CSV_FORMATS);
    expect(ids).toContain(customId(MAX_CSV_FORMATS));
    expect(ids).not.toContain(customId(MAX_CSV_FORMATS + 1));
  });

  test('行の余分な欄は書き込まず、定義の余分な欄があれば行ごと飛ばす', async () => {
    const payload = withFormats([
      customRow(1, { extra: 'x', note: { a: 1 } }),
      customRow(2, { definition: { ...definition(), extra: 'x' } }),
      customRow(3, {
        definition: { ...definition(), memo: { ...definition().memo, extra: 1 } },
      }),
    ]);

    const result = await restoreFromJson(payload);

    expect(result.csvFormatsSkipped).toBe(2);
    expect(await db.csvFormats.toArray()).toEqual([
      { id: customId(1), definition: definition(), createdAt: 1, updatedAt: 2 },
    ]);
  });
});

describe('同じ id の行', () => {
  function named(displayName: string): ParserDefinition {
    return { ...definition(), displayName };
  }

  test('custom- の id が重なれば後の行を残し、前の行を飛ばして数える', async () => {
    const payload = withFormats([
      customRow(1, { definition: named('前の行'), createdAt: 1, updatedAt: 2 }),
      customRow(1, { definition: named('後の行'), createdAt: 3, updatedAt: 4 }),
    ]);

    const result = await restoreFromJson(payload);

    expect(result.csvFormatsSkipped).toBe(1);
    expect(result.csvFormatsConverted).toBe(0);
    expect(await db.csvFormats.toArray()).toEqual([
      { id: customId(1), definition: named('後の行'), createdAt: 3, updatedAt: 4 },
    ]);
  });

  test('先頭の id が末尾でも重なるときは、最初の位置を保って後の行の中身を残し、上限を超えた末尾の id を飛ばす', async () => {
    const rows = [
      customRow(0, { definition: named('前の行'), updatedAt: 2 }),
      ...Array.from({ length: MAX_CSV_FORMATS }, (_, i) => customRow(i + 1)),
      customRow(0, { definition: named('後の行'), updatedAt: 9 }),
    ];

    const result = await restoreFromJson(withFormats(rows));

    expect(result.csvFormatsSkipped).toBe(2);
    const stored = await db.csvFormats.toArray();
    expect(stored).toHaveLength(MAX_CSV_FORMATS);
    expect(stored.find((r) => r.id === customId(0))).toEqual({
      id: customId(0),
      definition: named('後の行'),
      createdAt: 1,
      updatedAt: 9,
    });
    expect(stored.some((r) => r.id === customId(MAX_CSV_FORMATS))).toBe(false);
  });

  test('重なった id の行は最初の位置のまま、後の行の中身に置き換わる', () => {
    const { copy } = validateBackupPayloadWithReport(
      withFormats([
        customRow(1, { definition: named('1 前') }),
        customRow(2, { definition: named('2') }),
        customRow(1, { definition: named('1 後') }),
      ]),
    );
    const names = (copy.tables.csvFormats as CsvFormatRecord[]).map((r) => [
      r.id,
      r.definition.displayName,
    ]);
    expect(names).toEqual([
      [customId(1), '1 後'],
      [customId(2), '2'],
    ]);
  });

  test('組み込みに無い builtin: 行が重なれば自作の形式 1 件にし、移した 1 件と飛ばした 1 件を数える', async () => {
    const gone = (displayName: string, updatedAt: number) => ({
      id: 'builtin:not-a-parser',
      builtinName: 'not-a-parser',
      definition: named(displayName),
      createdAt: 1,
      updatedAt,
    });

    const result = await restoreFromJson(withFormats([gone('前の行', 2), gone('後の行', 3)]));

    expect(result.csvFormatsConverted).toBe(1);
    expect(result.csvFormatsSkipped).toBe(1);
    const rows = await db.csvFormats.toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toMatch(CUSTOM_ID);
    expect(rows[0]).not.toHaveProperty('builtinName');
    expect(rows[0]).toMatchObject({ definition: named('後の行'), createdAt: 1, updatedAt: 3 });
  });

  test('後の行が読めなければ前の行を残し、読めない行を飛ばして数える', async () => {
    const payload = withFormats([
      customRow(1, { definition: named('前の行') }),
      customRow(1, { definition: named('後の\u200b行') }),
    ]);

    const result = await restoreFromJson(payload);

    expect(result.csvFormatsSkipped).toBe(1);
    expect(await db.csvFormats.toArray()).toEqual([
      { id: customId(1), definition: named('前の行'), createdAt: 1, updatedAt: 2 },
    ]);
  });

  test(`${MAX_CSV_FORMATS} 件に同じ id の行を 5 件足しても上限の枠を使わない`, async () => {
    const rows = Array.from({ length: MAX_CSV_FORMATS }, (_, i) => customRow(i + 1));
    rows.splice(7, 0, ...Array.from({ length: 5 }, () => customRow(7)));

    const result = await restoreFromJson(withFormats(rows));

    expect(result.csvFormatsSkipped).toBe(5);
    const ids = (await db.csvFormats.toArray()).map((r) => r.id);
    expect(ids).toHaveLength(MAX_CSV_FORMATS);
    expect(new Set(ids)).toEqual(
      new Set(Array.from({ length: MAX_CSV_FORMATS }, (_, i) => customId(i + 1))),
    );
  });

  test('上限を超えて飛ばした組み込みに無い builtin: 行は、移した件数に数えない', async () => {
    const rows: Record<string, unknown>[] = Array.from({ length: MAX_CSV_FORMATS }, (_, i) =>
      customRow(i + 1),
    );
    rows.push({ ...customRow(0), id: 'builtin:not-a-parser', builtinName: 'not-a-parser' });

    const result = await restoreFromJson(withFormats(rows));

    expect(result.csvFormatsSkipped).toBe(1);
    expect(result.csvFormatsConverted).toBe(0);
    await expect(db.csvFormats.count()).resolves.toBe(MAX_CSV_FORMATS);
  });

  test.each([
    ['後の行', 1],
    ['前の行', 0],
  ])('同じ id の%sの形が崩れていれば、書き込む前にバックアップごと断る', async (_, broken) => {
    await seedLocal();
    const rows = [customRow(1), customRow(1)];
    rows[broken] = customRow(1, { createdAt: '1' });
    const payload = JSON.parse(
      JSON.stringify(withFormats(rows, [entryOf('restored')])),
    ) as BackupPayload;

    expect(() => validateBackupPayload(payload)).toThrow(BackupValidationError);
    await expect(restoreFromJson(payload)).rejects.toThrow(BackupValidationError);
    await expectLocalIntact();
  });
});

describe('件数の受け渡し', () => {
  test('validateBackupPayload は従来どおり複製を返す', () => {
    const payload = withFormats([customRow(1)], [entryOf('e1')]);

    const copy = validateBackupPayload(payload);

    expect(copy).not.toBe(payload);
    expect(copy).toEqual(validateBackupPayloadWithReport(payload).copy);
    expect(copy.tables.journalEntries).toEqual([entryOf('e1')]);
  });

  test('inspectBackupPayload は件数を返し、入力の payload は書き換えない', () => {
    const rows = [
      customRow(1, { definition: { ...definition(), schemaVersion: 2 } }),
      { ...customRow(2), id: 'builtin:gone', builtinName: 'gone' },
    ];
    const payload = withFormats(rows);
    const before = structuredClone(payload);

    const { csvFormats, copy } = inspectBackupPayload(payload);

    expect(csvFormats).toEqual({ skipped: 1, converted: 1 });
    expect(payload).toEqual(before);
    expect((copy.tables.csvFormats as { id: string }[])[0]!.id).toMatch(CUSTOM_ID);
  });

  test('帳簿データを選ばずに復元したときは 0 件と返す', async () => {
    await seedLocal();
    const payload = partial(
      ['books', 'business'],
      bookTables({
        csvFormats: [
          customRow(1, { definition: { ...definition(), schemaVersion: 2 } }),
          { ...customRow(2), id: 'builtin:gone', builtinName: 'gone' },
        ],
        settings: [{ key: 'customCsvFormatsEnabled', value: true, updatedAt: 1 }],
      }),
    );

    const result = await restoreFromPayload(payload, new Map(), new Set(['business']));

    expect(result.csvFormatsSkipped).toBe(0);
    expect(result.csvFormatsConverted).toBe(0);
    await expectLocalIntact();
    await expect(getSetting('customCsvFormatsEnabled')).resolves.toBe(true);
  });

  test('設定の値が真偽値でなければ断る', () => {
    const payload = partial(['business'], {
      settings: [{ key: 'customCsvFormatsEnabled', value: 'yes', updatedAt: 1 }],
    });

    expect(() => validateBackupPayload(payload)).toThrow(BackupValidationError);
  });
});
