// 重複の可能性がある行は、相手ごとに違う印を出し、除外を外せば取り込める。
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../db/db';
import { commitImport } from '../domain/import';
import { emptyLine } from '../domain/frequent-items';
import { buildManualEntry, saveManualEntry } from '../domain/manual-entry';
import type { CsvParser } from '../parsers/types';
import { ACCOUNTS_2026 } from '../tax-schema/2026';
import { m } from '../paraglide/messages';

const { parser } = vi.hoisted(() => {
  const parser: CsvParser = {
    name: 'overlap-parser',
    displayName: '重複の確認',
    accountCode: '1130',
    encoding: 'utf-8',
    parse: () =>
      ['1000', '2000', '3000'].map((amount) => ({
        date: '2026-05-01',
        description: `明細${amount}`,
        amount,
        side: 'credit' as const,
        rawRow: {},
      })),
  };
  return { parser };
});
vi.mock('../stores/csv-formats.svelte', async () => {
  const { FakeCsvFormatsStore } = await import('../stores/csv-formats.test-helper');
  return { csvFormats: new FakeCsvFormatsStore([parser]) };
});

const { default: Import } = await import('./Import.svelte');
const { importDraft } = await import('../stores/import-draft.svelte');

let container: HTMLElement;
let instance: Record<string, unknown>;

async function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor タイムアウト');
    }
    await new Promise((r) => setTimeout(r, 10));
  }
  flushSync();
}

async function load(): Promise<void> {
  importDraft.selectedParserName = parser.name;
  instance = mount(Import, { target: container, props: {} });
  flushSync();
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  Object.defineProperty(input, 'files', {
    value: [new File(['dummy'], 'b.csv', { type: 'text/csv' })],
    configurable: true,
  });
  input.dispatchEvent(new Event('change', { bubbles: true }));
  await waitFor(() => importDraft.rows.length > 0);
}

const rows = () => Array.from(container.querySelectorAll('tbody tr'));

beforeEach(async () => {
  await db.delete();
  await db.open();
  await db.accounts.bulkAdd(ACCOUNTS_2026);
  container = document.createElement('div');
  document.body.appendChild(container);
});

afterEach(async () => {
  unmount(instance);
  container.remove();
  importDraft.reset();
  await db.delete();
});

describe('重複の可能性の表示', () => {
  test('過去のインポートと登録済みの仕訳で、印と件数の知らせを分ける', async () => {
    await commitImport(
      { parserName: 'x', fileName: 'a.csv', fileHash: 'a', knownAccountCode: '1130' },
      [
        {
          transaction: {
            date: '2026-05-01',
            description: '取込済み',
            amount: '1000',
            side: 'credit',
            rawRow: {},
          },
          counterpartAccountCode: '5200',
        },
      ],
    );
    const built = buildManualEntry({
      date: '2026-05-01',
      description: '手で記帳',
      department: '',
      debits: [{ ...emptyLine(), accountCode: '5200', amount: '2000' }],
      credits: [{ ...emptyLine(), accountCode: '1130', amount: '2000' }],
      now: Date.now(),
    });
    await saveManualEntry({ ...built, allowedFiledYears: [] });

    await load();

    expect(rows()[0]!.textContent).toContain(m.import_badge_overlap_csv());
    expect(rows()[1]!.textContent).toContain(m.import_badge_overlap_entry());
    expect(rows()[1]!.textContent).not.toContain(m.import_badge_overlap_csv());
    expect(rows()[2]!.textContent).not.toContain(m.import_badge_overlap_csv());
    expect(rows()[2]!.textContent).not.toContain(m.import_badge_overlap_entry());
    expect(importDraft.rows.map((r) => r.skip)).toEqual([true, true, false]);
    expect(container.textContent).toContain(m.import_overlap_notice({ count: 1 }));
    expect(container.textContent).toContain(m.import_overlap_entry_notice({ count: 1 }));
    // 読み取りや取込で作った仕訳も当たるので、手入力とは言わない。
    expect(rows()[1]!.textContent).toContain('登録済みの仕訳と重複の可能性');
    expect(container.textContent).not.toContain('手入力');

    const skip = rows()[1]!.querySelector<HTMLInputElement>('td:last-child input')!;
    skip.click();
    flushSync();
    expect(importDraft.rows[1]!.skip).toBe(false);
  });

  // テスト環境は select の選択を読み戻せないので、選んだ option を返すように差し替える
  function choose(select: HTMLSelectElement, value: string): void {
    const option = Array.from(select.options).find((o) => o.value === value)!;
    option.selected = true;
    const query = select.querySelector.bind(select);
    select.querySelector = ((s: string) =>
      s === ':checked' ? option : query(s)) as typeof select.querySelector;
    select.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    select.querySelector = query;
  }

  test('読み込んだ後に補助科目を選ぶと判定し直し、判定中と取込中は選べない', async () => {
    await db.subAccounts.bulkAdd([
      { id: 'A', accountCode: '1130', name: 'A銀行' },
      { id: 'B', accountCode: '1130', name: 'B銀行' },
    ]);
    await commitImport(
      {
        parserName: 'x',
        fileName: 'a.csv',
        fileHash: 'a',
        knownAccountCode: '1130',
        knownSubAccountId: 'A',
      },
      [
        {
          transaction: {
            date: '2026-05-01',
            description: '取込済み',
            amount: '1000',
            side: 'credit',
            rawRow: {},
          },
          counterpartAccountCode: '5200',
        },
      ],
    );
    await load();
    const select = () =>
      container.querySelector<HTMLSelectElement>('[name="importKnownSubAccount"]')!;
    await waitFor(() => select() !== null && select().options.length === 3);
    expect(importDraft.rows[0]!.skip).toBe(true);

    choose(select(), 'B');
    await waitFor(() => importDraft.rows[0]!.skip === false);
    expect(container.textContent).not.toContain(m.import_badge_overlap_csv());

    for (const key of ['regexRunning', 'importing'] as const) {
      importDraft[key] = true;
      flushSync();
      expect(select().disabled).toBe(true);
      importDraft[key] = false;
      flushSync();
      expect(select().disabled).toBe(false);
    }
  });

  test('重なる仕訳が無ければ、印も知らせも出さない', async () => {
    await load();

    expect(container.textContent).not.toContain(m.import_badge_overlap_entry());
    expect(importDraft.duplicateNotice).toBe('');
    expect(importDraft.enteredNotice).toBe('');
  });
});
