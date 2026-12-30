import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../db/db';
import { setSetting } from '../lib/settings';
import { BUILTIN_DEFINITIONS } from '../parsers';
import type { ParserDefinition } from '../parsers/_declarative/types';
import { ACCOUNTS_2026 } from '../tax-schema/2026';
import type { CsvFormatsStore } from '../stores/csv-formats.svelte';
// 似た形の文字の対応表を読めなかったときの画面。画面はそのまま使え、名前の比べ方だけが NFKC までになり、次に開いたときは対応表を読み直す。
const { holder, loadSkeleton } = vi.hoisted(() => ({
  holder: { store: null as CsvFormatsStore | null },
  loadSkeleton: vi.fn(),
}));

vi.mock('../stores/csv-formats.svelte', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../stores/csv-formats.svelte')>();
  actual.csvFormats.dispose();
  return {
    ...actual,
    get csvFormats() {
      return holder.store;
    },
  };
});

vi.mock('../lib/confusables', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/confusables')>();
  loadSkeleton.mockImplementation(actual.loadSkeleton);
  return { ...actual, loadSkeleton };
});

const { default: CsvFormats } = await import('./CsvFormats.svelte');
const { createCsvFormatsStore } = await import('../stores/csv-formats.svelte');
const { ledger } = await import('../stores/ledger.svelte');

const SIMPLE: ParserDefinition = {
  ...structuredClone(BUILTIN_DEFINITIONS.get('paypay')!),
  displayName: '自作の銀行',
};
// ラテン文字の P に似たキリル文字の Р
const CYRILLIC_P = 'Р';
const FULLWIDTH_PAY = 'Ｐａｙ銀行';

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor タイムアウト');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
}

let container: HTMLElement | undefined;
let instance: Record<string, unknown> | undefined;

async function mountRoute(): Promise<void> {
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(CsvFormats, { target: container, props: {} });
  await waitFor(() => container!.querySelector('#csvFormatBuiltinList') !== null);
}

function unmountRoute(): void {
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  container?.remove();
  container = undefined;
}

async function importNames(names: string[]): Promise<string[]> {
  const file = new File(
    [
      JSON.stringify({
        format: 'aoiko-csv-formats',
        version: 1,
        formats: names.map((displayName) => ({ definition: { ...SIMPLE, displayName } })),
      }),
    ],
    'formats.json',
    { type: 'application/json' },
  );
  const input = container!.querySelector<HTMLInputElement>('#csvFormatImport input[type="file"]')!;
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  flushSync();
  await waitFor(() => document.body.querySelector('[role="alertdialog"]') !== null);
  const flags = Array.from(
    document.body.querySelectorAll<HTMLElement>('[data-testid="csv-format-import-entries"] li'),
  ).map((li) => li.dataset.duplicate ?? '');
  document.body.querySelector<HTMLButtonElement>('button[name="csvFormatImportCancel"]')!.click();
  flushSync();
  await waitFor(() => document.body.querySelector('[role="alertdialog"]') === null);
  return flags;
}

beforeEach(async () => {
  await db.delete();
  await db.open();
  await db.accounts.bulkAdd(ACCOUNTS_2026);
  await setSetting('customCsvFormatsEnabled', true);
  vi.spyOn(ledger, 'accounts', 'get').mockReturnValue(
    ACCOUNTS_2026.filter((a) => a.isActive !== false),
  );
  vi.spyOn(ledger, 'selectableAccounts', 'get').mockReturnValue(
    ACCOUNTS_2026.filter((a) => a.isActive !== false),
  );
  holder.store = createCsvFormatsStore();
  await holder.store.whenReady();
});

afterEach(async () => {
  unmountRoute();
  holder.store?.dispose();
  holder.store = null;
  vi.restoreAllMocks();
  await db.delete();
});

describe('似た形の文字の対応表を読めないとき', () => {
  test('画面は使え、NFKC までの重なりは出し、似た形の文字は見ない。開き直すと読み直す', async () => {
    loadSkeleton.mockRejectedValueOnce(new Error('chunk を読めない'));
    await mountRoute();
    expect(loadSkeleton).toHaveBeenCalledTimes(1);

    expect(await importNames(['Pay銀行', FULLWIDTH_PAY, `${CYRILLIC_P}ay銀行`])).toEqual([
      'true',
      'true',
      'false',
    ]);

    unmountRoute();
    await mountRoute();
    expect(loadSkeleton).toHaveBeenCalledTimes(2);

    expect(await importNames(['Pay銀行', `${CYRILLIC_P}ay銀行`])).toEqual(['true', 'true']);
  });
});
