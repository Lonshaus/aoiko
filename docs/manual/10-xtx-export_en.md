# 10. `.xtx` export

Generate an e-Tax `.xtx` file and load it into e-Tax software (download edition).

**Language**: [日本語](10-xtx-export.md) | **English** | [繁體中文](10-xtx-export_zh-TW.md)

> **By the end of this chapter you can**
> - Export the tax return (KOA020) + the matching statement — blue-return financial statements (KOA210) or, for white return, the income/expense breakdown statement (KOA110) — into one `.xtx`
> - If real estate income is entered, the real-estate financial statements (KOA220 for blue, KOA130 for white) are attached to the same `.xtx` too (see [14. Income & tax deductions](14-income-deductions_en.md))
> - Load the exported `.xtx` into e-Tax software (download edition)
> - Understand what aoiko fills (the business part, plus income deductions and tax if [14. Income & tax deductions](14-income-deductions_en.md) is filled in) vs. what you complete in e-Tax
>
> **Prerequisites**: Basic info and filer info from [01. Initial setup](01-setup_en.md), the carryover entry from [09. Prior-period carryover](09-carryover_en.md), year-end depreciation from [08. Depreciation](08-depreciation_en.md), and confirmed journal entries for the year.

## 1. What `.xtx` is

`.xtx` is the XML filing-data file that **e-Tax software (download edition)** accepts via "組み込み" (load). Per the **NTA official W3C XSD** (from e-tax19 "XML schema"), aoiko bundles the following into one `.xtx`:

- **KOA020-024**: tax return, pages 1 and 2 (第一表・第二表)
- **KOA210-012**: blue-return financial statements (general), or **KOA110-013**: income/expense breakdown statement (general) for white return — decided by **Settings > Filer info > Filing type**
- **KOA220-009**: blue-return financial statements (real estate income), or **KOA130-010**: income/expense breakdown statement (real estate income) — attached alongside the business statement above only when **Settings > Use real estate income** is on and real estate income has been entered in [14. Income & tax deductions](14-income-deductions_en.md)
- **TEA060**: filing/transmission slip
- **Procedure code**: `RKO0010` (income tax & special reconstruction income tax return)

> **About bad debt write-offs and the allowance for doubtful accounts for real estate income**: the blue-return real estate statement (KOA220) has no dedicated field for these two accounts, so they're written into the form's own "additional item" slot (capped at 5 entries). The white-return breakdown statement (KOA130) has a dedicated "貸倒金" (bad debt write-off) field, so that one is written directly there, and "貸倒引当金繰入額（不動産）" (provision to the allowance for doubtful accounts) is written to the additional-item slot (one entry only). The individually valued allowance for doubtful accounts has no blue-return requirement (Income Tax Act Art. 52(1)), so it's a deductible expense on a white return too as long as it's a business-scale rental (see [14. Income & tax deductions](14-income-deductions_en.md)).

> **e-Tax software (web edition) does NOT support loading the income-tax procedure (RKO0010).** Use the **download edition** (per-tax module install required). The Return Preparation Corner (確定申告書等作成コーナー) does not support loading `.xtx`.

## 2. What aoiko's `.xtx` includes / excludes

aoiko handles **business profit and loss**. The `.xtx` carries the financial statements, the **business part** of the tax return, plus the **filer info** required to submit.

### Included

