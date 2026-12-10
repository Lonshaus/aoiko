import { parseCsv } from '../../lib/csv';
import { m } from '../../paraglide/messages';
import {
  applySign,
  buildRawRow,
  findHeaderRow,
  isDateLike,
  normalizeDate,
  stripComma,
} from '../_helpers';
import type { CsvParser, ParsedTransaction } from '../types';
import type { ColumnRef, ParserDefinition, Side } from './types';
// 列の位置は列名の完全一致（前後の空白も区別）で引く。利用者の文字列をキーにした素のオブジェクトは使わない。
function missingColumns(header: readonly string[], required: readonly string[]): string[] {
  return required.filter((name) => header.indexOf(name) < 0);
}

function headerMismatch(def: ParserDefinition, missing: readonly string[]): Error {
  return new Error(
    m.error_csv_header_mismatch({ name: def.displayName, columns: missing.join(', ') }),
  );
}

function shapeMismatch(def: ParserDefinition, detail: string): Error {
  return new Error(m.error_csv_shape_mismatch({ name: def.displayName, detail }));
}

interface Layout {
  names: string[];
  dataStart: number;
}
// null はヘッダー検査の前に空配列を返す場合（1 行目ヘッダーで 2 行未満、かつ 1 行に必須の列がそろっていないとき）
function resolveLayout(def: ParserDefinition, rows: string[][]): Layout | null {
  const header = def.header;
  if (header.mode === 'none') {
    return { names: header.columnNames, dataStart: 0 };
  }
  let headerIdx: number;
  if (header.mode === 'firstRow') {
    // 1 行だけでも必須の列がすべてあれば、データの無いヘッダーとして扱い、足りない列を知らせる
    const headerOnly =
      rows.length === 1 && missingColumns(rows[0] ?? [], header.requiredColumns).length === 0;
    if (rows.length < 2 && !headerOnly) {
      return null;
    }
    headerIdx = 0;
  } else {
    headerIdx = findHeaderRow(rows, header.requiredColumns);
    if (headerIdx < 0) {
      const missing = missingColumns(rows[0] ?? [], header.requiredColumns);
      if (missing.length > 0) {
        throw headerMismatch(def, missing);
      }
      return null;
    }
  }
  const names = rows[headerIdx] ?? [];
  const missing = missingColumns(names, header.requiredColumns);
  if (missing.length > 0) {
    throw headerMismatch(def, missing);
  }
  return { names, dataStart: headerIdx + 1 };
}

function columnIndex(names: readonly string[], ref: ColumnRef): number {
  if (typeof ref === 'number') {
    return Number.isInteger(ref) && ref >= 0 ? ref : -1;
  }
  return names.indexOf(ref);
}

