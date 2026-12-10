import { db } from '../db/db';
import type { CsvFormatRecord } from '../db/types';
import { newId } from '../lib/id';
import { BUILTIN_DEFINITIONS } from '../parsers';
import {
  BUILTIN_PREFIX,
  MAX_CSV_FORMATS,
  isWellFormedFormatRecord,
} from '../parsers/_declarative/record';
import type { DefinitionProblem, ParserDefinition } from '../parsers/_declarative/types';
import { DEFINITION_LIMITS, validateParserDefinition } from '../parsers/_declarative/validate';
import type { CsvFormatsFileEntry } from './csv-formats-file';
// CSV 形式の編集画面が使う保存操作。どの操作も検証を通した定義だけを書き、
// 行を増やす操作は件数の上限を同じトランザクションの中で確かめる。
export class CsvFormatInvalidError extends Error {
  constructor(readonly problems: DefinitionProblem[]) {
    super('CSV 形式の定義に問題があります');
    this.name = 'CsvFormatInvalidError';
  }
}

export class CsvFormatLimitError extends Error {
  constructor() {
    super(`CSV 形式は ${MAX_CSV_FORMATS} 件までです`);
    this.name = 'CsvFormatLimitError';
  }
}

export class CsvFormatNotFoundError extends Error {
  constructor() {
    super('CSV 形式が見つかりません');
    this.name = 'CsvFormatNotFoundError';
  }
}

function checked(input: unknown): ParserDefinition {
  const result = validateParserDefinition(input);
  if (!result.ok) {
    throw new CsvFormatInvalidError(result.problems);
  }
  return result.definition;
}

async function assertRoom(adding: number): Promise<void> {
  if ((await db.csvFormats.count()) + adding > MAX_CSV_FORMATS) {
    throw new CsvFormatLimitError();
  }
}

function newCustomId(): string {
  return `custom-${newId()}`;
}

function builtinId(name: string): string {
  return `${BUILTIN_PREFIX}${name}`;
}
// 保存のたびに updatedAt を必ず進める。取込の下書きはこの値の違いで形式の変更に気付く。
function rewritten(previous: CsvFormatRecord, definition: ParserDefinition): CsvFormatRecord {
  const row: CsvFormatRecord = {
    id: previous.id,
    definition,
    createdAt: previous.createdAt,
    updatedAt: Math.max(Date.now(), previous.updatedAt + 1),
  };
  if (previous.builtinName !== undefined) {
    row.builtinName = previous.builtinName;
  }
  return row;
}

async function readStored(id: string): Promise<CsvFormatRecord | null> {
  const row: unknown = await db.csvFormats.get(id);
  return isWellFormedFormatRecord(row) ? (row as CsvFormatRecord) : null;
}

export async function loadStoredDefinition(id: string): Promise<ParserDefinition | null> {
  const row = await readStored(id);
  if (row === null) {
    return null;
  }
  const result = validateParserDefinition(row.definition);
  return result.ok ? result.definition : null;
}

export async function createCustomFormat(input: unknown): Promise<string> {
  const definition = checked(input);
  return db.transaction('rw', db.csvFormats, async () => {
    await assertRoom(1);
    const now = Date.now();
    const id = newCustomId();
    await db.csvFormats.add({ id, definition, createdAt: now, updatedAt: now });
    return id;
  });
}
// 組み込みの形式を初めて保存すると 'builtin:<名前>' の行ができる。別のタブで先に保存されていれば上書きする。
export async function saveEditedBuiltin(name: string, input: unknown): Promise<string> {
  if (!BUILTIN_DEFINITIONS.has(name)) {
    throw new CsvFormatNotFoundError();
  }
  const definition = checked(input);
  const id = builtinId(name);
  return db.transaction('rw', db.csvFormats, async () => {
    const previous = await readStored(id);
    if (previous !== null) {
      await db.csvFormats.put(rewritten(previous, definition));
      return id;
    }
    // 読めない行が同じ id を占めているときは、その行を置き換えるだけで枠は増えない
    if ((await db.csvFormats.get(id)) === undefined) {
      await assertRoom(1);
    }
    const now = Date.now();
    await db.csvFormats.put({ id, builtinName: name, definition, createdAt: now, updatedAt: now });
    return id;
  });
}

export async function updateFormat(id: string, input: unknown): Promise<void> {
  const definition = checked(input);
  await db.transaction('rw', db.csvFormats, async () => {
    const previous = await readStored(id);
    if (previous === null) {
      throw new CsvFormatNotFoundError();
    }
    await db.csvFormats.put(rewritten(previous, definition));
  });
}
// 表示名の上限を超えないよう、元の名前を文字の途中で切らずに縮めてから接尾辞を付ける。
export function withCopySuffix(displayName: string, suffix: string): string {
  const room = DEFINITION_LIMITS.displayNameMax - suffix.length;
  let head = '';
  for (const ch of displayName) {
    if (head.length + ch.length > room) {
      break;
    }
    head += ch;
  }
  // 接尾辞が空白で始まっても空白が重ならないよう、縮めた名前の末尾の空白を除く
  return `${head.trimEnd()}${suffix}`;
}

export async function duplicateFormat(id: string, suffix: string): Promise<string> {
  return db.transaction('rw', db.csvFormats, async () => {
    const source = await loadStoredDefinition(id);
    if (source === null) {
      throw new CsvFormatNotFoundError();
    }
    const definition = checked({
      ...source,
      displayName: withCopySuffix(source.displayName, suffix),
    });
    await assertRoom(1);
    const now = Date.now();
    const newIdValue = newCustomId();
    await db.csvFormats.add({ id: newIdValue, definition, createdAt: now, updatedAt: now });
    return newIdValue;
  });
}
// 使えない行の id は文字列とは限らないので、型の付いていない表から消す。
export async function deleteFormat(id: IDBValidKey): Promise<void> {
  await db.table<unknown, IDBValidKey>('csvFormats').delete(id);
}

export async function restoreBuiltin(name: string): Promise<void> {
  await db.csvFormats.delete(builtinId(name));
}
// すべてを確かめてから、上限に収まるときだけまとめて足す。組み込みも既存の行も書き換えない。
export async function importFormats(inputs: readonly unknown[]): Promise<string[]> {
  const definitions = inputs.map((input) => checked(input));
  return db.transaction('rw', db.csvFormats, async () => {
    await assertRoom(definitions.length);
    const now = Date.now();
    const rows: CsvFormatRecord[] = definitions.map((definition) => ({
      id: newCustomId(),
      definition,
      createdAt: now,
      updatedAt: now,
    }));
    await db.csvFormats.bulkAdd(rows);
    return rows.map((r) => r.id);
  });
}
// 書き出すのは検証を通る保存済みの行だけ。builtinName は 'builtin:' の行にだけ付ける。
export async function listExportEntries(id?: string): Promise<CsvFormatsFileEntry[]> {
  const rows: unknown[] =
    id === undefined ? await db.csvFormats.toArray() : [await db.csvFormats.get(id)];
  const entries: CsvFormatsFileEntry[] = [];
  for (const row of rows) {
    if (!isWellFormedFormatRecord(row)) {
      continue;
    }
    const result = validateParserDefinition(row.definition);
    if (!result.ok) {
      continue;
    }
    entries.push(
      row.builtinName === undefined
        ? { definition: result.definition }
        : { builtinName: row.builtinName, definition: result.definition },
    );
  }
  return entries;
}
