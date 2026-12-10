import type { ParserEncoding } from '../../parsers/types';
import type { ColumnRef, ParserDefinition, Side } from '../../parsers/_declarative/types';
// 編集フォームの入力値。途中の値（空欄・数字でない列番号など）も持てるよう、列の指定はすべて文字列で持ち、
// 保存や検証の直前に定義の形へ組み直す。合否は validateParserDefinition が決める。
export type HeaderMode = 'firstRow' | 'search' | 'none';

export interface FormSource {
  column: string;
  defaultSide: Side;
}

export interface FormMemoPart {
  column: string;
  exclude: string[];
  template: string;
}

type RefKind = 'name' | 'index';
interface ClearedRef {
  text: string;
  kind: RefKind;
  list?: string[];
}
// 読み替えで空になった列の指定。ヘッダーの有無を元に戻したときに復元する（定義には含めない）
export type ClearedRefs = Record<string, ClearedRef>;
// 行を持つ欄（金額の列・メモ）は、行の増減や並べ替えに付いていけるよう行そのものに結び付ける
const clearedRowRefs = new WeakMap<object, ClearedRef>();

export interface FormModel {
  displayName: string;
  accountCode: string;
  encoding: ParserEncoding;
  headerMode: HeaderMode;
  requiredColumns: string[];
  columnNames: string[];
  minColumns: string;
  firstRowMustNotBeDate: boolean;
  emptyValues: string[];
  date: string;
  rowFilter: 'dateNotEmpty' | 'dateLike';
  description: string[];
  amountMode: 'signed' | 'split';
  sources: FormSource[];
  outColumn: string;
  inColumn: string;
  precedence: 'exclusive' | 'outFirst';
  inOnlyWhenEnabled: boolean;
  inOnlyWhenColumn: string;
  containsAny: string[];
  balance: string;
  memoParts: FormMemoPart[];
  separator: string;
  clearedRefs: ClearedRefs;
}

const INDEX = /^\d+$/;

export const ENCODING_LABEL: Record<ParserEncoding, string> = {
  'utf-8': 'UTF-8',
  shift_jis: 'Shift_JIS',
};

export function blankFormModel(): FormModel {
  return {
    displayName: '',
    accountCode: '',
    encoding: 'utf-8',
    headerMode: 'firstRow',
    requiredColumns: [''],
    columnNames: [''],
    minColumns: '1',
    firstRowMustNotBeDate: false,
    emptyValues: [],
    date: '',
    rowFilter: 'dateNotEmpty',
    description: [''],
    amountMode: 'signed',
    sources: [{ column: '', defaultSide: 'credit' }],
    outColumn: '',
    inColumn: '',
    precedence: 'exclusive',
    inOnlyWhenEnabled: false,
    inOnlyWhenColumn: '',
    containsAny: [''],
    balance: '',
    memoParts: [],
    separator: ' / ',
    clearedRefs: {},
  };
}

function refText(ref: ColumnRef): string {
  return String(ref);
}