function parseWithReport(
  def: ParserDefinition,
  text: string,
): { transactions: ParsedTransaction[]; missingColumns: string[] } {
  const rows = parseCsv(text);
  const layout = resolveLayout(def, rows);
  if (!layout) {
    return { transactions: [], missingColumns: [] };
  }
  const { names } = layout;
  const at = (ref: ColumnRef) => columnIndex(names, ref);
  const empty = new Set(def.emptyValues);
  const read = (row: readonly string[], i: number): string => {
    if (i < 0) {
      return '';
    }
    const t = (row[i] ?? '').trim();
    return empty.has(t) ? '' : t;
  };

  const dateIdx = at(def.date);
  const descIdx = def.description.map(at);
  const balanceIdx = def.balance === undefined ? -1 : at(def.balance);
  const memoParts = def.memo.parts.map((p) => ({
    idx: at(p.column),
    exclude: new Set(p.exclude),
    template: p.template,
  }));
  const amount = def.amount;
  const sources =
    amount.mode === 'signed'
      ? amount.sources.map((s) => ({ idx: at(s.column), side: s.defaultSide }))
      : [];
  const outIdx = amount.mode === 'split' ? at(amount.outColumn) : -1;
  const inIdx = amount.mode === 'split' ? at(amount.inColumn) : -1;
  const inOnlyWhen =
    amount.mode === 'split' && amount.inOnlyWhen
      ? { idx: at(amount.inOnlyWhen.column), keywords: amount.inOnlyWhen.containsAny }
      : null;
  const minColumns = def.header.mode === 'none' ? def.header.minColumns : 0;

  const readAmount = (row: readonly string[]): { amount: string; side: Side } | null => {
    if (amount.mode === 'signed') {
      for (const s of sources) {
        const v = read(row, s.idx);
        if (v) {
          return applySign(stripComma(v), s.side);
        }
      }
      return null;
    }
    const out = read(row, outIdx);
    const inn = read(row, inIdx);
    if (amount.precedence === 'exclusive') {
      if (out && !inn) {
        return { amount: stripComma(out), side: 'credit' };
      }
      if (inn && !out) {
        return { amount: stripComma(inn), side: 'debit' };
      }
      return null;
    }
    if (out) {
      return { amount: stripComma(out), side: 'credit' };
    }
    if (inn) {
      if (!inOnlyWhen) {
        return { amount: stripComma(inn), side: 'debit' };
      }
      const cond = read(row, inOnlyWhen.idx);
      if (inOnlyWhen.keywords.some((k) => cond.includes(k))) {
        return { amount: stripComma(inn), side: 'debit' };
      }
    }
    return null;
  };

  if (def.header.mode === 'none' && def.header.firstRowMustNotBeDate) {
    // ヘッダーの無い形式は位置で列を読むため、先頭が日付なら別形式の誤選択とみなす
    const first = rows.find((r) => r.some((c) => c.trim() !== ''));
    if (first && isDateLike(read(first, dateIdx))) {
      throw shapeMismatch(def, m.error_csv_detail_first_row_date());
    }
  }

  const result: ParsedTransaction[] = [];
  for (let i = layout.dataStart; i < rows.length; i++) {
    const row = rows[i]!;
    const dateRaw = read(row, dateIdx);
    if (def.rowFilter === 'dateLike' ? !isDateLike(dateRaw) : !dateRaw) {
      continue;
    }
    if (row.length < minColumns) {
      throw shapeMismatch(def, m.error_csv_detail_too_few_columns());
    }
    const parsed = readAmount(row);
    if (!parsed) {
      continue;
    }
    let description = '';
    for (const idx of descIdx) {
      const v = read(row, idx);
      if (v) {
        description = v;
        break;
      }
    }
    const memo: string[] = [];
    for (const p of memoParts) {
      const v = read(row, p.idx);
      if (v && !p.exclude.has(v)) {
        // String.replace の置換パターン（$& 等）を解釈させないため split / join で埋め込む
        memo.push(p.template === undefined ? v : p.template.split('{value}').join(v));
      }
    }
    const memoText = memo.join(def.memo.separator);
    const transaction: ParsedTransaction = {
      date: normalizeDate(dateRaw),
      description,
      amount: parsed.amount,
      side: parsed.side,
      rawRow: buildRawRow(names, row),
    };
    if (balanceIdx >= 0) {
      const b = read(row, balanceIdx);
      if (b) {
        transaction.balance = stripComma(b);
      }
    }
    if (memoText) {
      transaction.memo = memoText;
    }
    result.push(transaction);
  }
  return { transactions: result, missingColumns: missingNamedColumns(def, layout) };
}

export function parseWithDefinition(def: ParserDefinition, text: string): ParsedTransaction[] {
  return parseWithReport(def, text).transactions;
}

function amountRefs(amount: ParserDefinition['amount']): ColumnRef[] {
  if (amount.mode === 'signed') {
    return amount.sources.map((s) => s.column);
  }
  const refs = [amount.outColumn, amount.inColumn];
  if (amount.inOnlyWhen) {
    refs.push(amount.inOnlyWhen.column);
  }
  return refs;
}
// メモと残高は金額に関わらず、組み込みの形式でも CSV に無いことがあるので数えない
function missingNamedColumns(def: ParserDefinition, layout: Layout): string[] {
  if (def.header.mode === 'none') {
    return [];
  }
  const missing: string[] = [];
  for (const ref of [...def.description, ...amountRefs(def.amount)]) {
    if (typeof ref === 'string' && layout.names.indexOf(ref) < 0 && !missing.includes(ref)) {
      missing.push(ref);
    }
  }
  return missing;
}

export function definitionParser(name: string, def: ParserDefinition): CsvParser {
  return {
    name,
    displayName: def.displayName,
    accountCode: def.accountCode,
    encoding: def.encoding,
    parse: (text: string) => parseWithDefinition(def, text),
    parseWithReport: (text: string) => parseWithReport(def, text),
  };
}
