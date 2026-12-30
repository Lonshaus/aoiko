// 「AI に候補を聞く」が失敗したときに出す文言。
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { db } from '../../db/db';
import { setSetting } from '../../lib/settings';
import { closedError, fullError } from '../../lib/storage-error.test-helper';
import { m } from '../../paraglide/messages';
import { ledger } from '../../stores/ledger.svelte';
import { ACCOUNTS_2026 } from '../../tax-schema/2026';
import AskAi from './AskAi.svelte';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });
let container: HTMLElement;
let instance: Record<string, unknown>;

beforeEach(async () => {
  await db.delete();
  await db.open();
  await db.accounts.bulkAdd(ACCOUNTS_2026);
  await setSetting('aiEngine', 'gemini');
  await setSetting('geminiApiKey', 'key');
  await setSetting('geminiModel', 'gemini-2.5-flash');
  await vi.waitFor(() => expect(ledger.selectableAccounts.length).toBeGreaterThan(0), {
    timeout: 20_000,
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(AskAi, {
    target: container,
    props: { query: 'コピー用紙', kind: 'expense', onpick: () => {} },
  });
  flushSync();
});

afterEach(async () => {
  await unmount(instance);
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await db.delete();
});

function press(root: ParentNode, label: string): void {
  Array.from(root.querySelectorAll('button'))
    .find((b) => b.textContent?.trim() === label)!
    .click();
  flushSync();
}

const dialog = () => document.body.querySelector<HTMLElement>('[data-slot="alert-dialog-content"]');

async function shows(message: string): Promise<void> {
  await vi.waitFor(
    () => expect(container.querySelector('[role="alert"]')?.textContent).toBe(message),
    { timeout: 20_000 },
  );
}

async function confirmWithDontAskAgain(): Promise<void> {
  press(container, m.suggest_button());
  await vi.waitFor(() => expect(dialog()).not.toBeNull(), { timeout: 20_000 });
  dialog()!.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click();
  flushSync();
  press(dialog()!, m.cloud_send_confirm_proceed());
}

function failPut(error: unknown): void {
  const put = db.settings.put.bind(db.settings);
  vi.spyOn(db.settings, 'put').mockImplementation(((row: { key: string }) =>
    row.key === 'skipSuggestSendConfirm' ? Promise.reject(error) : put(row as never)) as never);
}

test.each<[string, () => Error, () => string]>([
  ['接続の切断', closedError, () => m.common_storage_closed()],
  ['アプリ自身の例外', () => new Error('アプリの例外'), () => m.suggest_error()],
])('聞くときの設定の読み取りの%s', async (_name, make, message) => {
  vi.spyOn(db.settings, 'get').mockRejectedValue(make());
  press(container, m.suggest_button());
  await shows(message());
});

test.each<[string, () => Error, () => string]>([
  ['容量不足', fullError, () => m.common_storage_full()],
  ['アプリ自身の例外', () => new Error('アプリの例外'), () => m.suggest_error()],
])('送る前の確認での設定の書き込みの%s', async (_name, make, message) => {
  failPut(make());
  await confirmWithDontAskAgain();
  await shows(message());
});

test('提供元の失敗は、候補を聞けなかったという文言のまま', async () => {
  vi.stubGlobal('fetch', async () => new Response('quota', { status: 500 }));
  await confirmWithDontAskAgain();
  await shows(m.suggest_error());
});
