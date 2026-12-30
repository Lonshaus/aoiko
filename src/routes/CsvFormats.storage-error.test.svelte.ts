// CSV 形式の画面の操作が失敗したときに出す文言。
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { db } from '../db/db';
import { setSetting } from '../lib/settings';
import { closedError } from '../lib/storage-error.test-helper';
import { m } from '../paraglide/messages';
import CsvFormats from './CsvFormats.svelte';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });
let container: HTMLElement;
let instance: Record<string, unknown>;

beforeEach(async () => {
  await db.delete();
  await db.open();
  await setSetting('customCsvFormatsEnabled', true);
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(CsvFormats, { target: container, props: {} });
  flushSync();
});

afterEach(async () => {
  unmount(instance);
  container.remove();
  vi.restoreAllMocks();
  await db.delete();
});

test.each<[string, () => Error, () => string]>([
  ['接続の切断', closedError, () => m.common_storage_closed()],
  ['アプリ自身の例外', () => new Error('アプリの例外'), () => 'アプリの例外'],
])('保存済みの形式の読み取りの%s', async (_name, make, message) => {
  const edit = () =>
    container.querySelector<HTMLButtonElement>('[name="csvFormatEdit"][value="paypay"]');
  await vi.waitFor(() => expect(edit()).not.toBeNull(), { timeout: 20_000 });
  vi.spyOn(db.csvFormats, 'get').mockRejectedValue(make());
  edit()!.click();
  await vi.waitFor(
    () =>
      expect(container.querySelector('[role="alert"]')?.textContent?.trim()).toBe(
        m.csv_formats_action_error({ message: message() }),
      ),
    { timeout: 20_000 },
  );
});
