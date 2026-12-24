// 配偶者・扶養親族の障害の区分の保存・再読込、所得金額調整控除②の反映、および
// 税額の試算が .xtx 出力と同じ純関数（computeIncomeTax）に従うことを見る。

import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { mount, unmount } from 'svelte';
import { db } from '../db/db';
import { m } from '../paraglide/messages';
import { D, formatJPY, toIndexable } from '../lib/decimal';
import { computeIncomeDeductions, computeIncomeTax } from '../tax-schema/2026/income-deductions';
import { salaryIncomeAmount } from '../tax-schema/2026/other-income';

const { default: IncomeDeductions } = await import('./IncomeDeductions.svelte');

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

async function render(): Promise<HTMLElement> {
  container = document.createElement('div');
  document.body.appendChild(container);
  instance = mount(IncomeDeductions, { target: container, props: {} });
  const el = container;
  await waitFor(() => el.querySelector('input[name="deductionNen"]') !== null);
  const yearInput = el.querySelector<HTMLInputElement>('input[name="deductionNen"]')!;
  yearInput.value = '2026';
  yearInput.dispatchEvent(new Event('input', { bubbles: true }));
  await waitFor(() => !saveButton(el).disabled);
  return el;
}

async function remount(): Promise<HTMLElement> {
  unmount(instance!);
  instance = undefined;
  container?.remove();
  container = undefined;
  return render();
}

function saveButton(el: HTMLElement): HTMLButtonElement {
  return Array.from(el.querySelectorAll('button')).find(
    (b) => b.textContent?.trim() === m.income_deductions_save(),
  )!;
}

