import type { CsvParser } from '../types';
import { definitionParser } from './engine';
import { BUILTIN_PREFIX, isWellFormedFormatRecord, type WellFormedFormatRecord } from './record';
import type { ParserDefinition } from './types';
import { validateParserDefinition } from './validate';

export type FormatOrigin = 'builtin' | 'edited' | 'custom';

export interface ResolvedFormat {
  parser: CsvParser;
  origin: FormatOrigin;
  recordId: string | null;
  updatedAt: number;
}
// 行を読み込んだときの形式。どれか 1 つでも変われば、その行は書き込まない。
export interface FormatFingerprint {
  name: string;
  origin: FormatOrigin;
  recordId: string | null;
  updatedAt: number;
  accountCode: string;
  enabled: boolean;
}
// 銀行 → カード → 電子マネーの順（src/parsers/index.ts の KIND_ORDER と同じ値）。
// 利用者が決めた科目コードで引くので、普通のオブジェクトではなく Map を使う。
const KIND_ORDER: ReadonlyMap<string, number> = new Map([
  ['1110', 0],
  ['1120', 0],
  ['1130', 0],
  ['1140', 0],
  ['2120', 1],
]);

function compareText(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  return a > b ? 1 : 0;
}

function compareFormats(a: ResolvedFormat, b: ResolvedFormat): number {
  const ka = KIND_ORDER.get(a.parser.accountCode) ?? 9;
  const kb = KIND_ORDER.get(b.parser.accountCode) ?? 9;
  if (ka !== kb) {
    return ka - kb;
  }
  const byDisplayName = a.parser.displayName.localeCompare(b.parser.displayName, 'ja');
  if (byDisplayName !== 0) {
    return byDisplayName;
  }
  return compareText(a.parser.name, b.parser.name);
}

function runtimeName(row: WellFormedFormatRecord): string {
  return row.builtinName ?? row.id;
}
// 形が正しく定義も通る行を id の昇順で返す。定義は検証が作り直したものに差し替える。
function usableRows(
  rows: readonly unknown[],
): { row: WellFormedFormatRecord; definition: ParserDefinition }[] {
  const usable: { row: WellFormedFormatRecord; definition: ParserDefinition }[] = [];
  for (const row of rows) {
    if (!isWellFormedFormatRecord(row)) {
      continue;
    }
    const checked = validateParserDefinition(row.definition);
    if (checked.ok) {
      usable.push({ row, definition: checked.definition });
    }
  }
  return usable.sort((a, b) => compareText(a.row.id, b.row.id));
}

export function resolveFormats(
  builtins: ReadonlyMap<string, ParserDefinition>,
  rows: readonly unknown[],
  enabled: boolean,
): ResolvedFormat[] {
  const byName = new Map<string, ResolvedFormat>();
  for (const [name, definition] of builtins) {
    byName.set(name, {
      parser: definitionParser(name, definition),
      origin: 'builtin',
      recordId: null,
      updatedAt: 0,
    });
  }
  if (enabled) {
    const fromRows = new Set<string>();
    for (const { row, definition } of usableRows(rows)) {
      const name = runtimeName(row);
      const editsBuiltin = row.builtinName !== undefined && builtins.has(row.builtinName);
      // 同じ名前の 2 件目は捨てる。組み込みを置き換えられるのはその builtin: 行だけ。
      if (fromRows.has(name) || (!editsBuiltin && byName.has(name))) {
        continue;
      }
      fromRows.add(name);
      byName.set(name, {
        parser: definitionParser(name, definition),
        origin: editsBuiltin ? 'edited' : 'custom',
        recordId: row.id,
        updatedAt: row.updatedAt,
      });
    }
  }
  return [...byName.values()].sort(compareFormats);
}

export function fingerprintOf(format: ResolvedFormat, enabled: boolean): FormatFingerprint {
  return {
    name: format.parser.name,
    origin: format.origin,
    recordId: format.recordId,
    updatedAt: format.updatedAt,
    accountCode: format.parser.accountCode,
    enabled,
  };
}

export function sameFingerprint(a: FormatFingerprint, b: FormatFingerprint): boolean {
  return (
    a.name === b.name &&
    a.origin === b.origin &&
    a.recordId === b.recordId &&
    a.updatedAt === b.updatedAt &&
    a.accountCode === b.accountCode &&
    a.enabled === b.enabled
  );
}
/**
 * 取込の書き込み直前に、記録した形式が今の DB でもそのままかを確かめる。組み込みの定義は
 * 実行中に変わらないので、見るのは設定と csvFormats 表だけ。名前の決まり方は resolveFormats
 * と同じ（id の昇順で最初に通った行）。
 */
export function isFingerprintCurrent(
  expected: FormatFingerprint,
  enabledNow: boolean,
  rows: readonly unknown[],
): boolean {
  if (enabledNow !== expected.enabled) {
    return false;
  }
  if (expected.origin === 'builtin') {
    if (expected.recordId !== null || expected.updatedAt !== 0) {
      return false;
    }
    if (!enabledNow) {
      return true;
    }
    const builtinId = `${BUILTIN_PREFIX}${expected.name}`;
    return !usableRows(rows).some(({ row }) => row.id === builtinId);
  }
  if (!enabledNow || expected.recordId === null) {
    return false;
  }
  const winner = usableRows(rows).find(({ row }) => runtimeName(row) === expected.name);
  return (
    winner !== undefined &&
    winner.row.id === expected.recordId &&
    winner.row.updatedAt === expected.updatedAt &&
    winner.definition.accountCode === expected.accountCode
  );
}
