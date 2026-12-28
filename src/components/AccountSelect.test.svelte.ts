import { describe, expect, it, afterEach, vi } from 'vitest';
import { mount, unmount, flushSync, type ComponentProps } from 'svelte';
import AccountSelect from './AccountSelect.svelte';
import type { AccountGroup } from '../stores/ledger.svelte';
import type { Account } from '../db/types';
import { ledger } from '../stores/ledger.svelte';

function makeAccount(code: string, name: string, category: Account['category']): Account {
  return { code, year: 2026, name, category, displayOrder: 0 };
}

const groups: AccountGroup[] = [
  {
    category: 'asset',
    label: '資産',
    items: [
      makeAccount('101', '現金', 'asset'),
      makeAccount('102', '普通預金', 'asset'),
      makeAccount('103', '売掛金', 'asset'),
    ],
  },
  {
    category: 'expense',
    label: '費用',
    items: [
      makeAccount('501', '仕入高', 'expense'),
      makeAccount('502', '通信費', 'expense'),
      makeAccount('503', '旅費交通費', 'expense'),
    ],
  },
];

let container: HTMLElement | undefined;
let instance: Record<string, unknown> | undefined;

function mountSelect(props: ComponentProps<typeof AccountSelect>) {
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(AccountSelect, { target: container, props });
  return container.querySelector('select') as HTMLSelectElement;
}

afterEach(() => {
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  if (container !== undefined) {
    container.remove();
    container = undefined;
  }
});

describe('AccountSelect', () => {
  it('折りたたみ時、placeholder ありで value が空：プレースホルダーの option 1件のみ', () => {
    const select = mountSelect({ value: '', groups, placeholder: '選択してください' });
    const options = select.querySelectorAll('option');
    expect(options.length).toBe(1);
    expect(options[0]?.value).toBe('');
    expect(options[0]?.textContent).toBe('選択してください');
    expect(select.querySelectorAll('optgroup').length).toBe(0);
  });

  it('折りたたみ時、value が空でない：選択中の科目 1件のみ、コード・科目名を含む', () => {
    const select = mountSelect({ value: '502', groups, placeholder: '選択してください' });
    const options = select.querySelectorAll('option');
    expect(options.length).toBe(1);
    expect(options[0]?.value).toBe('502');
    expect(options[0]?.textContent).toContain('502');
    expect(options[0]?.textContent).toContain('通信費');
    expect(select.querySelectorAll('optgroup').length).toBe(0);
  });

  it('折りたたみ時、placeholder なしで value が空：option 0件（OrderImport の呼び出し方）', () => {
    const select = mountSelect({ value: '', groups });
    expect(select.querySelectorAll('option').length).toBe(0);
  });

  it('pointerdown で全件展開される（optgroup・placeholder 込み）', () => {
    const select = mountSelect({ value: '', groups, placeholder: '選択してください' });
    select.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    flushSync();

    const optgroups = select.querySelectorAll('optgroup');
    expect(optgroups.length).toBe(2);
    expect(optgroups[0]?.label).toBe('資産');
    expect(optgroups[1]?.label).toBe('費用');

    const options = select.querySelectorAll('option');
    const totalAccounts = groups.reduce((sum, g) => sum + g.items.length, 0);
    expect(options.length).toBe(totalAccounts + 1);
    expect(options[0]?.value).toBe('');
  });

  it('展開は冪等（2 回目の pointerdown で重複しない）', () => {
    const select = mountSelect({ value: '', groups, placeholder: '選択してください' });
    select.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    flushSync();
    const countAfterFirst = select.querySelectorAll('option').length;
    select.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    flushSync();
    expect(select.querySelectorAll('option').length).toBe(countAfterFirst);
  });

  it('focus でも展開される', () => {
    const select = mountSelect({ value: '', groups, placeholder: '選択してください' });
    select.dispatchEvent(new Event('focus', { bubbles: false }));
    flushSync();
    const totalAccounts = groups.reduce((sum, g) => sum + g.items.length, 0);
    expect(select.querySelectorAll('option').length).toBe(totalAccounts + 1);
  });

  it('disabled prop が DOM の disabled プロパティに反映される', () => {
    const select = mountSelect({ value: '', groups, disabled: true });
    expect(select.disabled).toBe(true);
  });

  it('option 選択で value が更新され onchange が呼ばれる', () => {
    let changeCount = 0;
    const select = mountSelect({
      value: '',
      groups,
      placeholder: '選択してください',
      onchange: () => {
        changeCount += 1;
      },
    });
    select.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    flushSync();

    select.value = '103';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();

    expect(changeCount).toBe(1);
    expect(select.value).toBe('103');
  });

  it('ariaInvalid・ariaDescribedby を渡すと select に付く', () => {
    const select = mountSelect({
      value: '',
      groups,
      ariaInvalid: 'true',
      ariaDescribedby: 'problem-0 problem-1',
    });
    expect(select.getAttribute('aria-invalid')).toBe('true');
    expect(select.getAttribute('aria-describedby')).toBe('problem-0 problem-1');
  });

  it('ariaInvalid・ariaDescribedby を渡さなければ属性を出さない', () => {
    const select = mountSelect({ value: '102', groups, ariaLabel: '科目' });
    expect(select.hasAttribute('aria-invalid')).toBe(false);
    expect(select.hasAttribute('aria-describedby')).toBe(false);
  });

  it('undefined を渡しても属性を出さない', () => {
    const select = mountSelect({
      value: '',
      groups,
      ariaInvalid: undefined,
      ariaDescribedby: undefined,
    });
    expect(select.hasAttribute('aria-invalid')).toBe(false);
    expect(select.hasAttribute('aria-describedby')).toBe(false);
  });
});

describe('AccountSelect: 一覧に無い科目の値', () => {
  const hidden = makeAccount('504', '貸倒金', 'expense');

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([false, true])('科目名を区分の中に出す（開いた後：%s）', (open) => {
    vi.spyOn(ledger, 'allAccounts', 'get').mockReturnValue([
      ...groups.flatMap((g) => g.items),
      hidden,
    ]);
    const select = mountSelect({ value: '504', groups, placeholder: '選択' });
    if (open) {
      select.dispatchEvent(new Event('focus'));
      flushSync();
      expect(select.querySelector('optgroup[label="費用"] option[value="504"]')).not.toBeNull();
    }
    const option = select.querySelector<HTMLOptionElement>('option[value="504"]')!;
    expect(option.textContent?.trim()).toBe('504 貸倒金');
    expect(select.value).toBe('504');
  });
});