export function toFormModel(def: ParserDefinition): FormModel {
  const model = blankFormModel();
  model.displayName = def.displayName;
  model.accountCode = def.accountCode;
  model.encoding = def.encoding;
  model.headerMode = def.header.mode;
  if (def.header.mode === 'none') {
    model.columnNames = [...def.header.columnNames];
    model.minColumns = String(def.header.minColumns);
    model.firstRowMustNotBeDate = def.header.firstRowMustNotBeDate;
  } else {
    model.requiredColumns = [...def.header.requiredColumns];
  }
  model.emptyValues = [...def.emptyValues];
  model.date = refText(def.date);
  model.rowFilter = def.rowFilter;
  model.description = def.description.map(refText);
  model.amountMode = def.amount.mode;
  if (def.amount.mode === 'signed') {
    model.sources = def.amount.sources.map((s) => ({
      column: refText(s.column),
      defaultSide: s.defaultSide,
    }));
  } else {
    model.outColumn = refText(def.amount.outColumn);
    model.inColumn = refText(def.amount.inColumn);
    model.precedence = def.amount.precedence;
    if (def.amount.inOnlyWhen) {
      model.inOnlyWhenEnabled = true;
      model.inOnlyWhenColumn = refText(def.amount.inOnlyWhen.column);
      model.containsAny = [...def.amount.inOnlyWhen.containsAny];
    }
  }
  model.balance = def.balance === undefined ? '' : refText(def.balance);
  model.memoParts = def.memo.parts.map((p) => ({
    column: refText(p.column),
    exclude: [...p.exclude],
    template: p.template ?? '',
  }));
  model.separator = def.memo.separator;
  return model;
}
// 検証にかける前の定義の候補。列番号の欄に数字以外が入っていれば文字列のまま渡し、検証に断らせる。
export function fromFormModel(model: FormModel): unknown {
  const none = model.headerMode === 'none';
  const ref = (text: string): ColumnRef => (none && INDEX.test(text) ? Number(text) : text);
  const header = none
    ? {
        mode: 'none',
        columnNames: [...model.columnNames],
        minColumns: INDEX.test(model.minColumns) ? Number(model.minColumns) : model.minColumns,
        firstRowMustNotBeDate: model.firstRowMustNotBeDate,
      }
    : { mode: model.headerMode, requiredColumns: [...model.requiredColumns] };
  const amount =
    model.amountMode === 'signed'
      ? {
          mode: 'signed',
          sources: model.sources.map((s) => ({
            column: ref(s.column),
            defaultSide: s.defaultSide,
          })),
        }
      : {
          mode: 'split',
          outColumn: ref(model.outColumn),
          inColumn: ref(model.inColumn),
          precedence: model.precedence,
          ...(model.inOnlyWhenEnabled
            ? {
                inOnlyWhen: {
                  column: ref(model.inOnlyWhenColumn),
                  containsAny: [...model.containsAny],
                },
              }
            : {}),
        };
  return {
    schemaVersion: 1,
    displayName: model.displayName,
    accountCode: model.accountCode,
    encoding: model.encoding,
    header,
    emptyValues: [...model.emptyValues],
    date: ref(model.date),
    rowFilter: model.rowFilter,
    description: model.description.map(ref),
    amount,
    ...(model.balance === '' ? {} : { balance: ref(model.balance) }),
    memo: {
      parts: model.memoParts.map((p) => ({
        column: ref(p.column),
        exclude: [...p.exclude],
        ...(p.template === '' ? {} : { template: p.template }),
      })),
      separator: model.separator,
    },
  };
}

interface RefSlot {
  key: string;
  text: string;
  set: (text: string) => void;
  recall: () => ClearedRef | undefined;
  remember: (ref: ClearedRef | undefined) => void;
}

