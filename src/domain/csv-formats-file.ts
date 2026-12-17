import type { DefinitionProblem, ParserDefinition } from '../parsers/_declarative/types';
import { validateParserDefinition } from '../parsers/_declarative/validate';
import type { Skeleton } from '../lib/confusables';
// CSV 形式の JSON ファイル（書き出し・読み込み）。読み込みは中身をすべて確かめてから、
// 1 件でも問題があれば何も受け付けない。
export const CSV_FORMATS_FILE_FORMAT = 'aoiko-csv-formats';
export const CSV_FORMATS_FILE_VERSION = 1;
export const CSV_FORMATS_FILE_MAX_BYTES = 1024 * 1024;
export const CSV_FORMATS_FILE_MAX_ENTRIES = 100;

const ENVELOPE_KEYS = ['format', 'version', 'formats'];
const ENTRY_KEYS = ['builtinName', 'definition'];
const BUILTIN_NAME = /^[a-z0-9-]+$/;

export interface CsvFormatsFileEntry {
  builtinName?: string;
  definition: ParserDefinition;
}

export type CsvFormatsFileProblem =
  | { code: 'too_large'; size: number }
  | { code: 'unreadable' }
  | { code: 'invalid_json' }
  | { code: 'invalid_envelope' }
  | { code: 'wrong_format' }
  | { code: 'wrong_version' }
  | { code: 'entry_count' }
  | { code: 'newer_entry_version'; index: number }
  | { code: 'invalid_entry'; index: number; problems: DefinitionProblem[] };

export type CsvFormatsFileResult =
  { ok: true; definitions: ParserDefinition[] } | { ok: false; problem: CsvFormatsFileProblem };

function isPlainObject(v: unknown): v is object {
  return (
    typeof v === 'object' &&
    v !== null &&
    !Array.isArray(v) &&
    Object.getPrototypeOf(v) === Object.prototype
  );
}
// 許可したキーの自前のデータ属性だけを読む。それ以外のキーや getter があれば null。
function readOwn(input: object, allowed: readonly string[]): Map<string, unknown> | null {
  const values = new Map<string, unknown>();
  for (const key of Reflect.ownKeys(input)) {
    if (typeof key !== 'string' || !allowed.includes(key)) {
      return null;
    }
    const d = Object.getOwnPropertyDescriptor(input, key);
    if (!d || !('value' in d)) {
      return null;
    }
    values.set(key, d.value);
  }
  return values;
}

function readEntries(input: unknown): unknown[] | null {
  if (!Array.isArray(input) || Object.getPrototypeOf(input) !== Array.prototype) {
    return null;
  }
  const out: unknown[] = [];
  for (let i = 0; i < input.length; i++) {
    const d = Object.getOwnPropertyDescriptor(input, i);
    if (!d || !('value' in d)) {
      return null;
    }
    out.push(d.value);
  }
  return out;
}

function entryProblem(index: number, path: string): CsvFormatsFileResult {
  return {
    ok: false,
    problem: { code: 'invalid_entry', index, problems: [{ path, code: 'invalid_value' }] },
  };
}

export function checkCsvFormatsFile(input: unknown): CsvFormatsFileResult {
  if (!isPlainObject(input)) {
    return { ok: false, problem: { code: 'invalid_envelope' } };
  }
  const envelope = readOwn(input, ENVELOPE_KEYS);
  if (envelope === null) {
    return { ok: false, problem: { code: 'invalid_envelope' } };
  }
  if (envelope.get('format') !== CSV_FORMATS_FILE_FORMAT) {
    return { ok: false, problem: { code: 'wrong_format' } };
  }
  if (envelope.get('version') !== CSV_FORMATS_FILE_VERSION) {
    return { ok: false, problem: { code: 'wrong_version' } };
  }
  const entries = readEntries(envelope.get('formats'));
  if (entries === null) {
    return { ok: false, problem: { code: 'invalid_envelope' } };
  }
  if (entries.length < 1 || entries.length > CSV_FORMATS_FILE_MAX_ENTRIES) {
    return { ok: false, problem: { code: 'entry_count' } };
  }
  const definitions: ParserDefinition[] = [];
  for (const [index, entry] of entries.entries()) {
    const fields = isPlainObject(entry) ? readOwn(entry, ENTRY_KEYS) : null;
    if (fields === null) {
      return entryProblem(index, '');
    }
    const builtinName = fields.get('builtinName');
    if (
      fields.has('builtinName') &&
      (typeof builtinName !== 'string' || !BUILTIN_NAME.test(builtinName))
    ) {
      return entryProblem(index, 'builtinName');
    }
    const checked = validateParserDefinition(fields.get('definition'));
    if (!checked.ok) {
      // 未知のキーより先に見る。新しいバージョンの定義は新しいキーを持っていることが多い
      if (
        checked.problems.some((p) => p.path === 'schemaVersion' && p.code === 'unsupported_version')
      ) {
        return { ok: false, problem: { code: 'newer_entry_version', index } };
      }
      return { ok: false, problem: { code: 'invalid_entry', index, problems: checked.problems } };
    }
    definitions.push(checked.definition);
  }
  return { ok: true, definitions };
}