| Form | Source |
|---|---|
| Filer info (tax office, user identification number, name, place for tax payment) | Settings > Filer info |
| Tax return p.1: place-for-tax-payment type (when a residence or business office is the place for tax payment) | Settings > Filer info (type of place for tax payment) |
| Address and business office location on the financial statements | Settings > Filer info (business income statements: address and business office location; the address field of the real-estate financial statements takes the place for tax payment, as the form requires) |
| Tax return p.1: business (営業等) revenue | PL (sales) |
| Tax return p.1: business income (①) | PL (after expenses; blue return further subtracts the blue-return special deduction. When the home-worker special provision under Special Taxation Measures Act Art. 27 ([14. Income & tax deductions](14-income-deductions_en.md)) applies, the expenses are the special-provision expenses, which already include family employee salary/deduction: total revenue − special-provision expenses, and for a blue return also − the blue-return special deduction) |
| Tax return Tables 1 and 2: interest, dividends, capital gains, occasional income | Written automatically when entered in [14. Income & tax deductions](14-income-deductions_en.md) (including "Matters concerning capital gains and occasional income" and the breakdown of income for occasional income on Table 2). Capital gains taxed together with other income (including sales of fixed assets) and combinations that need a loss offsetting statement cannot be written, and the screen shows the reason |
| Financial statements and breakdown statements: items newly notified | Notices entered on the Income & tax deductions screen ([14. Income & tax deductions § 5](14-income-deductions_en.md#5-filing-notices)) |

**Blue return** (statement: blue-return financial statements, KOA210)

| Form | Source |
|---|---|
| Tax return p.1: blue-return special deduction amount | PL + deduction type (whether cash-basis applies and total revenue two years prior also feed the eligibility check; [14. Income & tax deductions](14-income-deductions_en.md)) |
| Statements p.1 P/L (incl. pre-deduction / deduction / post-deduction amounts) | PL + deduction type. When the home-worker special provision applies, "pre-deduction income" = total revenue minus special-provision expenses, "deduction" = the blue-return special deduction above, and "income" = the difference between them (matching the tax return's business income) — this no longer matches the ordinary Reports P/L |
| Statements p.2 monthly sales & purchases | Monthly (purchases = COGS only) |
| Statements p.2 depreciation schedule | Per-asset depreciation and ending balance ([08. Depreciation](08-depreciation_en.md)). Assets that used the small-asset special provision (Special Taxation Measures Act Art. 28-2) this year are grouped into one row (Special Taxation Measures Act Basic Directive 28-2-3; [08. Depreciation § 4](08-depreciation_en.md#4-fixed-assets-table-columns)). An asset that exceeded the annual ¥3,000,000 cap or turned out ineligible is shown individually with the method "定額法" (straight-line) or "定率法" (declining-balance) |
| Statements p.4 balance sheet | BS |

**White return** (statement: income/expense breakdown statement, KOA110)

| Form | Source |
|---|---|
| Breakdown statement p.1: revenue, expense by category, pre-family-deduction income | PL. When the home-worker special provision applies, "pre-family-deduction income" = total revenue minus special-provision expenses, "family deduction" = 0, and "income" = the difference between them (matching the tax return's business income) |
| Tax return: family employee deduction | Computed and output by aoiko (see the note below) |

> White return has no balance sheet or monthly-sales fields (the breakdown statement itself has no such sections). Family employee salary and the allowance for doubtful accounts (lump-sum valuation) require a blue return, so they're excluded from the breakdown statement output and from the income calculation too (see "Completed in e-Tax" below). The allowance for doubtful accounts (individual valuation) is a deductible expense on a white return too, so it's written to the additional-item slot (capped at 5 entries) as an expense with no fixed field.

### Completed in e-Tax

| Item | How to complete |
|---|---|
| **Income deductions** (basic, spouse, social insurance, medical, etc.) | Output automatically if entered in [14. Income & tax deductions](14-income-deductions_en.md); otherwise enter in e-Tax |
| **Total income, taxable income, tax calculation** | Same as above (computed and output by aoiko when deductions are entered; otherwise auto-computed in e-Tax) |
| **Attachments** (medical detail, deduction certificates, etc.) | Attach in e-Tax |
| **Consumption tax return** (the 30% special provision, and simplified taxation for a filer who actually runs multiple business categories) | Prepare separately in e-Tax (aoiko gives estimates only; general taxation, the 20% special provision, and simplified taxation have `.xtx` export: [§ 5](#5-consumption-tax-general--20-special-provision--simplified-taxation-xtx-export), [07. Consumption tax](07-consumption-tax_en.md)) |
| **Basis for the allowance for doubtful accounts (lump-sum valuation)** ("total receivables" and "deductible limit" on page 2 of the financial statement) | Enter in e-Tax (aoiko does not track per-debtor receivable balances, so both boxes are output blank; the addition itself is still output) |
| **Schedule of allowance for doubtful accounts (individual valuation)** | Prepare in e-Tax (it needs the statutory ground and the expected recoverable amounts, which aoiko does not hold, so aoiko does not generate it) |
| **Detail rows that did not fit the form's fields** (depreciation schedule, real estate income breakdown, payees of rent, loan interest and professional fees, family employees) | Rows beyond the number of rows the form provides are not written to the `.xtx`. After the export, the same screen lists them, so add those rows in e-Tax |
| **Notices that did not fit the "Items newly notified" section** (the part beyond 4 numbered notices or 3 valuation and depreciation method details, and real estate notices when the real estate income statement is not exported) | Not written to the `.xtx`. After the export, the same screen lists them, so submit the notice form separately ([14. Income & tax deductions § 5](14-income-deductions_en.md#5-filing-notices)) |

> **White return family employee deduction**: under Income Tax Act Art. 57(3), the deduction is the **lower** of (¥860,000 for a spouse / ¥500,000 for another relative, flat) and (pre-deduction business income etc. ÷ (number of family employees + 1)). aoiko computes this amount and outputs it on the tax return, satisfying the Art. 57(5) statement requirement. The family employee's name, relationship, and months worked are output on the second table (up to two people; the My Number and date of birth are not output, so add them in e-Tax). When the home-worker special provision (Special Taxation Measures Act Art. 27) applies, blue-return family employee salary and the white return family employee deduction are already included in the special-provision expenses, so they are not subtracted again on the business-income side — the deduction/salary field there is output as ¥0 (the NTA's position isn't published, so aoiko follows this reading of Income Tax Act Art. 57(1) (blue-return family employee salary included in necessary expenses) and Art. 57(3) (white return deduction "deemed a necessary expense")). In this case too, the family employee's name, relationship, and months worked are recorded on the second table, and this does not affect the deduction on the business-scale real estate income side.
>
> **A provision to the allowance for doubtful accounts isn't valid without its supporting statement.** Under Income Tax Act Art. 52(4), stating the basis of the addition calculation on the tax return is a condition for the allowance to apply at all (for individual allowances, that basis must also be retained, per Enforcement Order Art. 144(2) and Enforcement Regulation Art. 36). aoiko outputs the addition amount, but not the statement items or retained records behind it — complete those in e-Tax as shown above. The same note appears in the journal entry form when you post to the relevant account.

> The baseline division of labor is common to accounting software: the software produces bookkeeping, statements, and business income; the rest is completed by the filer in e-Tax at filing time. aoiko additionally outputs income deductions and tax when [14. Income & tax deductions](14-income-deductions_en.md) is filled in.

## 3. Export steps

### 3-1. Pre-export checklist

1. **Settings > Filer info** has tax office, user identification number, name, place for tax payment (export is blocked if missing; when the place for tax payment is not your domicile, the address is also required). Export is also blocked when a value you entered is incorrect or a saved value cannot be read, and "The filer info, business name or invoice registration number contains an incorrect or unreadable value. Fix it under Filer info and Basic info in Settings." appears. The items checked are as follows.
   - The format of the user identification number, postal code, and tax office code
   - Whether the name, place for tax payment, address, business office location, tax office name, business name, and invoice registration number can be read
2. **Settings > Filing type** matches your actual filing (blue or white return)
3. For blue return, **Settings > Filer info (for e-Tax submission) > Deduction type** is correct (three tiers from tax year 2027 (Reiwa 9) on — ¥750,000 / ¥650,000 / ¥100,000; ¥650,000 / ¥550,000 / ¥100,000 for tax year 2026)
4. All journal entries for the year are **confirmed**
5. The **carryover entry** ([09. Prior-period carryover](09-carryover_en.md)) exists dated `{year}-01-01` (in your first year, created by hand)
6. **Depreciation entries** generated at year end ([08. § 3](08-depreciation_en.md#3-year-end-depreciation-entry-generation))
7. For blue return, Reports > Balance sheet shows **assets = liabilities + equity** (no imbalance warning). White return's breakdown statement has no balance sheet, so this check doesn't apply
8. If there's real estate income, the real estate income section in [14. Income & tax deductions](14-income-deductions_en.md) is filled in and saved (export is refused otherwise — this figure determines the cap on the blue-return special deduction, so aoiko never outputs a guessed amount in its absence)
9. The amounts on the Deductions screen and in the fixed assets (real estate) in Settings are whole numbers of yen (the `.xtx` cannot be exported if an amount cannot be read or has a decimal part; correct it to a whole number of yen and save. Fixed assets (real estate) count only when real estate income is enabled in Settings)
10. When real estate income is enabled, no property detail of the fixed assets (real estate) in Settings has an item that cannot be read as text (the `.xtx` cannot be exported otherwise; open the property detail, check it, and save)
11. For a blue return, no balance sheet account is left over from the additional-account fields (accounts without a field on the form, such as accumulated depreciation or your own custom accounts, go into the additional-account fields, with a limit of 5 asset accounts and 12 liability and equity accounts. Beyond that the `.xtx` cannot be exported, and the accounts that don't fit are listed)

When you press the export button, if any of the following applies, aoiko creates no `.xtx` and stops with the reason shown at the top of the screen. They are checked in this order.

- The target year has an amount of ¥100 trillion or more, or an unreadable amount: "Items with an amount of ¥100 trillion or more, or an unreadable amount: {count}. Reverse with correcting entries:" appears, followed by the list of items
- A saved income-deduction field or fixed asset holds a value that cannot be read, or cannot be calculated: "Cannot export. Saved values that cannot be read (fix in Settings or on the input screen):" appears, followed by the list
- A saved business start or closing date, or the date of an opening entry with no substitute start date in that year, cannot be read: export stops even if there are no fixed assets. The list under "Cannot export. Saved values that cannot be read…" above includes a message such as "The saved business start date "…" cannot be read as a date, so the annual limit for the small depreciable asset special rule cannot be calculated. Fix it under "Business start and closing dates" in Settings."
- Income taxed together with other income has a combination that cannot be written: capital gains (the attachment KOC020 is needed), a loss in business, real estate or capital gains together with capital gains or occasional income (the loss offsetting statement is needed), an undecidable allocation of losses on assets not ordinarily necessary for living, a fixed asset sold this year whose capital gain cannot be calculated, or an empty payer name for occasional income. The reason is shown (see [14. Income & tax deductions](14-income-deductions_en.md))
- When assembling the file, an amount cannot be read or has 16 digits or more: "Cannot export: an amount cannot be written to the .xtx file (item <tag>). Check that it has 15 digits or fewer" appears. A calculated amount with a decimal part is output as an integer with the fractional part dropped and does not stop the export (a decimal in an amount saved on the Deductions screen or in fixed assets (real estate) stops the export before this, as in item 9)

After a successful export, a notice appears at the top of the screen if any of the following applies.

- Family employees, depreciable assets, properties, or payees that exceeded the row limit of a detail field: they are not written to the .xtx details but are included in the totals. "Detail rows over a field's row limit, not written to the .xtx: <list of forms, fields and items>. Please enter manually in e-Tax." appears
- Notices that did not fit the "Items newly notified" section: "Notices that did not fit in the 'Items newly notified' section: <list>. Submit the notice form separately." appears. The export itself is not blocked
- An asset whose undepreciated balance when put into business use exceeds its acquisition cost: the asset name and how to fix it are shown ([08. Depreciation § 2-3](08-depreciation_en.md#2-3-converted-assets-personal-use-converted-to-business-use))

### 3-2. File name

aoiko generates a file named `aoiko-{year}.xtx`.
<!-- only:browser -->
It's saved to your browser's Downloads folder.
<!-- /only -->
<!-- only:native -->
On desktop, a save dialog opens to choose the destination; on iPad/iPhone it's saved inside the app's own storage area, retrievable from the Files app etc.
<!-- /only -->

> **About tax year 2026 (Reiwa 8)**: the income-tax e-Tax module for tax year 2026 (Reiwa 8) is not released until the filing period (2027).

## 4. Loading into e-Tax software (download edition)

**Important**: **final review of the filing content is your responsibility**.

1. Launch the download edition and **install the income-tax year module** (if not installed)
2. **Select the user** → **"申告・申請等"**
3. **"組み込み"** → choose aoiko's `.xtx`
4. Confirm all 3–4 forms (return, statement, the real-estate statement if applicable, slip) reach "組み込み" status
5. Use **"帳票編集"** to verify (going through each page is recommended):
   - Blue return: statements p.1 P/L, p.2 monthly figures and depreciation schedule, and p.4 balance sheet match aoiko's reports and fixed-asset list (when the home-worker special provision applies, the statement's "pre-deduction income" won't match the Reports P/L's [pre-special-provision] business income — that's expected. Also confirm the small-asset summary row and any individually-shown ineligible assets match the fixed-asset list)
   - White return: the breakdown statement's revenue, expense categories, and pre-family-deduction income match aoiko's reports (same caveat when the home-worker special provision applies)
   - Tax return p.1: business revenue, business income (blue return only: the blue-return deduction), name, place for tax payment, tax office are correct
6. Enter remaining items in e-Tax (if [14. Income & tax deductions](14-income-deductions_en.md) is filled in, deductions and tax are already output; what remains is unentered deductions)
7. **If loading errors out**: see [§ 6. Common errors](#6-common-errors).

## 5. Consumption tax (general / 20% special provision / simplified taxation) `.xtx` export

This is a **separate file and separate procedure** from the income-tax `.xtx` above (procedure `RKO0010`). Load it into e-Tax separately, once the consumption-tax period (calendar year) is finalized.

### Coverage

- **General taxation uses procedure `RSH0010`** (consumption tax and local consumption tax filing, general form); **the 20% special provision and simplified taxation use procedure `RSH0030`** (simplified-taxation form):
  - **General taxation** (`RSH0010`): the consumption tax return (general form) + Attachments 1-3 and 2-3. Non-taxable sales, export-exempt sales, import consumption tax, and reverse-charge purchases are totaled from the tax categories on your entries; when the taxable-sales ratio is below 95% or taxable sales exceed ¥500 million, Attachment 2-3 uses the credit method chosen in Settings → Consumption tax (individual attribution or proportional allocation)
  - **20% special provision** (`RSH0030`): the consumption tax return (simplified-taxation form) + Attachment 6 (transitional measure for tax credits). Attachment 6 carries through the rate-specific (7.8% / 6.24%) tax on sales returns/discounts entered in the Reports' "Consumption tax" section as-is (0 if not entered). This provision uses this form structure even if you have not formally elected simplified taxation (per the NTA's dedicated guide)
  - **Simplified taxation** (`RSH0030`): the consumption tax return (simplified-taxation form) + Attachments 4-3 and 5-3. When a fixed-asset sale's 4th category differs from your set category, the per-category fields on Attachment 5-3 are filled in from the Consumption Tax Act Enforcement Order Art. 57 two-category computation (principle method or the 75% rule)
- **Only general taxation, the 20% special provision, and simplified taxation are supported.** The 30% special provision is not yet supported for form output (see [07. Consumption tax](07-consumption-tax_en.md)). Simplified taxation for a filer who actually runs multiple business categories is also not supported
- The consumption tax `.xtx` can be exported for taxable periods ending on or before March 31, 2027. The new forms for taxable periods ending on or after April 1, 2027 are not supported
- Sales returns/discounts are already netted into the taxable base in aoiko's aggregation, so the corresponding attachment field won't show them as a separate line (except the 20% special provision's Attachment 6, which does show the entered rate-specific returns/discounts as a separate line)

### Export steps

1. Set **Settings > Consumption tax** to **"Taxable business"** (for simplified taxation, also choose **"Simplified taxation"** and the **"Simplified taxation category"**)
2. Fill in **Settings > Filer info** (tax office, user identification number, name, place for tax payment)
3. On the Reports page > **"Consumption tax"** section, confirm the desired method appears in the method list
4. Click **"Export general-taxation .xtx"**, **"Export 20% special provision .xtx"**, or **"Export simplified-taxation .xtx"** (filename `aoiko-shohi-{year}.xtx`; for general taxation and simplified taxation, an interim filing is `aoiko-shohi-{year}-interim.xtx`)

While the year on the Reports screen is outside 2020–2099, these buttons (including the ones for interim filing) cannot be pressed. After you press one, if any of the following applies, aoiko creates no `.xtx` and stops with the reason shown in the "Consumption tax" section.

- The consumption tax actually paid as an interim payment this year holds an unreadable value: "Enter the amount as a number of 0 or more (e.g. 5000)" appears. This check is always made for the 20% special provision, and for general taxation and simplified taxation only when exporting the annual return (not when exporting an interim filing). For an amount of ¥100 trillion or more, "The amount is too large. Enter an amount under ¥100 trillion" appears.
- The filer info, business name or invoice registration number contains an incorrect or unreadable value ([§ 3-1](#3-1-pre-export-checklist))
- The target year has an amount of ¥100 trillion or more or an unreadable amount, or the consumption tax settings hold an unreadable value: the list of the items or values concerned appears
- The consumption tax settings hold an amount of ¥100 trillion or more: this covers the base-period and specified-period taxable sales, the consumption tax on sales returns and allowances (7.8% and 6.24% portions), and the tax on specified small-asset transfers. "Cannot export. Saved amounts of ¥100 trillion or more (fix in Settings or on the input screen):" appears, followed by the list. If an unreadable value is also present, its notice appears alongside this one
- Assembling the file failed: the cause appears
- Exporting general or simplified taxation for a taxable period (for an interim filing, the target period) that ends on or after April 1, 2027: "The consumption-tax .xtx cannot be exported for periods ending on or after April 1, 2027 because the new forms are not supported yet." appears
- The consumption tax of the exported period includes a 1% line, a 1% import consumption tax line, or a line with a rate other than 10%, 8% or 1% (0% aside): "The .xtx cannot be exported because <count> line(s) have a rate the form cannot hold. Please check the rates of the entries." appears. This applies to every consumption tax export, including the 20% special provision

### Loading into e-Tax software (download edition)

Separately from income tax, install the **consumption tax year module** first, then load it. The steps mirror [§ 4](#4-loading-into-e-tax-software-download-edition) ("load" → select file → review the numbers in form editing).

## 6. Common errors

| Error (e-Tax) | Likely cause |
|---|---|
| An error saying the file cannot be loaded | Filer info not entered, or loaded into the wrong year module |
| Wrong file format | A non-`.xtx` file was loaded |
| Form mismatch | aoiko's built-in form definitions (generated from the XSD) are out of date for the current year |
| Wrong digit/format | A negative amount, etc.; review journal entries. If there is an unreadable amount or one with 16 digits or more, aoiko stops before exporting and shows "Cannot export: an amount cannot be written to the .xtx file" ([§ 3-1](#3-1-pre-export-checklist)) |

## 7. Next steps

- Lock the year after filing → [06. Reports § 8](06-reports_en.md#8-year-lock-filed)
- Found a mistake after filing → [12. Amended filing](12-amended_en.md)
- Take a backup → [11. Backup and restore](11-backup_en.md)