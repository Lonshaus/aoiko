import { afterEach, describe, expect, test, vi } from 'vitest';
import { flushSync, mount, unmount, type ComponentProps } from 'svelte';
import { m } from '../../paraglide/messages';
import CsvFormatImportDialog from './CsvFormatImportDialog.svelte';
import { ENCODING_LABEL } from './form-model';

type Entries = ComponentProps<typeof CsvFormatImportDialog>['entries'];
type Entry = Entries[number];

const PLAIN: Entry = {
  displayName: '通常の銀行',
  accountCode: '1130',
  accountName: '普通預金',
  encoding: 'utf-8',
  collides: false,
  duplicates: false,
};

let instance: Record<string, unknown> | undefined;

function mountDialog(
  entries: Entries,
  callbacks: { onconfirm?: () => void; oncancel?: () => void } = {},
): void {
  instance = mount(CsvFormatImportDialog, {
    target: document.body,
    props: {
      open: true,
      entries,
      onconfirm: callbacks.onconfirm ?? (() => {}),
      oncancel: callbacks.oncancel ?? (() => {}),
    },
  });
  flushSync();
}

function items(): HTMLElement[] {
  return Array.from(
    document.body.querySelectorAll<HTMLElement>('[data-testid="csv-format-import-entries"] li'),
  );
}

function button(name: string): HTMLButtonElement {
  const el = document.body.querySelector<HTMLButtonElement>(`button[name="${name}"]`);
  if (el === null) {
    throw new Error(`ボタンが見つからない: ${name}`);
  }
  return el;
}

afterEach(() => {
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  document.body.innerHTML = '';
});

describe('CsvFormatImportDialog', () => {
  test('件数つきの説明と、項目ごとの表示名・勘定科目・文字コードを出す', () => {
    mountDialog([PLAIN, { ...PLAIN, displayName: '二つ目', encoding: 'shift_jis' }]);
    const dialog = document.body.querySelector('[role="alertdialog"]')!;
    expect(dialog.textContent).toContain(m.csv_formats_import_title());
    expect(dialog.textContent).toContain(m.csv_formats_import_desc({ count: 2 }));
    expect(items()).toHaveLength(2);
    expect(items()[0]!.textContent).toContain('通常の銀行');
    expect(items()[0]!.textContent).toContain('1130');
    expect(items()[0]!.textContent).toContain('普通預金');
    expect(items()[0]!.textContent).toContain(ENCODING_LABEL['utf-8']);
    expect(items()[1]!.textContent).toContain(ENCODING_LABEL['shift_jis']);
  });

  test('組み込みとの重なりと自作どうしの重なりは、印と文言を別々に出す', () => {
    mountDialog([
      PLAIN,
      { ...PLAIN, collides: true },
      { ...PLAIN, duplicates: true },
      { ...PLAIN, collides: true, duplicates: true },
    ]);
    const [plain, collides, duplicates, both] = items() as [
      HTMLElement,
      HTMLElement,
      HTMLElement,
      HTMLElement,
    ];
    const collision = m.csv_formats_import_collision();
    const duplicate = m.csv_formats_import_duplicate();
    expect([plain, collides, duplicates, both].map((li) => li.dataset.collision)).toEqual([
      'false',
      'true',
      'false',
      'true',
    ]);
    expect([plain, collides, duplicates, both].map((li) => li.dataset.duplicate)).toEqual([
      'false',
      'false',
      'true',
      'true',
    ]);
    expect(plain.textContent).not.toContain(collision);
    expect(plain.textContent).not.toContain(duplicate);
    expect(collides.textContent).toContain(collision);
    expect(collides.textContent).not.toContain(duplicate);
    expect(duplicates.textContent).toContain(duplicate);
    expect(duplicates.textContent).not.toContain(collision);
    expect(both.textContent).toContain(collision);
    expect(both.textContent).toContain(duplicate);
  });

  test('勘定科目が無い項目は、その旨を赤字で出す', () => {
    mountDialog([PLAIN, { ...PLAIN, accountCode: '9999', accountName: null }]);
    const [present, missing] = items() as [HTMLElement, HTMLElement];
    expect(present.textContent).not.toContain(m.csv_format_account_not_in_chart());
    expect(missing.textContent).toContain(m.csv_format_account_not_in_chart());
    const label = Array.from(missing.querySelectorAll('span')).find(
      (s) => s.textContent === m.csv_format_account_not_in_chart(),
    );
    expect(label?.classList.contains('text-destructive')).toBe(true);
    expect(missing.textContent).toContain('9999');
  });

  test('「追加する」ボタンで onconfirm、「キャンセル」ボタンで oncancel を呼ぶ', () => {
    const onconfirm = vi.fn();
    const oncancel = vi.fn();
    mountDialog([PLAIN], { onconfirm, oncancel });
    expect(button('csvFormatImportConfirm').textContent).toContain(m.csv_formats_import_confirm());
    expect(button('csvFormatImportCancel').textContent).toContain(m.common_cancel());

    button('csvFormatImportConfirm').click();
    flushSync();
    expect(onconfirm).toHaveBeenCalledTimes(1);
    expect(oncancel).not.toHaveBeenCalled();

    button('csvFormatImportCancel').click();
    flushSync();
    expect(oncancel).toHaveBeenCalled();
    expect(onconfirm).toHaveBeenCalledTimes(1);
  });
});