export function parseCsvFormatsFile(text: string): CsvFormatsFileResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, problem: { code: 'invalid_json' } };
  }
  return checkCsvFormatsFile(parsed);
}
// 大きすぎるファイルは中身を読まずに断る。
export async function readCsvFormatsFile(file: Blob): Promise<CsvFormatsFileResult> {
  if (file.size > CSV_FORMATS_FILE_MAX_BYTES) {
    return { ok: false, problem: { code: 'too_large', size: file.size } };
  }
  let text: string;
  try {
    text = await file.text();
  } catch {
    return { ok: false, problem: { code: 'unreadable' } };
  }
  return parseCsvFormatsFile(text);
}

export function buildCsvFormatsFile(entries: readonly CsvFormatsFileEntry[]): string {
  return JSON.stringify(
    {
      format: CSV_FORMATS_FILE_FORMAT,
      version: CSV_FORMATS_FILE_VERSION,
      formats: entries.map((e) =>
        e.builtinName === undefined
          ? { definition: e.definition }
          : { builtinName: e.builtinName, definition: e.definition },
      ),
    },
    null,
    2,
  );
}
function collisionKey(name: string): string {
  return name
    .normalize('NFKC')
    .replace(/[\s\p{Default_Ignorable_Code_Point}]/gu, '')
    .toLowerCase();
}

interface NameKeys {
  key: string;
  skeleton: string | null;
  lowerSkeleton: string | null;
}
// 見た目で取り違えないよう、表示名は NFKC で揃え、空白と表示されない文字を除き、小文字にしてから比べる。
// skeleton があれば、似た形の別の文字（カ と 力、Latin の P と Cyrillic の Р 等）も同じとみなす。
// 小文字にしてからの skeleton と、そのままの skeleton の両方で比べる（I と l は大文字のままでないと重ならない）。
function nameKeys(name: string, skeleton: Skeleton | null): NameKeys {
  const strip = (s: string) => s.replace(/\s/gu, '');
  return {
    key: collisionKey(name),
    skeleton: skeleton === null ? null : strip(skeleton(name)),
    lowerSkeleton: skeleton === null ? null : strip(skeleton(name.toLowerCase())),
  };
}

function sameName(a: NameKeys, b: NameKeys): boolean {
  return (
    a.key === b.key ||
    (a.skeleton !== null && a.skeleton === b.skeleton) ||
    (a.lowerSkeleton !== null && a.lowerSkeleton === b.lowerSkeleton)
  );
}

export function collidesWithAny(
  displayName: string,
  names: Iterable<string>,
  skeleton: Skeleton | null,
): boolean {
  const target = nameKeys(displayName, skeleton);
  for (const name of names) {
    if (sameName(target, nameKeys(name, skeleton))) {
      return true;
    }
  }
  return false;
}

export function collidesWithBuiltin(
  displayName: string,
  builtinDisplayNames: Iterable<string>,
  skeleton: Skeleton | null,
): boolean {
  return collidesWithAny(displayName, builtinDisplayNames, skeleton);
}
// ファイルの各項目がすでにある名前と同じか、ファイル内の別の項目と同じ名前かを返す。
export function markDuplicateNames(
  names: readonly string[],
  existing: Iterable<string>,
  skeleton: Skeleton | null,
): boolean[] {
  const existingKeys = [...existing].map((name) => nameKeys(name, skeleton));
  const keys = names.map((name) => nameKeys(name, skeleton));
  return keys.map(
    (k, i) =>
      existingKeys.some((e) => sameName(k, e)) || keys.some((o, j) => j !== i && sameName(k, o)),
  );
}
