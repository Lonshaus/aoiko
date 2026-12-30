// 画面側のコメントには、ネイティブ側のソースのファイル名を書かない
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'vitest';

const NATIVE_FILE = /[\w-]+\.(swift|rs|kt|java)\b/;
const COMMENT = /(^\s*(\/\/|\/\*|\*|<!--))|\s\/\/\s/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return entry.name.startsWith('paraglide') ? [] : sources(path);
    }
    return /\.(ts|mjs|js|svelte)$/.test(entry.name) ? [path] : [];
  });
}

describe('ネイティブ側のファイル名', () => {
  test('src と e2e のコメントに出てこない', () => {
    const found = ['src', 'e2e'].flatMap(sources).flatMap((path) =>
      readFileSync(path, 'utf8')
        .split('\n')
        .flatMap((line, i) => {
          const start = line.search(COMMENT);
          return start >= 0 && NATIVE_FILE.test(line.slice(start)) ? [`${path}:${i + 1}`] : [];
        }),
    );
    expect(found).toEqual([]);
  });
});
