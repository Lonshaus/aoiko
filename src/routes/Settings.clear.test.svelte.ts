// 全データ削除のボタンから、消し終わるか、消しきれなかったと知らせるまで。
import { mount, unmount } from 'svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { db } from '../db/db';
import { setSetting } from '../lib/settings';
import { m } from '../paraglide/messages';
import { ACCOUNTS_2026 } from '../tax-schema/2026';
import Settings from './Settings.svelte';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });
const SLOW = { timeout: 20_000 };
// onMount の読み込みが終わるまで待つための目印。最後に読む設定に入れる。
const MOUNT_SENTINEL = 'ZZZ9';
let container: HTMLElement;
let instance: Record<string, unknown>;
const reload = vi.fn();

beforeEach(async () => {
  await db.delete();
  await db.open();
  await db.accounts.bulkAdd(ACCOUNTS_2026);
  await setSetting('homeOfficeAccountRatios', { [MOUNT_SENTINEL]: '0.30' });
  reload.mockReset();
  vi.stubGlobal('location', { ...window.location, reload });
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(Settings, { target: container, props: {} });
  await vi.waitFor(() => expect(container.textContent).toContain(MOUNT_SENTINEL), SLOW);
});

afterEach(async () => {
  unmount(instance);
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await db.delete();
  await db.open();
});

function button(label: string, root: ParentNode): HTMLButtonElement {
  return [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!;
}

async function clear(): Promise<void> {
  button(m.settings_data_clear_button(), container).click();
  await vi.waitFor(() => expect(document.querySelector('[role="alertdialog"]')).not.toBeNull());
  const dialog = document.querySelector('[role="alertdialog"]')!;
  expect(dialog.textContent).toContain('aoiko が取った帳簿の写しも削除されます。');
  button(m.settings_clear_confirm_action(), dialog).click();
}

test('消し終えたら再読み込みする', async () => {
  await clear();
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce(), SLOW);
  expect(container.textContent).not.toContain(m.settings_clear_failed());
});

test('消しきれなければ知らせ、もう一度押せる', async () => {
  const remove = vi.spyOn(db, 'delete').mockRejectedValue(new Error('x') as never);
  await clear();
  await vi.waitFor(() => expect(container.textContent).toContain(m.settings_clear_failed()), SLOW);
  expect(reload).not.toHaveBeenCalled();
  const again = button(m.settings_data_clear_button(), container);
  expect(again.disabled).toBe(false);
  remove.mockRestore();
  await vi.waitFor(() => expect(document.querySelector('[role="alertdialog"]')).toBeNull());
  await clear();
  await vi.waitFor(() => expect(reload).toHaveBeenCalledOnce(), SLOW);
});
