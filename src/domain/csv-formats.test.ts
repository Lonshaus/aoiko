import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { db } from '../db/db';
import type { CsvFormatRecord } from '../db/types';
import { setSetting } from '../lib/settings';
import { BUILTIN_DEFINITIONS } from '../parsers';
import { MAX_CSV_FORMATS } from '../parsers/_declarative/record';
import { fingerprintOf, sameFingerprint } from '../parsers/_declarative/resolve';
import type { ParserDefinition } from '../parsers/_declarative/types';
import { DEFINITION_LIMITS, validateParserDefinition } from '../parsers/_declarative/validate';
import { createCsvFormatsStore, type CsvFormatsStore } from '../stores/csv-formats.svelte';
import {
  CsvFormatInvalidError,
  CsvFormatLimitError,
  CsvFormatNotFoundError,
  createCustomFormat,
  deleteFormat,
  duplicateFormat,
  importFormats,
  listExportEntries,
  loadStoredDefinition,
  restoreBuiltin,
  saveEditedBuiltin,
  updateFormat,
  withCopySuffix,
} from './csv-formats';
import { buildCsvFormatsFile, parseCsvFormatsFile } from './csv-formats-file';

const CUSTOM_ID = 'custom-00000000-0000-4000-8000-000000000001';
const ORPHAN_ID = 'builtin:old-bank';
const CUSTOM_ID_PATTERN = /^custom-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SUFFIX = '（コピー）';

function paypay(): ParserDefinition {
  return structuredClone(BUILTIN_DEFINITIONS.get('paypay')!);
}

function named(displayName: string): ParserDefinition {
  return { ...paypay(), displayName };
}

function row(id: string, definition: unknown, updatedAt = 10): CsvFormatRecord {
  const r = { id, definition, createdAt: 3, updatedAt } as CsvFormatRecord;
  if (id.startsWith('builtin:')) {
    r.builtinName = id.slice('builtin:'.length);
  }
  return r;
}