function refSlots(model: FormModel): RefSlot[] {
  const field = (key: string, text: string, set: (t: string) => void): RefSlot => ({
    key,
    text,
    set,
    recall: () => model.clearedRefs[key],
    remember: (ref) => {
      if (ref) {
        model.clearedRefs[key] = ref;
      } else {
        delete model.clearedRefs[key];
      }
    },
  });
  const row = (key: string, owner: object, text: string, set: (t: string) => void): RefSlot => ({
    key,
    text,
    set,
    recall: () => clearedRowRefs.get(owner),
    remember: (ref) => {
      if (ref) {
        clearedRowRefs.set(owner, ref);
      } else {
        clearedRowRefs.delete(owner);
      }
    },
  });
  return [
    field('date', model.date, (t) => (model.date = t)),
    ...model.description.map((text, i) =>
      field(`description:${i}`, text, (t) => (model.description[i] = t)),
    ),
    ...model.sources.map((s, i) => row(`sources:${i}`, s, s.column, (t) => (s.column = t))),
    field('out', model.outColumn, (t) => (model.outColumn = t)),
    field('in', model.inColumn, (t) => (model.inColumn = t)),
    field('inOnlyWhen', model.inOnlyWhenColumn, (t) => (model.inOnlyWhenColumn = t)),
    field('balance', model.balance, (t) => (model.balance = t)),
    ...model.memoParts.map((p, i) => row(`memo:${i}`, p, p.column, (t) => (p.column = t))),
  ];
}
// 文字列だけの並びは行を見分けられない。読み替えの直後から長さと、空にならなかった行の中身が変わっていなければ同じ並びとみなす
function sameDescriptionList(current: readonly string[], ref: ClearedRef): boolean {
  const list = ref.list;
  return (
    list !== undefined &&
    list.length === current.length &&
    list.every((text, i) => text === '' || text === current[i])
  );
}
// 読み替えで空になった指定は覚え、元の種類に戻したときに空のままの欄へ書き戻す
function convertRefs(model: FormModel, from: RefKind, convert: (text: string) => string): void {
  const into: RefKind = from === 'name' ? 'index' : 'name';
  const descriptionBefore = [...model.description];
  const cleared: RefSlot[] = [];
  const slots = refSlots(model);
  for (const key of Object.keys(model.clearedRefs)) {
    if (!slots.some((slot) => slot.key === key)) {
      delete model.clearedRefs[key];
    }
  }
  for (const slot of slots) {
    const isDescription = slot.key.startsWith('description:');
    const found = slot.recall();
    const remembered =
      found && (!isDescription || sameDescriptionList(descriptionBefore, found))
        ? found
        : undefined;
    slot.remember(undefined);
    if (slot.text === '' && remembered?.kind === into) {
      slot.set(remembered.text);
      continue;
    }
    if (slot.text === '' && slot.key === 'balance') {
      continue;
    }
    const converted = convert(slot.text);
    slot.set(converted);
    if (converted === '' && slot.text !== '') {
      slot.remember({ text: slot.text, kind: from });
      if (isDescription) {
        cleared.push(slot);
      }
    }
  }
  for (const slot of cleared) {
    const ref = slot.recall();
    if (ref) {
      ref.list = [...model.description];
    }
  }
}
// 摘要の行を消したら、その行の覚えを捨て、後ろの行の覚えを 1 つ前へ詰める。消す前の並びの控えからも同じ行を除く
export function dropDescriptionRef(model: FormModel, index: number): void {
  const refs = new Map<number, ClearedRef>();
  for (const key of Object.keys(model.clearedRefs)) {
    if (key.startsWith('description:')) {
      refs.set(Number(key.slice('description:'.length)), model.clearedRefs[key]!);
      delete model.clearedRefs[key];
    }
  }
  for (const [at, ref] of refs) {
    ref.list?.splice(index, 1);
    if (at !== index) {
      model.clearedRefs[`description:${at > index ? at - 1 : at}`] = ref;
    }
  }
}
// 摘要の行は末尾に足される。新しい行に覚えは無く、並びの控えには空の行が 1 つ増える
export function appendDescriptionRef(model: FormModel): void {
  for (const key of Object.keys(model.clearedRefs)) {
    if (key.startsWith('description:')) {
      model.clearedRefs[key]!.list?.push('');
    }
  }
}
// ヘッダーの有無を切り替えたら、列名と列番号を列の名前の並びで読み替える。
export function switchHeaderMode(model: FormModel, next: HeaderMode): void {
  const wasNone = model.headerMode === 'none';
  const toNone = next === 'none';
  if (wasNone === toNone) {
    model.headerMode = next;
    return;
  }
  if (toNone) {
    if (model.columnNames.every((n) => n === '')) {
      model.columnNames = model.requiredColumns.filter((n) => n !== '');
      if (model.columnNames.length === 0) {
        model.columnNames = [''];
      }
      model.minColumns = String(model.columnNames.length);
    }
    const names = model.columnNames;
    convertRefs(model, 'name', (text) => {
      const i = names.indexOf(text);
      return i < 0 ? '' : String(i);
    });
  } else {
    const names = model.columnNames;
    convertRefs(model, 'index', (text) => (INDEX.test(text) ? (names[Number(text)] ?? '') : ''));
    if (model.requiredColumns.every((n) => n === '') && model.date !== '') {
      model.requiredColumns = [model.date];
    }
  }
  model.headerMode = next;
}
