import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { db } from '../db/db';
import type { CsvFormatRecord, ParserRule } from '../db/types';
import { buildPayload, type BackupPayload } from '../backup';
import { DISPLAY_UNSAFE_CHARS, hasUnsafeChars } from '../lib/unsafe-chars';
import { BUILTIN_DEFINITIONS } from '../parsers';
import { validateParserDefinition } from '../parsers/_declarative/validate';
import type { ParserDefinition } from '../parsers/_declarative/types';
import { buildCsvFormatsFile, parseCsvFormatsFile } from './csv-formats-file';
import { restoreFromJson } from './restore';
// 表示用の文字の集合（DISPLAY_UNSAFE_CHARS）を足しても、保存済みのルールと CSV 形式の扱いは変わらないこと。
const ALM = '\u061c';

async function backupAndRestore(): Promise<Awaited<ReturnType<typeof restoreFromJson>>> {
  const payload = JSON.parse(JSON.stringify(await buildPayload())) as BackupPayload;
  await db.delete();
  await db.open();
  return restoreFromJson(payload);
}

beforeEach(async () => {
  await db.delete();
  await db.open();
});

afterEach(async () => {
  await db.delete();
});

describe('向きの記号を含む正規表現のルール', () => {
  test('正しくない正規表現でも、バックアップから従来どおりそのまま復元する', async () => {
    const rule: ParserRule = {
      id: 'rlo',
      matchType: 'regex',
      pattern: '\u202e(abc',
      accountCode: '5150',
      priority: 10,
      hitCount: 0,
    };
    await db.parserRules.add(rule);
    await backupAndRestore();
    expect(await db.parserRules.toArray()).toEqual([rule]);
  });
});

describe('U+061C を含む CSV 形式', () => {
  function definition(): ParserDefinition {
    const base = structuredClone(BUILTIN_DEFINITIONS.get('paypay')!);
    return {
      ...base,
      displayName: 'アラビア文字の記号入り',
      emptyValues: ['-', `${ALM}-`],
      memo: {
        ...base.memo,
        parts: [{ column: '取引方法', exclude: [ALM], template: `{value}${ALM}` }],
      },
    };
  }

  test('U+061C は表示用の集合にだけ入り、形式の検証は通る', () => {
    expect(hasUnsafeChars(ALM)).toBe(false);
    expect(new RegExp(DISPLAY_UNSAFE_CHARS.source, 'u').test(ALM)).toBe(true);
    const result = validateParserDefinition(definition());
    expect(result.ok).toBe(true);
  });

  test('書き出した JSON に U+061C が含まれ、読み直しても同じ定義になる', () => {
    const text = buildCsvFormatsFile([{ definition: definition() }]);
    expect(text).toContain(ALM);
    const parsed = parseCsvFormatsFile(text);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.definitions).toEqual([definition()]);
    }
  });

  test('バックアップから復元しても読み飛ばされない', async () => {
    const record: CsvFormatRecord = {
      id: 'custom-00000000-0000-4000-8000-000000000061',
      definition: definition(),
      createdAt: 1,
      updatedAt: 2,
    };
    await db.csvFormats.add(record);
    const result = await backupAndRestore();
    expect(result.csvFormatsSkipped).toBe(0);
    expect(await db.csvFormats.toArray()).toEqual([record]);
  });
});
