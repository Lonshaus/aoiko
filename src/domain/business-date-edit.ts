import type { BusinessDateSelection, BusinessDateSources } from './depreciation';
import { readStoredBusinessDate } from './stored-business-date';
// 書く値で保存済みの値を置き換えた出どころ。undefined はそのまま、空文字列は無し
export function draftBusinessDateSources(
  sources: BusinessDateSources,
  values: { start?: string | undefined; close?: string | undefined },
): BusinessDateSources {
  const { settingStart, settingClose, ...rest } = sources;
  const start = values.start === undefined ? settingStart : readStoredBusinessDate(values.start);
  const close = values.close === undefined ? settingClose : readStoredBusinessDate(values.close);
  return {
    ...rest,
    ...(start !== undefined ? { settingStart: start } : {}),
    ...(close !== undefined ? { settingClose: close } : {}),
  };
}
// 計算に使う開業日・廃業日のうち変わるものの年
export function changedBusinessDateYears(
  before: BusinessDateSelection,
  after: BusinessDateSelection,
): number[] {
  const kept = new Set(
    before.businessStartDates.filter((d) => after.businessStartDates.includes(d)),
  );
  const dates = [...before.businessStartDates, ...after.businessStartDates].filter(
    (d) => !kept.has(d),
  );
  if (before.businessCloseDate !== after.businessCloseDate) {
    for (const d of [before.businessCloseDate, after.businessCloseDate]) {
      if (d !== undefined) {
        dates.push(d);
      }
    }
  }
  return dates.map((d) => Number(d.slice(0, 4)));
}
// 変更後にその年の月割に使われなくなる保存済みの開業日・廃業日
export function retiredBusinessDates(
  before: BusinessDateSelection,
  after: BusinessDateSelection,
): { start?: string; close?: string } {
  const setting = before.startSources.find((s) => s.source === 'setting');
  const close = before.businessCloseDate;
  return {
    ...(setting && !after.startSources.some((s) => s.year === setting.year)
      ? { start: setting.date }
      : {}),
    ...(close !== undefined && after.businessCloseDate?.slice(0, 4) !== close.slice(0, 4)
      ? { close }
      : {}),
  };
}