function type(el: HTMLElement, name: string, value: string): void {
  const input = el.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
  input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function check(el: HTMLElement, text: string): void {
  const label = Array.from(el.querySelectorAll('label')).find((l) =>
    (l.textContent ?? '').includes(text),
  )!;
  const box = label.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
  box.checked = true;
  box.dispatchEvent(new Event('change', { bubbles: true }));
}

function choose(select: HTMLSelectElement, value: string): void {
  select.value = value;
  select.dispatchEvent(new Event('change', { bubbles: true }));
}

function dependentSelect(el: HTMLElement): HTMLSelectElement | null {
  return el.querySelector<HTMLSelectElement>('select[name^="dependent-"][name$="-disability"]');
}

function estimate(el: HTMLElement, label: string): string | undefined {
  const p = Array.from(el.querySelectorAll('p')).find((x) =>
    (x.textContent ?? '').startsWith(label),
  );
  return p?.querySelector('span.font-mono')?.textContent ?? undefined;
}
// 結果欄は「項目名のspan」の直後に「金額のspan」が並ぶ
function resultValue(el: HTMLElement, label: string): string | undefined {
  const name = Array.from(el.querySelectorAll('span')).find((s) => s.textContent?.trim() === label);
  return name?.nextElementSibling?.textContent?.trim();
}

beforeEach(async () => {
  await db.delete();
  await db.open();
});

afterEach(async () => {
  if (instance !== undefined) {
    unmount(instance);
    instance = undefined;
  }
  if (container !== undefined) {
    container.remove();
    container = undefined;
  }
  await db.delete();
});

describe('配偶者・扶養親族の障害の区分', () => {
  test('保存して再読込しても保持され、障害者控除の金額も同じになる', async () => {
    const el = await render();
    check(el, m.income_deductions_spouse_checkbox());
    await waitFor(() => el.querySelector('select[name="spouseDisability"]') !== null);
    const addDependent = Array.from(el.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === m.income_deductions_dependent_add(),
    )!;
    addDependent.click();
    await waitFor(() => dependentSelect(el) !== null);

    choose(el.querySelector<HTMLSelectElement>('select[name="spouseDisability"]')!, 'special');
    choose(dependentSelect(el)!, 'specialCohabiting');
    // 配偶者（特別障害者）40万円＋扶養親族（同居特別障害者）75万円
    await waitFor(
      () => resultValue(el, m.income_deductions_result_disability()) === formatJPY(1_150_000),
    );

    saveButton(el).click();
    await waitFor(() => (el.textContent ?? '').includes(m.income_deductions_saved()));
    const stored = await db.personalDeductions.get(2026);
    expect(stored?.spouse?.disability).toBe('special');
    expect(stored?.dependents[0]?.disability).toBe('specialCohabiting');

    const reloaded = await remount();
    await waitFor(
      () => reloaded.querySelector<HTMLSelectElement>('select[name="spouseDisability"]') !== null,
    );
    expect(
      reloaded.querySelector<HTMLSelectElement>('select[name="spouseDisability"]')!.value,
    ).toBe('special');
    expect(dependentSelect(reloaded)!.value).toBe('specialCohabiting');
    expect(resultValue(reloaded, m.income_deductions_result_disability())).toBe(
      formatJPY(1_150_000),
    );
  });

  test('障害の区分を持たない既存データを読み込むと「なし」で、障害者控除は0円', async () => {
    await db.personalDeductions.put({
      year: 2026,
      socialInsurancePaid: '0',
      smallBusinessMutualAidPaid: '0',
      lifeInsurance: {},
      earthquakeInsurancePaid: '0',
      oldLongTermInsurancePaid: '0',
      medicalExpensePaid: '0',
      medicalInsuranceReimbursement: '0',
      donationAmount: '0',
      casualtyLossDeduction: '0',
      isDisabled: false,
      isSpecialDisabled: false,
      isSingleParent: false,
      isWidow: false,
      isWorkingStudent: false,
      spouse: { totalIncome: '0', age: 40 },
      dependents: [{ id: 'd1', name: '子', age: 15, totalIncome: '0' }],
      updatedAt: 0,
    });
    const el = await render();
    await waitFor(() => dependentSelect(el) !== null);
    expect(el.querySelector<HTMLSelectElement>('select[name="spouseDisability"]')!.value).toBe(
      'none',
    );
    expect(dependentSelect(el)!.value).toBe('none');
    expect(resultValue(el, m.income_deductions_result_disability())).toBe(formatJPY(0));
  });
});

describe('ほかの人が控除を受ける扶養親族と生命保険料控除の特例', () => {
  const claimedBox = (el: HTMLElement) =>
    el.querySelector<HTMLInputElement>('input[name$="-claimedByOther"]');
  const shows = (el: HTMLElement, text: string) => (el.textContent ?? '').includes(text);
  function toggle(box: HTMLInputElement): void {
    box.checked = !box.checked;
    box.dispatchEvent(new Event('change', { bubbles: true }));
  }

  test('チェックは保存して再読込しても残り、注記は条件に合わせて出し入れする', async () => {
    const el = await render();
    expect(shows(el, m.income_deductions_life_insurance_raised_note())).toBe(false);
    Array.from(el.querySelectorAll('button'))
      .find((b) => b.textContent?.trim() === m.income_deductions_dependent_add())!
      .click();
    await waitFor(() => claimedBox(el) !== null);
    // 追加した行の初期値は18歳・所得0
    await waitFor(() => shows(el, m.income_deductions_life_insurance_raised_note()));
    expect(shows(el, m.income_deductions_dependent_claimed_by_other_note())).toBe(false);

    type(el, 'lifeNewGeneral', '120000');
    toggle(claimedBox(el)!);
    await waitFor(() => shows(el, m.income_deductions_dependent_claimed_by_other_note()));
    expect(resultValue(el, m.income_deductions_result_life_insurance())).toBe(formatJPY(60_000));
    expect(resultValue(el, m.income_deductions_result_dependent())).toBe(formatJPY(0));

    saveButton(el).click();
    await waitFor(() => shows(el, m.income_deductions_saved()));
    expect((await db.personalDeductions.get(2026))?.dependents[0]?.claimedByOther).toBe(true);

    const reloaded = await remount();
    await waitFor(() => claimedBox(reloaded)?.checked === true);
    expect(shows(reloaded, m.income_deductions_dependent_claimed_by_other_note())).toBe(true);
    toggle(claimedBox(reloaded)!);
    await waitFor(() => !shows(reloaded, m.income_deductions_dependent_claimed_by_other_note()));
    type(
      reloaded,
      `dependent-${(await db.personalDeductions.get(2026))!.dependents[0]!.id}-age`,
      '23',
    );
    await waitFor(() => !shows(reloaded, m.income_deductions_life_insurance_raised_note()));
    expect(resultValue(reloaded, m.income_deductions_result_life_insurance())).toBe(
      formatJPY(40_000),
    );
  });

  test('値を持たない既存の記録は未チェックで読み込み、保存しても項目を足さない', async () => {
    await db.personalDeductions.put({
      year: 2026,
      socialInsurancePaid: '0',
      smallBusinessMutualAidPaid: '0',
      lifeInsurance: {},
      earthquakeInsurancePaid: '0',
      oldLongTermInsurancePaid: '0',
      medicalExpensePaid: '0',
      medicalInsuranceReimbursement: '0',
      donationAmount: '0',
      casualtyLossDeduction: '0',
      isDisabled: false,
      isSpecialDisabled: false,
      isSingleParent: false,
      isWidow: false,
      isWorkingStudent: false,
      dependents: [{ id: 'd1', name: '子', age: 10, totalIncome: '0' }],
      updatedAt: 0,
    });
    const el = await render();
    await waitFor(() => claimedBox(el) !== null);
    expect(claimedBox(el)!.checked).toBe(false);
    saveButton(el).click();
    await waitFor(() => shows(el, m.income_deductions_saved()));
    const stored = await db.personalDeductions.get(2026);
    expect(stored!.updatedAt).not.toBe(0);
    expect('claimedByOther' in stored!.dependents[0]!).toBe(false);
  });
});

describe('年齢や従事月数に誤りがある人は試算に含めない', () => {
  const shows = (el: HTMLElement, text: string) => (el.textContent ?? '').includes(text);
  const nameEndingWith = (el: HTMLElement, prefix: string, suffix: string) =>
    Array.from(el.querySelectorAll<HTMLInputElement>(`input[name^="${prefix}-"]`))
      .filter((i) => i.name.endsWith(`-${suffix}`))
      .map((i) => i.name);
  // 追加ボタンは同じ文言が並ぶため、見出しと同じ行のものを押す。
  async function addRow(el: HTMLElement, heading: string, prefix: string): Promise<string> {
    const count = nameEndingWith(el, prefix, 'age').length;
    Array.from(el.querySelectorAll('h4'))
      .find((h) => h.textContent?.trim() === heading)!
      .parentElement!.querySelector('button')!
      .click();
    await waitFor(() => nameEndingWith(el, prefix, 'age').length > count);
    return nameEndingWith(el, prefix, 'age')[count]!.replace(/-age$/, '');
  }
  const addDependent = (el: HTMLElement) =>
    addRow(el, m.income_deductions_dependents_title(), 'dependent');
  const addEmployee = (el: HTMLElement) =>
    addRow(el, m.income_deductions_family_employees_title(), 'familyEmployee');
  const expectValue = (el: HTMLElement, label: string, amount: number) =>
    waitFor(() => resultValue(el, label) === formatJPY(amount));

  test('扶養親族の年齢が空欄なら数えず、入力すると数える', async () => {
    const el = await render();
    type(el, 'lifeNewGeneral', '120000');
    const dep = await addDependent(el);
    type(el, `${dep}-age`, '');
    await expectValue(el, m.income_deductions_result_life_insurance(), 40_000);
    expect(shows(el, m.income_deductions_life_insurance_raised_note())).toBe(false);
    await expectValue(el, m.income_deductions_result_dependent(), 0);

    type(el, `${dep}-age`, '10');
    await expectValue(el, m.income_deductions_result_life_insurance(), 60_000);
    expect(shows(el, m.income_deductions_life_insurance_raised_note())).toBe(true);
  });

  test('範囲外の年齢の扶養親族は扶養控除の対象にしない', async () => {
    const el = await render();
    const dep = await addDependent(el);
    type(el, `${dep}-age`, '200');
    await expectValue(el, m.income_deductions_result_dependent(), 0);
    type(el, `${dep}-age`, '17');
    await expectValue(el, m.income_deductions_result_dependent(), 380_000);
  });

  test('誤りのある扶養親族だけを除く', async () => {
    const el = await render();
    const first = await addDependent(el);
    const second = await addDependent(el);
    type(el, `${first}-age`, '');
    type(el, `${second}-age`, '17');
    await expectValue(el, m.income_deductions_result_dependent(), 380_000);
  });

  test('配偶者の年齢が空欄なら配偶者控除を出さない', async () => {
    const el = await render();
    check(el, m.income_deductions_spouse_checkbox());
    await waitFor(() => el.querySelector('input[name="spouseAge"]') !== null);
    type(el, 'spouseAge', '');
    await expectValue(el, m.income_deductions_result_spouse(), 0);
    type(el, 'spouseAge', '40');
    await expectValue(el, m.income_deductions_result_spouse(), 380_000);
  });

  test('専従者の年齢や従事月数が範囲外なら事業専従者控除を出さない', async () => {
    await db.settings.put({ key: 'filingType', value: 'white', updatedAt: 0 });
    await db.accounts.bulkAdd([
      { code: '1130', year: 2026, name: '普通預金', category: 'asset', displayOrder: 130 },
      { code: '4110', year: 2026, name: '売上高', category: 'revenue', displayOrder: 110 },
    ]);
    await db.journalEntries.add({
      id: 'sales',
      date: '2026-05-01',
      year: 2026,
      description: '売上',
      status: 'confirmed',
      source: 'manual',
      createdAt: 0,
      confirmedAt: 0,
    });
    await db.journalLines.bulkAdd(
      (['debit', 'credit'] as const).map((side) => ({
        id: side,
        entryId: 'sales',
        side,
        accountCode: side === 'debit' ? '1130' : '4110',
        amount: '5000000',
        amountIndexed: toIndexable('5000000'),
        taxRate: 0 as const,
        taxIncluded: true,
        invoiceCompliant: false,
      })),
    );
    const el = await render();
    const employee = await addEmployee(el);
    const total = () => estimate(el, m.income_deductions_result_family_employee());
    type(el, `${employee}-age`, '30');
    type(el, `${employee}-monthsWorked`, '12');
    await waitFor(() => total() === formatJPY(500_000));
    type(el, `${employee}-age`, '200');
    await waitFor(() => total() === undefined);
    type(el, `${employee}-age`, '30');
    type(el, `${employee}-monthsWorked`, '13');
    await waitFor(() => total() === undefined);
    type(el, `${employee}-monthsWorked`, '12');
    await waitFor(() => total() === formatJPY(500_000));
  });

  test('年齢が範囲外の専従者は配偶者控除を打ち消さず、注記も出さない', async () => {
    const el = await render();
    check(el, m.income_deductions_spouse_checkbox());
    await waitFor(() => el.querySelector('input[name="spouseAge"]') !== null);
    type(el, 'spouseAge', '40');
    const employee = await addEmployee(el);
    choose(el.querySelector<HTMLSelectElement>(`select[name="${employee}-relation"]`)!, 'spouse');
    type(el, `${employee}-monthsWorked`, '12');
    type(el, `${employee}-age`, '200');
    await expectValue(el, m.income_deductions_result_spouse(), 380_000);
    expect(shows(el, m.income_deductions_family_employee_spouse_excluded_note())).toBe(false);
    type(el, `${employee}-age`, '40');
    await expectValue(el, m.income_deductions_result_spouse(), 0);
    expect(shows(el, m.income_deductions_family_employee_spouse_excluded_note())).toBe(true);
  });
});

describe('所得金額調整控除②の反映', () => {
  test('給与収入100万円＋公的年金等30万円：合計所得金額は 16万円＋30万円', async () => {
    const el = await render();
    check(el, m.income_deductions_salary_checkbox());
    await waitFor(() => el.querySelector('input[name="salaryPaidAmount"]') !== null);
    type(el, 'salaryPaidAmount', '1000000');
    type(el, 'publicPensionAmount', '300000');
    // ②がなければ 26万円＋30万円＝56万円
    await waitFor(
      () => estimate(el, m.income_deductions_combined_total_income_label()) === formatJPY(460_000),
    );
  });
});

describe('税額の試算は .xtx 出力と同じ計算（外国税額控除・災害減免額・申告納税額の百円未満切捨て）', () => {
  test('試算欄の数字が computeIncomeTax と一致する', async () => {
    const el = await render();
    check(el, m.income_deductions_salary_checkbox());
    await waitFor(() => el.querySelector('input[name="salaryPaidAmount"]') !== null);
    type(el, 'salaryPaidAmount', '5000000');
    type(el, 'salaryWithholdingTax', '100000');
    type(el, 'foreignTaxCreditAmount', '10000');
    type(el, 'disasterExemptionAmount', '2000');

    const salary = salaryIncomeAmount(2026, D(5_000_000));
    const deductions = computeIncomeDeductions(2026, {
      legalTotalIncome: salary,
      totalIncomeEtc: salary,
      socialInsurancePaid: D(0),
      smallBusinessMutualAidPaid: D(0),
      lifeInsurance: {},
      earthquakeInsurancePaid: D(0),
      oldLongTermInsurancePaid: D(0),
      medicalExpensePaid: D(0),
      medicalInsuranceReimbursement: D(0),
      donationAmount: D(0),
      casualtyLossDeduction: D(0),
      isDisabled: false,
      isSpecialDisabled: false,
      isSingleParent: false,
      isWidow: false,
      isWorkingStudent: false,
      dependents: [],
    });
    const tax = computeIncomeTax(
      2026,
      salary.minus(deductions.total),
      { foreignTaxCreditAmount: D(10_000), disasterExemptionAmount: D(2_000) },
      D(100_000),
    );
    // 外国税額控除は復興特別所得税の後に引くため、旧計算（税額控除に含めて復興税を算定）とは異なる
    expect(tax.taxTotal.minus(10_000).minus(100_000).toString()).not.toBe(
      tax.filingTaxDue.toString(),
    );

    await waitFor(
      () =>
        resultValue(el, m.income_deductions_result_net_tax_due()) === formatJPY(tax.filingTaxDue),
    );
    expect(resultValue(el, m.income_deductions_result_income_tax())).toBe(
      formatJPY(tax.baseIncomeTax),
    );
    expect(resultValue(el, m.income_deductions_result_surtax())).toBe(
      formatJPY(tax.reconstructionSurtax),
    );
    expect(resultValue(el, m.income_deductions_result_final_tax())).toBe(formatJPY(tax.taxTotal));
  });
});