async function fill(count: number): Promise<void> {
  const rows: CsvFormatRecord[] = [];
  for (let i = 0; i < count; i++) {
    const hex = i.toString(16).padStart(12, '0');
    rows.push(row(`custom-00000000-0000-4000-8000-${hex}`, named(`F${i}`)));
  }
  await db.csvFormats.bulkAdd(rows);
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor タイムアウト');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

let store: CsvFormatsStore | undefined;

beforeEach(async () => {
  await db.delete();
  await db.open();
});

afterEach(async () => {
  store?.dispose();
  store = undefined;
  vi.restoreAllMocks();
  await db.delete();
});

describe('検証を通した定義だけを書く', () => {
  test('作成：入力と参照を共有しない検証済みの定義が入る', async () => {
    const input = named('自作');
    const id = await createCustomFormat(input);
    expect(id).toMatch(CUSTOM_ID_PATTERN);
    const stored = (await db.csvFormats.get(id))!;
    expect(stored.definition).toEqual(input);
    expect(stored.definition).not.toBe(input);
    expect(stored.definition.header).not.toBe(input.header);
    expect(stored.builtinName).toBeUndefined();
    expect(stored.createdAt).toBe(stored.updatedAt);
  });

  test('作成・組み込みの保存・取込は、余分なキーや不正な値があれば何も書かない', async () => {
    const extra = { ...named('余分'), script: 'alert(1)' };
    await expect(createCustomFormat(extra)).rejects.toBeInstanceOf(CsvFormatInvalidError);
    await expect(saveEditedBuiltin('paypay', { ...paypay(), displayName: '' })).rejects.toThrow(
      CsvFormatInvalidError,
    );
    await expect(importFormats([named('良い'), extra])).rejects.toThrow(CsvFormatInvalidError);
    expect(await db.csvFormats.count()).toBe(0);
  });

  test('組み込みの初回保存は builtin: の行を作り、組み込みでない名前は断る', async () => {
    const id = await saveEditedBuiltin('paypay', named('PayPay 改'));
    expect(id).toBe('builtin:paypay');
    const stored = (await db.csvFormats.get(id))!;
    expect(stored.builtinName).toBe('paypay');
    expect(stored.definition).toEqual(named('PayPay 改'));
    await expect(saveEditedBuiltin('not-a-parser', named('x'))).rejects.toBeInstanceOf(
      CsvFormatNotFoundError,
    );
  });

  test('複製：新しい custom- 行に表示名だけ変えた定義が入る', async () => {
    await db.csvFormats.add(row(CUSTOM_ID, named('自作')));
    const id = await duplicateFormat(CUSTOM_ID, SUFFIX);
    expect(id).toMatch(CUSTOM_ID_PATTERN);
    expect(id).not.toBe(CUSTOM_ID);
    expect((await db.csvFormats.get(id))!.definition).toEqual(named(`自作${SUFFIX}`));
    expect((await db.csvFormats.get(CUSTOM_ID))!.definition).toEqual(named('自作'));
  });

  test('複製：上限いっぱいの表示名でも上限に収まる', async () => {
    const full = 'あ'.repeat(DEFINITION_LIMITS.displayNameMax);
    await db.csvFormats.add(row(CUSTOM_ID, named(full)));
    const id = await duplicateFormat(CUSTOM_ID, SUFFIX);
    const name = (await db.csvFormats.get(id))!.definition.displayName;
    expect(name.length).toBe(DEFINITION_LIMITS.displayNameMax);
    expect(name.endsWith(SUFFIX)).toBe(true);
  });

  test('接尾辞を付けるときにサロゲートペアを途中で切らない', () => {
    const name = `${'a'.repeat(DEFINITION_LIMITS.displayNameMax - SUFFIX.length - 1)}😀`;
    expect(withCopySuffix(name, SUFFIX)).toBe(
      `${'a'.repeat(DEFINITION_LIMITS.displayNameMax - SUFFIX.length - 1)}${SUFFIX}`,
    );
  });

  test.each([
    ['空白', ' '],
    ['全角空白', '\u3000'],
  ])('複製：縮めた名前が%sで終わっても、空白で始まる接尾辞と重ねない', async (_, space) => {
    const enSuffix = ' (copy)';
    const room = DEFINITION_LIMITS.displayNameMax - enSuffix.length;
    const full = `${'a'.repeat(room - 1)}${space}${'b'.repeat(DEFINITION_LIMITS.displayNameMax - room)}`;
    expect(full.length).toBe(DEFINITION_LIMITS.displayNameMax);
    expect(full[room - 1]).toBe(space);
    await db.csvFormats.add(row(CUSTOM_ID, named(full)));
    const id = await duplicateFormat(CUSTOM_ID, enSuffix);
    expect(id).toMatch(CUSTOM_ID_PATTERN);
    const name = (await db.csvFormats.get(id))!.definition.displayName;
    expect(name).toBe(`${'a'.repeat(room - 1)}${enSuffix}`);
    expect(name).not.toMatch(/\s\s/u);
    expect(validateParserDefinition(named(name)).ok).toBe(true);
  });

  test('削除と組み込みへの戻し', async () => {
    await db.csvFormats.bulkAdd([
      row(CUSTOM_ID, named('自作')),
      row('builtin:paypay', named('PayPay 改')),
    ]);
    await deleteFormat(CUSTOM_ID);
    await restoreBuiltin('paypay');
    expect(await db.csvFormats.count()).toBe(0);
  });

  test('id が文字列でない行も、その id で削除できる', async () => {
    const date = new Date(5);
    await db
      .table('csvFormats')
      .bulkAdd([
        { id: 7, definition: {}, createdAt: 1, updatedAt: 1 },
        { id: date, definition: {}, createdAt: 1, updatedAt: 1 },
        { id: ['x', 2], definition: {}, createdAt: 1, updatedAt: 1 },
        { ...row(CUSTOM_ID, named('自作')) },
      ]);
    await deleteFormat(7);
    await deleteFormat(date);
    await deleteFormat(['x', 2]);
    expect((await db.csvFormats.toArray()).map((r) => r.id)).toEqual([CUSTOM_ID]);
  });

  test('保存済みの定義は検証を通したものだけを読み、通らなければ null', async () => {
    await db.csvFormats.bulkAdd([
      row(CUSTOM_ID, named('自作')),
      row('custom-00000000-0000-4000-8000-000000000002', { ...named('壊れ'), extra: 1 }),
    ]);
    expect(await loadStoredDefinition(CUSTOM_ID)).toEqual(named('自作'));
    expect(await loadStoredDefinition('custom-00000000-0000-4000-8000-000000000002')).toBeNull();
    expect(await loadStoredDefinition('custom-00000000-0000-4000-8000-000000000003')).toBeNull();
  });
});

describe('更新はその場で書き換え、updatedAt を必ず進める', () => {
  const cases = [
    { label: '自作の行', id: CUSTOM_ID, name: CUSTOM_ID },
    { label: '保存済みの builtin: 行', id: 'builtin:paypay', name: 'paypay' },
    { label: '組み込みに無い builtin: 行', id: ORPHAN_ID, name: 'old-bank' },
  ];
  for (const c of cases) {
    test(`${c.label}：id・builtinName・createdAt は保ち、指紋が変わる`, async () => {
      await setSetting('customCsvFormatsEnabled', true);
      await db.csvFormats.add(row(c.id, named('前'), 10));
      store = createCsvFormatsStore();
      await store.whenReady();
      await waitFor(() => store!.find(c.name)?.updatedAt === 10);
      const before = fingerprintOf(store.find(c.name)!, store.enabled);
      const previous = (await db.csvFormats.get(c.id))!;

      await updateFormat(c.id, named('後'));
      const after = (await db.csvFormats.get(c.id))!;
      expect(after.id).toBe(previous.id);
      expect(after.builtinName).toBe(previous.builtinName);
      expect(after.createdAt).toBe(previous.createdAt);
      expect(after.updatedAt).toBeGreaterThan(previous.updatedAt);
      expect(after.definition).toEqual(named('後'));
      expect(await db.csvFormats.count()).toBe(1);
      await waitFor(() => store!.find(c.name)?.updatedAt === after.updatedAt);
      expect(sameFingerprint(before, fingerprintOf(store.find(c.name)!, store.enabled))).toBe(
        false,
      );
    });

    test(`${c.label}：時計が前回の updatedAt と同じでも進む`, async () => {
      const now = Date.now();
      await db.csvFormats.add(row(c.id, named('前'), now));
      vi.spyOn(Date, 'now').mockReturnValue(now);
      await updateFormat(c.id, named('後'));
      expect((await db.csvFormats.get(c.id))!.updatedAt).toBe(now + 1);
    });
  }

  test('組み込みを 2 回目に保存すると同じ行を更新する', async () => {
    await saveEditedBuiltin('paypay', named('1 回目'));
    const first = (await db.csvFormats.get('builtin:paypay'))!;
    vi.spyOn(Date, 'now').mockReturnValue(first.updatedAt);
    await saveEditedBuiltin('paypay', named('2 回目'));
    const second = (await db.csvFormats.get('builtin:paypay'))!;
    expect(second.createdAt).toBe(first.createdAt);
    expect(second.updatedAt).toBe(first.updatedAt + 1);
    expect(second.definition.displayName).toBe('2 回目');
    expect(await db.csvFormats.count()).toBe(1);
  });

  test('無い行の更新は断る', async () => {
    await expect(updateFormat(CUSTOM_ID, named('x'))).rejects.toBeInstanceOf(
      CsvFormatNotFoundError,
    );
    expect(await db.csvFormats.count()).toBe(0);
  });
});

describe(`件数の上限（${MAX_CSV_FORMATS} 件）`, () => {
  test('作成・組み込みの初回保存・複製は上限で断り、何も足さない', async () => {
    await fill(MAX_CSV_FORMATS);
    await expect(createCustomFormat(named('x'))).rejects.toBeInstanceOf(CsvFormatLimitError);
    await expect(saveEditedBuiltin('paypay', named('x'))).rejects.toBeInstanceOf(
      CsvFormatLimitError,
    );
    await expect(
      duplicateFormat('custom-00000000-0000-4000-8000-000000000000', SUFFIX),
    ).rejects.toBeInstanceOf(CsvFormatLimitError);
    expect(await db.csvFormats.count()).toBe(MAX_CSV_FORMATS);
  });

  test('同じ id の読めない行が枠を使っているときは、組み込みの初回保存がその行を置き換える', async () => {
    await fill(MAX_CSV_FORMATS - 1);
    await db.csvFormats.put({
      ...row('builtin:paypay', paypay()),
      createdAt: 'x',
    } as unknown as CsvFormatRecord);
    expect(await db.csvFormats.count()).toBe(MAX_CSV_FORMATS);

    await expect(saveEditedBuiltin('paypay', named('PayPay 改'))).resolves.toBe('builtin:paypay');

    expect(await db.csvFormats.count()).toBe(MAX_CSV_FORMATS);
    const saved = await db.csvFormats.get('builtin:paypay');
    expect(saved).toMatchObject({ builtinName: 'paypay', definition: named('PayPay 改') });
    expect(typeof saved?.createdAt).toBe('number');
  });

  test('読めない行が別の id なら、上限は従来どおり断る', async () => {
    await fill(MAX_CSV_FORMATS - 1);
    await db.csvFormats.put({ id: 'builtin:smbc', definition: 'x' } as unknown as CsvFormatRecord);

    await expect(saveEditedBuiltin('paypay', named('x'))).rejects.toBeInstanceOf(
      CsvFormatLimitError,
    );
  });

  test('上限の 1 件手前なら足せる', async () => {
    await fill(MAX_CSV_FORMATS - 1);
    await createCustomFormat(named('x'));
    expect(await db.csvFormats.count()).toBe(MAX_CSV_FORMATS);
  });

  test('取込は全件が収まるときだけ足し、溢れるなら 1 件も足さない', async () => {
    await fill(MAX_CSV_FORMATS - 2);
    await expect(importFormats([named('a'), named('b'), named('c')])).rejects.toBeInstanceOf(
      CsvFormatLimitError,
    );
    expect(await db.csvFormats.count()).toBe(MAX_CSV_FORMATS - 2);
    await importFormats([named('a'), named('b')]);
    expect(await db.csvFormats.count()).toBe(MAX_CSV_FORMATS);
  });

  test('上限に達していても既存の行の更新はできる', async () => {
    await fill(MAX_CSV_FORMATS);
    await updateFormat('custom-00000000-0000-4000-8000-000000000000', named('更新'));
    expect(await db.csvFormats.count()).toBe(MAX_CSV_FORMATS);
  });
});

describe('JSON の書き出しと取込', () => {
  test('書き出しは検証を通る保存済みの行だけで、builtinName は builtin: の行にだけ付く', async () => {
    await db.csvFormats.bulkAdd([
      row(CUSTOM_ID, named('自作')),
      row('builtin:paypay', named('PayPay 改')),
      row(ORPHAN_ID, named('旧銀行')),
      row('custom-00000000-0000-4000-8000-000000000002', { ...named('壊れ'), extra: 1 }),
      { id: 'bad id', definition: named('形が違う'), createdAt: 1, updatedAt: 1 },
    ]);
    const entries = await listExportEntries();
    expect(entries).toEqual([
      { builtinName: 'old-bank', definition: named('旧銀行') },
      { builtinName: 'paypay', definition: named('PayPay 改') },
      { definition: named('自作') },
    ]);
    expect(await listExportEntries(CUSTOM_ID)).toEqual([{ definition: named('自作') }]);
    expect(await listExportEntries('custom-00000000-0000-4000-8000-000000000002')).toEqual([]);
  });

  test('書き出したファイルを読み込むと同じ定義が自作の形式として増える', async () => {
    await db.csvFormats.bulkAdd([
      row(CUSTOM_ID, named('自作')),
      row('builtin:paypay', named('PayPay 改')),
    ]);
    const text = buildCsvFormatsFile(await listExportEntries());
    const parsed = parseCsvFormatsFile(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) {
      return;
    }
    const before = await db.csvFormats.toArray();
    const ids = await importFormats(parsed.definitions);
    expect(ids).toHaveLength(2);
    for (const id of ids) {
      expect(id).toMatch(CUSTOM_ID_PATTERN);
      expect((await db.csvFormats.get(id))!.builtinName).toBeUndefined();
    }
    const added = await Promise.all(ids.map(async (id) => (await db.csvFormats.get(id))!));
    expect(added.map((r) => r.definition)).toEqual(parsed.definitions);
    expect(parsed.definitions).toEqual([named('PayPay 改'), named('自作')]);
    for (const old of before) {
      expect(await db.csvFormats.get(old.id)).toEqual(old);
    }
  });

  test('builtinName 付きや既存と同じ定義の取込でも、新しい自作の行を足すだけ', async () => {
    await db.csvFormats.bulkAdd([
      row(CUSTOM_ID, named('自作')),
      row('builtin:paypay', named('PayPay 改')),
    ]);
    const before = await db.csvFormats.toArray();
    const text = JSON.stringify({
      format: 'aoiko-csv-formats',
      version: 1,
      formats: [{ builtinName: 'paypay', definition: paypay() }, { definition: named('自作') }],
    });
    const parsed = parseCsvFormatsFile(text);
    if (!parsed.ok) {
      throw new Error('読み込めない');
    }
    const ids = await importFormats(parsed.definitions);
    expect(await db.csvFormats.count()).toBe(4);
    for (const old of before) {
      expect(await db.csvFormats.get(old.id)).toEqual(old);
    }
    for (const id of ids) {
      expect(id).toMatch(CUSTOM_ID_PATTERN);
    }
    expect(BUILTIN_DEFINITIONS.get('paypay')).toEqual(paypay());
  });
});
