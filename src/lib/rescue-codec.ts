export type RescueErrorCode =
  'unsupported-value' | 'too-large' | 'broken' | 'unreadable' | 'verify' | 'changed' | 'no-locks';
// 行の中身を例外に載せないよう、決まった符号だけを持たせる。
export class RescueError extends Error {
  constructor(readonly code: RescueErrorCode) {
    super(code);
    this.name = 'RescueError';
  }
}
// JSON で表せない値は `$` を持つ印に置き換える。元から `$` や `__proto__` のキーを持つ
// オブジェクトは 'object' の印で包み、印やプロトタイプと取り違えないようにする。
export interface BlobNode {
  $: 'blob';
  hash: string;
  type: string;
  size?: number;
  name?: string;
  lastModified?: number;
}

export interface EncodeOptions {
  blob: (value: Blob, node: BlobNode) => void;
  // 表せない型を例外にせず、印に置き換える（入れ替えの確認のチェックサムだけが使う）。
  opaque?: (kind: string, value: object) => unknown;
}

type ViewConstructor = new (buffer: ArrayBuffer) => ArrayBufferView;

const VIEWS: Record<string, ViewConstructor> = {
  Int8Array,
  Uint8Array,
  Uint8ClampedArray,
  Int16Array,
  Uint16Array,
  Int32Array,
  Uint32Array,
  Float32Array,
  Float64Array,
  BigInt64Array,
  BigUint64Array,
  DataView,
};

function toBase64(bytes: Uint8Array): string {
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(text);
}

function fromBase64(text: string): ArrayBuffer {
  const decoded = atob(text);
  const bytes = new Uint8Array(decoded.length);
  for (let i = 0; i < decoded.length; i++) {
    bytes[i] = decoded.charCodeAt(i);
  }
  return bytes.buffer;
}

function encodeArray(value: unknown[], options: EncodeOptions, parents: Set<object>): unknown[] {
  const encoded: unknown[] = [];
  let present = 0;
  for (let i = 0; i < value.length; i++) {
    if (i in value) {
      present++;
      encoded.push(encodeValue(value[i], options, parents));
    } else {
      encoded.push({ $: 'hole' });
    }
  }
  if (Object.keys(value).length !== present) {
    throw new RescueError('unsupported-value');
  }
  return encoded;
}

function encodeObject(value: object, options: EncodeOptions, parents: Set<object>): unknown {
  const entries = Object.entries(value).map(
    ([key, item]) => [key, encodeValue(item, options, parents)] as const,
  );
  if (entries.some(([key]) => key === '$' || key === '__proto__')) {
    return { $: 'object', entries };
  }
  return Object.fromEntries(entries);
}

function encodeBlob(value: Blob, kind: string, options: EncodeOptions): BlobNode {
  const node: BlobNode = { $: 'blob', hash: '', type: value.type };
  if (kind === 'File') {
    node.name = (value as File).name;
    node.lastModified = (value as File).lastModified;
  }
  options.blob(value, node);
  return node;
}

function encodeValue(value: unknown, options: EncodeOptions, parents: Set<object>): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (value === undefined) {
    return { $: 'undefined' };
  }
  if (typeof value === 'number') {
    if (Object.is(value, -0)) {
      return { $: 'number', value: '-0' };
    }
    return Number.isFinite(value) ? value : { $: 'number', value: String(value) };
  }
  if (typeof value !== 'object' || parents.has(value)) {
    throw new RescueError('unsupported-value');
  }
  // 別の realm の値もあるので、instanceof では見分けない。
  const kind = Object.prototype.toString.call(value).slice(8, -1);
  if (kind === 'Date') {
    const time = (value as Date).getTime();
    return { $: 'date', time: Number.isNaN(time) ? null : time };
  }
  if (kind === 'ArrayBuffer') {
    return { $: 'bytes', kind, data: toBase64(new Uint8Array(value as ArrayBuffer)) };
  }
  if (ArrayBuffer.isView(value) && Object.hasOwn(VIEWS, kind)) {
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
    return { $: 'bytes', kind, data: toBase64(bytes) };
  }
  if (kind === 'Blob' || kind === 'File') {
    return encodeBlob(value as Blob, kind, options);
  }
  parents.add(value);
  try {
    if (Array.isArray(value)) {
      return encodeArray(value, options, parents);
    }
    if (kind === 'Object') {
      return encodeObject(value, options, parents);
    }
  } finally {
    parents.delete(value);
  }
  if (options.opaque) {
    return options.opaque(kind, value);
  }
  throw new RescueError('unsupported-value');
}

export function encode(value: unknown, options: EncodeOptions): unknown {
  try {
    return encodeValue(value, options, new Set());
  } catch (e) {
    // 入れ子が深すぎると RangeError になる。
    throw e instanceof RescueError ? e : new RescueError('unsupported-value');
  }
}

function decodeBytes(kind: unknown, data: unknown): unknown {
  if (typeof data !== 'string' || typeof kind !== 'string') {
    throw new RescueError('broken');
  }
  const buffer = fromBase64(data);
  if (kind === 'ArrayBuffer') {
    return buffer;
  }
  const View = Object.hasOwn(VIEWS, kind) ? VIEWS[kind] : undefined;
  if (View === undefined) {
    throw new RescueError('broken');
  }
  return new View(buffer);
}

function setOwn(target: object, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

function decodeTagged(node: Record<string, unknown>, blob: (node: BlobNode) => Blob): unknown {
  switch (node.$) {
    case 'undefined':
      return undefined;
    case 'number':
      return Number(node.value);
    case 'date':
      return new Date(node.time === null ? Number.NaN : (node.time as number));
    case 'bytes':
      return decodeBytes(node.kind, node.data);
    case 'blob':
      return blob(node as unknown as BlobNode);
    case 'object': {
      const result = {};
      for (const [key, item] of node.entries as [string, unknown][]) {
        setOwn(result, key, decodeValue(item, blob));
      }
      return result;
    }
    default:
      throw new RescueError('broken');
  }
}

function isHole(value: unknown): boolean {
  return typeof value === 'object' && value !== null && '$' in value && value.$ === 'hole';
}

function decodeValue(value: unknown, blob: (node: BlobNode) => Blob): unknown {
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  if (Array.isArray(value)) {
    const result: unknown[] = new Array(value.length);
    value.forEach((item, i) => {
      if (!isHole(item)) {
        result[i] = decodeValue(item, blob);
      }
    });
    return result;
  }
  if (Object.hasOwn(value, '$')) {
    return decodeTagged(value as Record<string, unknown>, blob);
  }
  const result = {};
  for (const [key, item] of Object.entries(value)) {
    setOwn(result, key, decodeValue(item, blob));
  }
  return result;
}

export function decode(value: unknown, blob: (node: BlobNode) => Blob): unknown {
  try {
    return decodeValue(value, blob);
  } catch {
    throw new RescueError('broken');
  }
}
