import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../db/db';
import { getSetting, setSetting } from '../lib/settings';
import { ACCOUNTS_2026 } from '../tax-schema/2026';

const { default: Settings } = await import('./Settings.svelte');

async function waitFor(
  predicate: () => boolean | Promise<boolean>,
  timeoutMs = 3000,
): Promise<void> {
  const start = Date.now();
  while (!(await predicate())) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor タイムアウト');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

const MOUNT_SENTINEL = 'ZZZ9';

let container: HTMLElement | undefined;
let instance: Record<string, unknown> | undefined;

beforeEach(async () => {
  await db.delete();
  await db.open();
  await db.accounts.bulkAdd(ACCOUNTS_2026);
  await db.settings.put({
    key: 'homeOfficeAccountRatios',
    value: { [MOUNT_SENTINEL]: '0.30' },
    updatedAt: Date.now(),
  });
});

afterEach(async () => {
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  container?.remove();
  container = undefined;
  await db.delete();
});

async function mountSettings(): Promise<HTMLElement> {
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(Settings, { target: container, props: {} });
  await waitFor(() => (container!.textContent ?? '').includes(MOUNT_SENTINEL));
  return container;
}

function checkbox(c: HTMLElement): HTMLInputElement {
  return c.querySelector<HTMLInputElement>('input[name="customCsvFormatsEnabled"]')!;
}

function editorLink(c: HTMLElement): HTMLAnchorElement | null {
  return c.querySelector<HTMLAnchorElement>('a[href="/csv-formats"]');
}

describe('CSV 形式の設定', () => {
  test('チェックで customCsvFormatsEnabled を書き、オンの間だけ編集画面への案内を出す', async () => {
    const c = await mountSettings();
    expect(checkbox(c).checked).toBe(false);
    expect(editorLink(c)).toBeNull();

    checkbox(c).click();
    flushSync();
    await waitFor(async () => (await getSetting('customCsvFormatsEnabled')) === true);
    await waitFor(() => editorLink(c) !== null && checkbox(c).checked);
    expect(editorLink(c)).not.toBeNull();

    checkbox(c).click();
    flushSync();
    await waitFor(async () => (await getSetting('customCsvFormatsEnabled')) === false);
    await waitFor(() => editorLink(c) === null && !checkbox(c).checked);
    expect(editorLink(c)).toBeNull();
  });

  test('別のタブが設定を書き換えても、再読み込みなしでチェックと案内が追従する', async () => {
    const c = await mountSettings();
    expect(checkbox(c).checked).toBe(false);

    await setSetting('customCsvFormatsEnabled', true);
    await waitFor(() => checkbox(c).checked && editorLink(c) !== null);

    await setSetting('customCsvFormatsEnabled', false);
    await waitFor(() => !checkbox(c).checked && editorLink(c) === null);
  });

  test('保存済みのオンを読み込んで、チェックと案内を出す', async () => {
    await setSetting('customCsvFormatsEnabled', true);
    const c = await mountSettings();
    await waitFor(() => checkbox(c).checked);
    expect(editorLink(c)).not.toBeNull();
  });
});
