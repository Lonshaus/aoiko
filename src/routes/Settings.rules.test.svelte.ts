import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import { db } from '../db/db';
import { DISPLAY_UNSAFE_CHARS } from '../lib/unsafe-chars';
import { m } from '../paraglide/messages';
import { ledger } from '../stores/ledger.svelte';
// 正規表現のルールは、正しい正規表現でなければ登録しない。ほかの照合方式は従来どおり。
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

function text(): string {
  return container?.textContent ?? '';
}

function field(name: string): HTMLInputElement {
  return container!.querySelector<HTMLInputElement>(`[name="${name}"]`) as HTMLInputElement;
}

function type(name: string, value: string): void {
  const el = field(name);
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  flushSync();
}
// テスト環境は option の :checked を解決せず先頭の選択肢を返すため、選んだ option を返させる。
function choose(name: string, value: string): void {
  const select = container!.querySelector<HTMLSelectElement>(`select[name="${name}"]`)!;
  const option = select.querySelector<HTMLOptionElement>(`option[value="${value}"]`)!;
  select.value = value;
  select.querySelector = ((q: string) =>
    q === ':checked'
      ? option
      : HTMLSelectElement.prototype.querySelector.call(select, q)) as typeof select.querySelector;
  select.dispatchEvent(new Event('change', { bubbles: true }));
  flushSync();
}

function submit(): void {
  field('rulePattern')
    .closest('form')!
    .dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
}

beforeEach(async () => {
  await db.delete();
  await db.open();
  await db.settings.put({
    key: 'homeOfficeAccountRatios',
    value: { [MOUNT_SENTINEL]: '0.30' },
    updatedAt: Date.now(),
  });
  // 科目の選択肢は ledger の購読から届くが、届く時期が揺れるので値を固定する。
  vi.spyOn(ledger, 'selectableAccounts', 'get').mockReturnValue([
    { code: '5150', year: 2026, name: '通信費', category: 'expense', displayOrder: 1 },
  ]);
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(Settings, { target: container, props: {} });
  await waitFor(() => text().includes(MOUNT_SENTINEL));
  expect(container.querySelector('[name="ruleAccount"] option[value="5150"]')).not.toBeNull();
});

afterEach(async () => {
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  container?.remove();
  container = undefined;
  vi.restoreAllMocks();
  await db.delete();
});

describe('正規表現のルールの検査', () => {
  test('正しくない正規表現は案内を出し、何も登録しない', async () => {
    choose('ruleMatchType', 'regex');
    type('rulePattern', '(');
    choose('ruleAccount', '5150');
    submit();
    await waitFor(() => text().includes(m.settings_rule_regex_invalid()));
    await new Promise((r) => setTimeout(r, 50));
    expect(await db.parserRules.count()).toBe(0);
  });

  test('正しい正規表現は従来どおり登録する', async () => {
    choose('ruleMatchType', 'regex');
    type('rulePattern', '^(?!.*返金)Amazon');
    choose('ruleAccount', '5150');
    submit();
    await waitFor(() => field('rulePattern').value === '');
    const rules = await db.parserRules.toArray();
    expect(rules.map((r) => [r.matchType, r.pattern, r.accountCode])).toEqual([
      ['regex', '^(?!.*返金)Amazon', '5150'],
    ]);
    expect(text()).not.toContain(m.settings_rule_regex_invalid());
  });

  test.each(['description-includes', 'vendor-name'] as const)(
    '%s では同じ文字列 ( もそのまま登録する',
    async (matchType) => {
      choose('ruleMatchType', matchType);
      type('rulePattern', '(');
      choose('ruleAccount', '5150');
      submit();
      await waitFor(() => field('rulePattern').value === '');
      const rules = await db.parserRules.toArray();
      expect(rules.map((r) => [r.matchType, r.pattern])).toEqual([[matchType, '(']]);
      expect(text()).not.toContain(m.settings_rule_regex_invalid());
    },
  );
});

describe('表示を崩す文字を含むパターン', () => {
  // 向きの記号を文字列リテラルに書くと Svelte のコンパイラが警告するため、符号位置から作る。
  const RLO = String.fromCharCode(0x202e);
  const ALM = String.fromCharCode(0x061c);
  const hasUnsafe = (s: string) => new RegExp(DISPLAY_UNSAFE_CHARS.source, 'u').test(s);

  test.each([
    ['regex', `${RLO}(abc)`],
    ['regex', `abc${ALM}`],
    ['description-includes', `amazon${RLO}`],
  ] as const)('%s の %j は案内を出し、何も登録しない', async (matchType, pattern) => {
    choose('ruleMatchType', matchType);
    type('rulePattern', pattern);
    choose('ruleAccount', '5150');
    submit();
    await waitFor(() => text().includes(m.csv_format_problem_unsafe()));
    await new Promise((r) => setTimeout(r, 50));
    expect(await db.parserRules.count()).toBe(0);
  });

  test('エスケープで書いた \\u202e は文字そのものではないので登録する', async () => {
    const escaped = '\\' + 'u202e(abc)';
    expect(escaped).toHaveLength(11);
    choose('ruleMatchType', 'regex');
    type('rulePattern', escaped);
    choose('ruleAccount', '5150');
    submit();
    await waitFor(() => field('rulePattern').value === '');
    const rules = await db.parserRules.toArray();
    expect(rules.map((r) => r.pattern)).toEqual([escaped]);
    expect(text()).not.toContain(m.csv_format_problem_unsafe());
  });

  test('保存済みのルールは、一覧と削除の確認で U+FFFD にして出す', async () => {
    await db.parserRules.add({
      id: 'restored',
      matchType: 'regex',
      pattern: `${RLO}(ab${ALM}c`,
      accountCode: '5150',
      priority: 10,
      hitCount: 0,
    });
    const shown = '\ufffd(ab\ufffdc';
    await waitFor(() => text().includes(shown));
    expect(hasUnsafe(text())).toBe(false);
    const row = Array.from(container!.querySelectorAll('li')).find((li) =>
      li.textContent?.includes(shown),
    )!;
    const remove = Array.from(row.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === m.settings_action_delete(),
    )!;
    remove.click();
    flushSync();
    await waitFor(() =>
      (document.body.textContent ?? '').includes(m.settings_delete_confirm_desc({ name: shown })),
    );
    expect(hasUnsafe(document.body.textContent ?? '')).toBe(false);
    expect((await db.parserRules.get('restored'))?.pattern).toBe(`${RLO}(ab${ALM}c`);
  });
});
