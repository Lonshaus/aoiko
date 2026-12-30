// 設定の画面の操作が失敗したときに出す文言。
import { flushSync, mount, unmount } from 'svelte';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { db } from '../db/db';
import { LlmError } from '../domain/llm';
import { closedError, fullError } from '../lib/storage-error.test-helper';
import { m } from '../paraglide/messages';
import { ACCOUNTS_2026 } from '../tax-schema/2026';
import Settings from './Settings.svelte';
// onMount の読み込みが終わるまで待つための目印。
const MOUNT_SENTINEL = 'ZZZ9';

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });
let container: HTMLElement;
let instance: Record<string, unknown>;

beforeEach(async () => {
  await db.delete();
  await db.open();
  await db.accounts.bulkAdd(ACCOUNTS_2026);
  await db.settings.bulkPut([
    { key: 'currentYear', value: 2026, updatedAt: 1 },
    { key: 'homeOfficeAccountRatios', value: { [MOUNT_SENTINEL]: '0.30' }, updatedAt: 1 },
  ]);
  await db.fixedAssets.add({
    id: 'a',
    name: '資産その一',
    acquisitionDate: `${new Date().getFullYear()}-01-01`,
    acquisitionCost: '400000',
    usefulLifeYears: 4,
    depreciationMethod: 'straight-line',
    accountCode: '1510',
  });
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(Settings, { target: container, props: {} });
  await vi.waitFor(() => expect(container.textContent).toContain(MOUNT_SENTINEL), {
    timeout: 20_000,
  });
});

afterEach(async () => {
  unmount(instance);
  container.remove();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await db.delete();
});

function button(label: string): HTMLButtonElement {
  return Array.from(container.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === label,
  )!;
}

async function shows(text: string): Promise<void> {
  await vi.waitFor(() => expect(container.textContent).toContain(text), { timeout: 20_000 });
}

const cases: [string, () => Error, () => string][] = [
  ['接続の切断', closedError, () => m.common_storage_closed()],
  ['アプリ自身の例外', () => new Error('アプリの例外'), () => 'アプリの例外'],
];

describe('償却仕訳の作成の失敗', () => {
  test.each(cases)('%s', async (_name, make, message) => {
    await vi.waitFor(() => expect(button(m.settings_asset_run_button()).disabled).toBe(false), {
      timeout: 20_000,
    });
    vi.spyOn(db.fixedAssets, 'toArray').mockRejectedValue(make());
    button(m.settings_asset_run_button()).click();
    await shows(m.settings_asset_run_error({ message: message() }));
  });
});

describe.each<[string, () => string]>([
  ['弥生形式', () => m.settings_accountant_export_yayoi()],
  ['汎用形式', () => m.settings_accountant_export_generic()],
  ['訂正の履歴', () => m.settings_accountant_export_corrections()],
])('%sの書き出しの失敗', (_name, label) => {
  test.each(cases)('%s', async (_case, make, message) => {
    const error = make();
    vi.spyOn(db.journalEntries, 'where').mockImplementation((() => {
      throw error;
    }) as never);
    button(label()).click();
    await shows(message());
  });
});

describe('Gemini のモデルの保存の失敗', () => {
  async function fetchModels(): Promise<void> {
    const input = container.querySelector<HTMLInputElement>('[name="geminiApiKey"]')!;
    input.value = 'key';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    button(m.settings_llm_fetch_models()).click();
  }

  function answerModels(status: number): void {
    vi.stubGlobal('fetch', async () =>
      Response.json(
        {
          models: [
            { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
          ],
        },
        { status },
      ),
    );
  }

  test('容量不足', async () => {
    answerModels(200);
    const put = db.settings.put.bind(db.settings);
    vi.spyOn(db.settings, 'put').mockImplementation(((row: { key: string }) =>
      row.key === 'geminiModel' ? Promise.reject(fullError()) : put(row as never)) as never);
    await fetchModels();
    await shows(m.common_storage_full());
  });

  test('提供元の失敗は文言を変えない', async () => {
    answerModels(401);
    const detail = new LlmError(m.error_model_list_failed({ status: 401 })).message;
    await fetchModels();
    await shows(m.llm_error_auth({ status: 401, detail }));
  });
});
