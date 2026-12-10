// csvFormats 表の 1 行の形（定義の中身は validateParserDefinition が別に確かめる）。
export const BUILTIN_PREFIX = 'builtin:';
export const BUILTIN_FORMAT_ID = /^builtin:[a-z0-9-]+$/;
export const CUSTOM_FORMAT_ID =
  /^custom-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const MAX_CSV_FORMATS = 200;

export interface WellFormedFormatRecord {
  id: string;
  builtinName?: string;
  definition: object;
  createdAt: number;
  updatedAt: number;
}

const FIELDS = ['id', 'builtinName', 'definition', 'createdAt', 'updatedAt'] as const;

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}
// getter を呼ばず、prototype 上の値も読まない。自前のデータ属性だけを見る。
export function isWellFormedFormatRecord(row: unknown): row is WellFormedFormatRecord {
  if (typeof row !== 'object' || row === null || Array.isArray(row)) {
    return false;
  }
  if (Object.getOwnPropertyDescriptor(row, '__proto__') !== undefined) {
    return false;
  }
  const own = new Map<string, unknown>();
  for (const key of FIELDS) {
    const descriptor = Object.getOwnPropertyDescriptor(row, key);
    if (descriptor !== undefined && !('value' in descriptor)) {
      return false;
    }
    own.set(key, descriptor?.value);
  }
  const id = own.get('id');
  const builtinName = own.get('builtinName');
  if (typeof id !== 'string') {
    return false;
  }
  if (BUILTIN_FORMAT_ID.test(id)) {
    if (builtinName !== id.slice(BUILTIN_PREFIX.length)) {
      return false;
    }
  } else if (!CUSTOM_FORMAT_ID.test(id) || builtinName !== undefined) {
    return false;
  }
  const definition = own.get('definition');
  if (typeof definition !== 'object' || definition === null || Array.isArray(definition)) {
    return false;
  }
  return isFiniteNumber(own.get('createdAt')) && isFiniteNumber(own.get('updatedAt'));
}
