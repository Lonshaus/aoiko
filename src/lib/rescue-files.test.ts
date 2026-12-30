import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { padDirectoryLog } from './rescue-files';
import { installBrowser, uninstallBrowser, type FakeOpfs } from './rescue.test-helper';

let opfs: FakeOpfs;

beforeEach(() => {
  ({ opfs } = installBrowser());
});

afterEach(() => {
  uninstallBrowser();
});

describe('写しの前にディレクトリの記録を進める', () => {
  test('200 文字の同じ名前を 40 回作って消し、何も残さない', async () => {
    const calls: [string, string][] = [];
    opfs.gate = (operation, path) => {
      calls.push([operation, path]);
    };
    await padDirectoryLog();
    const name = calls[0]![1];
    expect(name).toHaveLength(200);
    expect(name.startsWith('rescue-pad-')).toBe(true);
    expect(calls).toEqual(
      Array.from({ length: 40 }, () => [
        ['open', name],
        ['remove', name],
      ]).flat(),
    );
    expect(opfs.root.files.size).toBe(0);
  });

  test('途中で止まって残ったファイルも、次で消える', async () => {
    opfs.gate = (operation) => {
      if (operation === 'remove') {
        throw new DOMException('x', 'NoModificationAllowedError');
      }
    };
    await expect(padDirectoryLog()).rejects.toThrow();
    expect(opfs.root.files.size).toBe(1);
    opfs.gate = () => {};
    await padDirectoryLog();
    expect(opfs.root.files.size).toBe(0);
  });

  test('作れなければ投げる', async () => {
    opfs.gate = () => {
      throw new DOMException('full', 'QuotaExceededError');
    };
    await expect(padDirectoryLog()).rejects.toThrow('full');
  });
});
