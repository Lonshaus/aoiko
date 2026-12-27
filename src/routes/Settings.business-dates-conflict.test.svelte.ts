// 設定画面の開業日・廃業日：作り直しの途中で止まった年の案内（H6）。
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { mount, unmount } from 'svelte';
import { db } from '../db/db';
import { setSetting } from '../lib/settings';
import { generateOpeningEntries, removeOpeningEntries } from '../domain/business-opening';
import { m } from '../paraglide/messages';

const { default: Settings } = await import('./Settings.svelte');

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor タイムアウト');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

const MOUNT_SENTINEL = 'ZZZ9';
let container: HTMLElement | undefined;
let instance: Record<string, unknown> | undefined;

function section(): HTMLElement {
  return container!.querySelector<HTMLElement>('[data-testid="business-dates-section"]')!;
}

async function mountSettings(): Promise<void> {
  await db.settings.put({
    key: 'homeOfficeAccountRatios',
    value: { [MOUNT_SENTINEL]: '0.30' },
    updatedAt: Date.now(),
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(Settings, { target: container, props: {} });
  await waitFor(() => (container!.textContent ?? '').includes(MOUNT_SENTINEL));
  await waitFor(() => (section().textContent ?? '').includes(m.opening_entry_intro()));
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setTimeout(r, 20));
  }
}

beforeEach(async () => {
  await db.delete();
  await db.open();
  await setSetting('currentYear', 2026);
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

describe('A 類：作り直しの途中で止まった年の案内（H6）', () => {
  test('開業仕訳が打ち消されたまま作り直されていない年を、開業日・廃業日の欄に示す', async () => {
    await generateOpeningEntries({
      businessStartDate: '2026-07-01',
      expenses: [{ name: '名刺', amount: '10000' }],
      expenseAmortization: 'immediate',
      convertedAssets: [],
      customItems: [],
    });
    await removeOpeningEntries(2026);
    await mountSettings();
    await waitFor(
      () => section().querySelector('[data-testid="settings-interrupted-opening-years"]') !== null,
      1000,
    ).catch(() => {});
    const notice = section().querySelector('[data-testid="settings-interrupted-opening-years"]');
    expect(notice?.textContent ?? '').toContain('2026');
    expect(notice?.querySelector('a[href="/opening-setup"]')).not.toBeNull();
  });

  test('設定画面の案内に元に戻す操作は無く、同じ案内の文面を示す。開業設定で「表示しない」にした年は出ない', async () => {
    await generateOpeningEntries({
      businessStartDate: '2026-07-01',
      expenses: [{ name: '名刺', amount: '10000' }],
      expenseAmortization: 'immediate',
      convertedAssets: [],
      customItems: [],
    });
    await removeOpeningEntries(2026);
    await mountSettings();
    const selector = '[data-testid="settings-interrupted-opening-years"]';
    await waitFor(() => section().querySelector(selector) !== null, 1000).catch(() => {});
    const notice = section().querySelector(selector)!;
    expect(notice.textContent).toContain(m.opening_interrupted_years({ years: '2026' }));
    expect(section().querySelector('[data-testid^="opening-restore-"]')).toBeNull();
    expect(section().querySelector('[data-testid^="opening-dismiss-"]')).toBeNull();
    unmount(instance!);
    container!.remove();
    await setSetting('dismissedInterruptedOpeningYears', [2026]);
    await mountSettings();
    expect(section().querySelector(selector)).toBeNull();
  });
});
