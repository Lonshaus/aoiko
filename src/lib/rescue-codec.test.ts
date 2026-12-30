import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { RescueError, decode, encode, type BlobNode } from './rescue-codec';
import { installBrowser, uninstallBrowser } from './rescue.test-helper';

beforeEach(() => {
  installBrowser();
});
afterEach(() => {
  uninstallBrowser();
});

function roundTrip(value: unknown): unknown {
  const blobs = new Map<string, Blob>();
  const encoded = encode(value, {
    blob: (blob, node) => {
      node.hash = String(blobs.size);
      blobs.set(node.hash, blob);
    },
  });
  const toBlob = ({ hash, type, name, lastModified }: BlobNode) =>
    name === undefined
      ? new Blob([blobs.get(hash)!], { type })
      : new File([blobs.get(hash)!], name, { type, lastModified: lastModified! });
  return decode(JSON.parse(JSON.stringify(encoded)), toBlob);
}

const withProto = JSON.parse('{"__proto__":{"admin":true},"a":1}') as object;
const holes: unknown[] = [1, undefined, 3];
delete holes[1];
const lone = String.fromCharCode(0xd800);

describe('JSON で表せない値の往復', () => {
  test.each<[string, unknown]>([
    ['文字列・数・真偽・null', { a: 'x', b: 1.5, c: true, d: null }],
    ['undefined の欄', { a: undefined, b: [undefined] }],
    ['NaN と無限大と負の 0', [Number.NaN, Infinity, -Infinity, -0]],
    ['日付', [new Date(0), new Date(Number.NaN)]],
    ['ArrayBuffer', new Uint8Array([0, 255, 7]).buffer],
    ['Uint8Array', new Uint8Array([0, 255, 7])],
    ['Float64Array', new Float64Array([1.5, Number.NaN])],
    ['配列の穴', holes],
    ['__proto__ という名前の欄', withProto],
    ['符号の印に見える欄', { $: 'undefined', v: 1, nested: { $: 'blob', hash: 'x' } }],
    ['対にならないサロゲート', { [lone]: lone }],
  ])('%s', (_name, value) => {
    expect(roundTrip(value)).toStrictEqual(value);
  });

  test('__proto__ の欄は自分の欄のままで、プロトタイプにならない', () => {
    const copy = roundTrip(withProto) as { admin?: boolean };
    expect(Object.keys(copy)).toEqual(['__proto__', 'a']);
    expect(copy.admin).toBeUndefined();
    expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
  });

  test('Blob と File は中身・種類・名前を保つ', async () => {
    const value = {
      blob: new Blob([new Uint8Array([1, 2])], { type: 'image/x-odd; a=b' }),
      file: new File(['x'], 'レシート.png', { type: 'image/png', lastModified: 5 }),
    };
    const copy = roundTrip(value) as typeof value;
    expect(copy.blob.type).toBe('image/x-odd; a=b');
    expect([...new Uint8Array(await copy.blob.arrayBuffer())]).toEqual([1, 2]);
    expect([copy.file.name, copy.file.type, copy.file.lastModified]).toEqual([
      'レシート.png',
      'image/png',
      5,
    ]);
  });
});

describe('表せない値は、黙って落とさず例外にする', () => {
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  let deep: unknown[] = [];
  for (let i = 0; i < 100_000; i++) {
    deep = [deep];
  }
  test.each<[string, unknown]>([
    ['Map', new Map([[1, 2]])],
    ['正規表現', /秘密/],
    ['bigint', 1n],
    ['循環', cycle],
    ['深すぎる入れ子', deep],
    ['番号でない欄を持つ配列', Object.assign([1], { extra: 1 })],
  ])('%s', (_name, value) => {
    expect(() => encode({ value }, { blob: () => {} })).toThrow(RescueError);
  });

  test('例外は符号だけを持ち、行の中身を含まない', () => {
    try {
      encode({ memo: '秘密の摘要', value: /秘密/ }, { blob: () => {} });
      expect.unreachable();
    } catch (e) {
      expect((e as RescueError).message).toBe('unsupported-value');
    }
  });

  test.each([
    ['知らない印', { $: 'later' }],
    ['知らない配列の種類', { $: 'bytes', kind: 'toString', data: '' }],
  ])('読み戻しで%sは壊れているとみなす', (_name, value) => {
    expect(() => decode(value, () => new Blob())).toThrow(new RescueError('broken'));
  });
});
