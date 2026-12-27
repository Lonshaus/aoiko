import { afterEach, describe, expect, test } from 'vitest';
import { flushSync, mount, unmount } from 'svelte';
import type { BusinessDateSources } from '../domain/depreciation';
import { m } from '../paraglide/messages';
import BusinessDatesSummary from './BusinessDatesSummary.svelte';

let container: HTMLElement | undefined;
let instance: Record<string, unknown> | undefined;

function render(sources: Partial<BusinessDateSources> = {}): string {
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(BusinessDatesSummary, {
    target: container,
    props: {
      sources: { openingStartByYear: new Map(), invalidOpeningDates: [], ...sources },
    },
  });
  flushSync();
  return container.textContent ?? '';
}

afterEach(() => {
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  container?.remove();
  container = undefined;
});

describe('BusinessDatesSummary', () => {
  test('開業日が無ければ「未設定（通年扱い）」を示し、廃業日の行は出さない', () => {
    const text = render();
    expect(text).toContain(m.settings_business_dates_effective_none());
    expect(text).not.toContain(m.settings_business_dates_effective_close({ date: '' }));
  });

  test('年ごとの開業日と出どころ、有効な廃業日を示す', () => {
    const text = render({
      openingStartByYear: new Map([[2023, '2023-05-01']]),
      settingStart: { value: '2026-07-01', valid: true },
      settingClose: { value: '2026-12-31', valid: true },
    });
    expect(text).toContain(
      m.settings_business_dates_effective_row({
        year: 2023,
        date: '2023-05-01',
        source: m.settings_business_dates_source_opening_entry(),
      }),
    );
    expect(text).toContain(
      m.settings_business_dates_effective_row({
        year: 2026,
        date: '2026-07-01',
        source: m.settings_business_dates_source_setting(),
      }),
    );
    expect(text).toContain(m.settings_business_dates_effective_close({ date: '2026-12-31' }));
  });

  test('読めない開業仕訳の日付は 40 文字までを示す', () => {
    const value = 'x'.repeat(50);
    const text = render({ invalidOpeningDates: [value] });
    expect(text).toContain(
      m.settings_business_dates_opening_entry_unreadable({ value: value.slice(0, 40) }),
    );
    expect(text).not.toContain(value);
  });
});
