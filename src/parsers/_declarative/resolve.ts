import { cmp } from 'dexie';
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
// 手で書き換えられた行は id が文字列とは限らない。IndexedDB の主キーとして有効なものはすべて削除できるよう残す。
export interface UnusableRow {
  id: IDBValidKey;
  name: string | null;
}

const NAME_MAX = 40;
const KEY_MAX_DEPTH = 1000;
// 主キーにできない値（undefined・真偽値・普通のオブジェクトなど）は cmp が NaN を返す。
// NaN と無効な日付は cmp が 0 を返すので、配列の中も含めて別に除く。
// IndexedDB の鍵への変換と同じく、同じ配列が 2 回現れる鍵は認めない。深すぎる配列は保存できないため、再帰せずに深さで打ち切る。
function isValidKey(id: unknown): id is IDBValidKey {
  const seen = new Set<unknown[]>();
  const stack: { value: unknown; depth: number }[] = [{ value: id, depth: 0 }];
  for (let item = stack.pop(); item !== undefined; item = stack.pop()) {
    const { value, depth } = item;
    if (typeof value === 'number') {
      if (Number.isNaN(value)) {
        return false;
      }
    } else if (value instanceof Date) {
      if (Number.isNaN(value.getTime())) {
        return false;
      }
    } else if (Array.isArray(value)) {
      if (seen.has(value) || depth >= KEY_MAX_DEPTH) {
        return false;
      }
      seen.add(value);
      for (let i = 0; i < value.length; i++) {
        if (!(i in value)) {
          return false;
        }
        stack.push({ value: value[i], depth: depth + 1 });
      }
    } else if (cmp(value, value) !== 0) {
      return false;
    }
  }
  return true;
}
// 画面に出す名前は、見えない文字や制御文字を置き換え、長いものは先頭だけにする
function readableName(input: unknown): string | null {
  if (typeof input !== 'string' || input === '') {
    return null;
  }
  const chars = Array.from(
    input.slice(0, NAME_MAX * 2 + 1).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, '\uFFFD'),
  );
  return chars.length > NAME_MAX ? `${chars.slice(0, NAME_MAX).join('')}…` : chars.join('');
}
// 形が正しくない、または定義が検証を通らない行。取込には使われないが、件数の上限には数えられる。
export function unusableRows(rows: readonly unknown[]): UnusableRow[] {
  const out: UnusableRow[] = [];
  for (const row of rows) {
    if (isWellFormedFormatRecord(row) && validateParserDefinition(row.definition).ok) {
      continue;
    }
    const id = typeof row === 'object' && row !== null ? (row as { id?: unknown }).id : undefined;
    if (!isValidKey(id)) {
      continue;
    }
    const definition = (row as { definition?: unknown }).definition;
    const name =
      typeof definition === 'object' && definition !== null
        ? readableName((definition as { displayName?: unknown }).displayName)
        : null;
    out.push({ id, name });
  }
  return out.sort((a, b) => cmp(a.id, b.id));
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
