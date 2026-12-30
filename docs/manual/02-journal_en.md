# 02. Creating journal entries

Creating entries with simple input or debit and credit input, browsing/searching the journal list, and reversing entries.

**Language**: [日本語](02-journal.md) | **English** | [繁體中文](02-journal_zh-TW.md)

> **By the end of this chapter you can**
> - Record expenses, income and money movements without bookkeeping terms
> - Enter multi-line journal entries with debits and credits
> - Filter the journal list by year / month / description / amount / vendor
> - Reverse a confirmed entry with a reversing entry
>
> **Prerequisites**: [01. Initial setup](01-setup_en.md) is done (trade name, tax year, and any subaccounts you need).

## 0. Recording with simple input

The entry area on the Home screen comes in two forms, "**Simple**" and "**Debit and credit**". Both write the same kind of journal entry into the same books. With simple input you do not have to think about debits and credits: answer what you did, what it was for, how it was paid, and when and how much, and the entry is put together for you.

### 0-1. Switching the input method

The switch is beside the heading of the entry area on the Home screen. Books with no entries yet start with "Simple", and books that already have entries start with "Debit and credit". After that, the one you switch to is remembered, and in backups it is part of "Business and filing settings".

- Switching in the middle of an input carries what you entered over to the other form
- Input that is complete in simple input goes into debit and credit input as it is. If you add it without changes, the entry is the same as the one simple input would add
- Input that is not complete yet carries only the date, description, amount and photos, and the accounts are left empty. When the screen sent you to debit and credit input and you had chosen a payment or receiving method, that account is carried too. The rest is listed at the top as what is still undecided and the entry details, so you can enter it from there. For a purchase that can be a fixed asset, adding the entry with a fixed asset account leaves it waiting to be registered
- When you change a carried line, "**In simple input: …**" appears below it. "**Put this line back as in simple input**" restores it. A line removed with × disappears without any note
- If you switch back to simple input without changing anything, it returns to the state before the switch. If you changed only the date, description or amount, what you chose and answered is kept
- What simple input cannot show cannot be carried over, and "**Discard and switch**" asks you to confirm. This happens when you changed something other than the date, description or amount after carrying over input that was not complete (including different debit and credit amounts), when there is a department tag, several lines and so on, or while you are entering the payment of an invoice
- Switching with the "**Debit and credit**" button at the bottom of simple input, or with "**Open debit and credit input**" in a notice, applies to that transaction only. The remembered input method does not change, and the next time you open Home it is used again

### 0-2. Recording an expense or income

On a wide screen all the steps are shown down one page. On a narrow screen they are shown one at a time, and you move with "**Next**" and "**Back**".

1. Under "**What do you want to record?**" choose "**Expense**", "**Income**" or "**Money movement**"
2. Type into "**Name of the item**" and pick a suggestion (e.g. `train`, `stationery`). Answer any question that appears (business only or also private, and so on)
3. Choose how it was paid or received
4. Enter the date, description, amount (tax included) and so on
5. Check the sentence under "**Is this right?**" and the "**Entry to be added**", then press "**Add entry**"

Nothing is written to the books until you press "Add entry". Pressing Enter in a field does not add it either. When something is missing, the confirmation step lists it. Press "**Clear**" to start over.

An expense has these four ways to pay. For an account with registered subaccounts you can also choose which one.

| What you choose | Meaning | Credit side of the entry |
|---|---|---|
| Business cash | Cash kept for the business | 現金 (Cash) |
| Business bank account | The bank account for the business | 普通預金 (Ordinary deposit) |
| Business card | Debited from the account later | 未払金 (Other payables) |
| My own money | Personal cash, account or card | 事業主借 (Owner's loan to the business) |

For income, choose "Business cash", "Business bank account" or "My own account or cash" (not used for the business). For a new sale or other income such as miscellaneous income you can also choose "Not received yet" (accounts receivable).

Step 4 shows these fields and questions, depending on the transaction.

- **Consumption tax rate**: the rate that goes with the suggestion is selected. Choose another if your statement shows otherwise
- **Did you receive a qualified invoice?**: asked only for a taxable business using the standard method, when the answer changes the consumption tax. The entry cannot be added without an answer. For a payment that needs no invoice, such as public transport under 30,000 yen, choose the reason ([07. § 3](07-consumption-tax_en.md#3-transitional-measure-purchases-without-qualified-invoice))
- **Business use (%)**: appears for things also used privately, and for accounts with a default home-office ratio. When you answered "Business only", the default ratio is not filled in. The rest is booked as 事業主貸
- **Fixed asset questions**: for a purchase that may be a fixed asset, you are asked whether it is for the business only, whether one item (one set) costs 100,000 yen or more, and so on. When it is booked as a fixed asset, "**Register as a fixed asset**" after adding takes you to the fixed assets section in Settings ([08. Depreciation](08-depreciation_en.md))
- **Photos**: you can attach a receipt ([§ 1-7](#1-7-attaching-a-receipt-photo))

If you need an account you switched off, press "**Show it again and use it**" before adding. After adding, "**Save as frequent item**" lets you call up the same transaction next time.

#### Kinds of income

When you choose a sale, you are asked "**Which kind of income is this?**".

| What you choose | What is recorded |
|---|---|
| Payment for an invoice you issued | Pick the invoice and enter the amount you received. You can also enter the tax withheld and the fee deducted. An entry is added and the receivable balance of that invoice goes down. Part payments are possible, but not more than the balance |
| Payment for a sale already recorded | An entry collecting the receivable is added. The balance under "Receivables & payables" in Reports does not change |
| Balance of a job paid partly in advance | The advance received earlier plus this payment become the sale |
| A new sale | This payment (plus any tax withheld) becomes the sale |

### 0-3. Recording a money movement

Under "Money movement", choose one of these.

- Card bill debited, took living money, put your own money in
- Withdrew cash, paid cash into the account
- Moved between business accounts (only when 普通預金 has two or more subaccounts)
- Received a loan, repaid a loan (principal and interest are entered separately)
- Got a refund for a purchase, refunded a customer

"Paid a security deposit", "Paid on behalf of a client" and "Charged a prepaid card" show the reason and lead you to debit and credit input.

Some expenses and income are not recorded with simple input either, and you are told where to go instead: opening setup for payments made before the business opened, and debit and credit input for transactions that need separate lines. Item and quantity, department tags, tax categories and tax-exclusive input also belong to debit and credit input.

When you pay social insurance or life insurance premiums, donations, medical costs and the like with business money, they are recorded as 事業主貸, not as an expense. Enter the deduction separately on the income deductions screen, which the notice links to. When you paid with your own money, no entry is needed.

### 0-4. Finding the item

"Name of the item" accepts everyday words or account names. Japanese words can be searched whatever the display language is.

- Besides "Everyday word" and "Account", suggestions include your "Frequent item"s, and "Recorded before" when you have recorded the same description
- "**Choose from the list**" lets you pick from a list of account descriptions. The end of the expense list has "**Private payment (not a business expense)**"
- To change what you picked, press "**Choose again**"
- Frequent items can also be called up from "**Pick a frequent item**" under step 1
- Your items that match the expense or income you are recording are also listed at the top of "**Choose from the list**"

#### Adding your own item

While you are searching for a payment or an income, press "**Add your own item**" to save a name of your own (for example, "Fan merchandise") as a frequent item without leaving the screen.

1. Enter the "**Item name**". What you typed in the search field is already filled in
2. Choose the one kind of payment or income it is. The end of the expense choices has "Private payment (not a business expense)"
3. Press "**Register**". The item is saved and selected for the entry in progress. It becomes the description unless you wrote one of your own. The payment method, date, amount and photos you already entered stay

The button is not shown while you record the refund of a purchase under "Money movement". To give an item a payment method, tax rate or amount, or to change or delete it, use "Frequent items" in Settings ([01. § 6b](01-setup_en.md#6b-register-frequent-items-optional)).

#### Asking the AI

When "Nothing matches" is shown and you have set up AI ([01. § 7](01-setup_en.md#7-prepare-ocr--ai-if-needed)), an "**Ask AI for suggestions**" button appears. Nothing is passed to the AI unless you press it.

- What is passed is the text you typed, whether it is an expense or income, and the candidate accounts (code, name, description and examples). The text can be up to 200 characters
- Before sending to an external AI, a confirmation dialog shows what will be sent. Check that it holds no names, clients or health matters
- Up to three suggestions are shown. The AI never fills in an account. Suggestions can be wrong, so read the descriptions and choose yourself
- When no answer comes in time (60 seconds for an external AI), it stops. Nothing is sent again automatically. What has already been sent to an external AI cannot be recalled
- Changing the text or leaving the screen cancels the question and discards the answer
- Only one analysis runs at a time. The button cannot be pressed while another screen's analysis is running

### 0-5. Decide later — pending items

When you do not know what kind of expense or income it is, press "**Decide later**". It is available for expenses, new sales and other income such as miscellaneous income, but not for payments of invoices, payments for sales already recorded, or balances after an advance. What you entered and the photos are saved under "**Pending items**" below the entry area.

- A pending item is not a journal entry. It is not in the books, the reports, `.xtx`, or the exports for your tax accountant
- "**Decide**" opens it in simple input. The remembered input method does not change. Choose an account and press "Add entry": the item leaves the list and its photos move to the entry
- "**Delete**" removes an item you do not need. Its attached photos are deleted too
- A purchase booked as a fixed asset but not yet registered is also listed, as "Waiting for asset registration". Deleting it there keeps the entry
- Pending items are part of "Bookkeeping data" in backups. When you lock a year as filed, the number dated in that year is shown

### 0-6. Fixing a mistake

An added entry cannot be edited. Use "**Reverse**" in the journal list, then enter it again ([§ 3](#3-reversing-entries--fixing-mistakes)).

## 1. Manual entry — Home screen

The bottom half of the **"Home"** screen contains the **New journal entry** form. Section 1 of this chapter describes it after you switch to "**Debit and credit**".

### 1-1. Basic flow

1. **Date**: transaction date (defaults to today)
2. **Description**: what the transaction is (e.g. `Electricity bill`, `Workshop fee`)
3. Enter one or more **debit** lines:
   - **Account**: pick from the dropdown (e.g. `5130 水道光熱費` (Utilities))
   - **Subaccount** (optional): if registered (e.g. `AWS`)
   - **Amount**: positive integer
   - **Tax rate**: `Standard 10%` / `Reduced 8%` / `Out of scope`
   - **Tax included**: checked means tax-inclusive; unchecked means tax-exclusive
4. Enter one or more **credit** lines (same fields)
   - For a taxable business using the standard method, a debit line that affects the consumption tax has a "**Qualified invoice**" field. It starts at "Not received". Choose "Received" if you have one, or the reason for a payment that needs no invoice. When you choose another account, "Received" and "Not received" stay, and a reason for needing no invoice is removed
   - A line that puts an expense account on the credit side, such as a refund, has the same field. Choose what applied to the invoice at the time of the purchase. For a refund of a purchase covered by the small-amount special provision, "It was under 10,000 yen (少額特例)" can be chosen too
   - A refund of an expense with a business share is not split by the "**Home-office ratio**" field. Split the credit side into two lines, the account used for the purchase and "事業主貸" (Owner's draws), and enter each amount
5. Use **"+ Add debit"** / **"+ Add credit"** for composite (multi-line) entries
6. **"Difference"** at the bottom shows the gap between the debit and credit totals (in red while they don't match). When they match, **"✓ Balanced"** appears
7. Click **"Add entry"** → it appears immediately in the **"Recent journal entries"** list on the Home screen

If you enter an unreadable value in an amount field, "Enter the amount as a number of 0 or more (e.g. 5000)" appears below that line. If you enter a value of ¥100 trillion or more, the message is "The amount is too large. Enter an amount under ¥100 trillion". In both cases, **"Add entry"** cannot be pressed while the error is showing.

The account pickers show only the accounts set to appear ([01. § 6a](01-setup_en.md#6a-choose-which-accounts-appear-optional)). If an account is missing, "**Open account settings**" in the form takes you to Settings.

### 1-2. Recording real estate income entries (only if enabled in Settings)

Once **Settings > Use real estate income** is turned on, a **"Business" / "Real estate"** toggle appears at the top of the form. Choosing "Real estate" narrows the revenue and expense accounts to real-estate-only accounts (named with a "（不動産）" suffix). Asset, liability and equity accounts such as cash, ordinary deposits and loans are available in both, so you can record rent received (debit `1130 普通預金`, credit `4210 賃貸料（不動産）`) or an expense paid. When you switch, only the lines whose account is not available on the other side are emptied. The toggle keeps its state while you stay on the Home screen entering further entries, so you don't need to reselect it for every entry when recording a batch of similar transactions. It resets to "Business" once you navigate to another screen.

> While this setting is off, the toggle doesn't appear at all and the screen is unchanged from before.

### 1-3. Use the home-office (mixed-use) allocation

For expenses that split between business and personal at your home office:

1. Tick **"Home-office ratio"** on the relevant line
2. Enter a ratio (e.g. `0.30` = 30% business; the remaining 70% goes to owner's draws automatically)
3. On submit, the line expands into 2 lines (business expense + `1610 事業主貸` (Owner's draws))

> Per-account default ratios can be registered in **Settings > Home-office allocation default ratios**. Picking a registered account pre-fills the ratio (overridable per line).

### 1-4. Clearing the form

Use **"Clear"** to reset everything mid-entry.

### 1-5. Recording item and quantity (simple inventory)

Choosing a **仕入 (Purchases, 5020)** or **売上高 (Sales, 4110)** line reveals an **Item** dropdown and a **Quantity** field. Register items in the **"Items (simple inventory)"** section of Settings. Once recorded, the [06. Reports](06-reports_en.md) profit and loss statement shows an **estimated ending inventory value** using the statutory default (most-recent-purchase-cost method) — for reference only, it is not posted automatically.

If you enter an unreadable value in Quantity on a line with an item selected, the same "Enter the amount as a number of 0 or more (e.g. 5000)" appears as for amounts, and **"Add entry"** cannot be pressed.

> This is on by default. If you've filed for a valuation method other than most-recent-purchase-cost, untick **Settings > Auto-calculate ending inventory (most-recent-purchase-cost method)** to disable this estimate and go back to journaling ending inventory manually.

### 1-6. Adding a department tag

The **"Department tag"** field next to the description lets you attach a free-text tag (e.g. `Tokyo branch`, `Online sales`) for lightly separating multiple locations, business lines, or channels. Previously used tags appear as autocomplete suggestions.

> Department tags are a display label for aggregation only — they never affect tax calculations or `.xtx` export. In [06. Reports](06-reports_en.md), the **"Breakdown"** section can aggregate by department. The Yayoi-format CSV includes departments only when you check **"Export departments"** in Settings ([11. § 8](11-backup_en.md#8-handing-data-off-to-your-accountant)).

### 1-7. Attaching a receipt photo

Choosing a photo in the **"Receipt photo"** field below the description opens a confirmation dialog with a preview. Confirm the photo is correct and press **"Attach"** — it's saved together with the entry once confirmed. Repeat to attach multiple photos (remove a thumbnail with **×** before submitting).

> **Once confirmed, attachments cannot be replaced or deleted** (required for record integrity under Japan's Electronic Books Preservation Act). If you attached the wrong photo, use a reversing entry instead — the original photo stays in the history.
>
> The confirmation dialog can be skipped via **Settings > Skip the confirmation before attaching receipt photos** (you can re-enable it there any time).

### 1-8. Recording a foreign-currency transaction

aoiko has no dedicated multi-currency feature or exchange-rate lookup. In practice, most foreign-currency transactions already come with a settled ¥ amount by the time you record them — credit card statements, bank remittance slips, etc. do the conversion at their own rate — so just enter that ¥ amount as a normal entry (noting the foreign amount in the description, e.g. `USD 100`, makes it easier to cross-reference later).

For an outstanding foreign-currency receivable/payable, or a cash purchase made abroad where you need to work out the ¥ equivalent yourself, just enter whatever ¥ amount you consider reasonable at the time. Once the actual settled amount is known, book the difference to `4910 雑収入` (Miscellaneous income) or `5910 雑費` (Miscellaneous expenses). Accounts themselves can't be added, but subaccounts (e.g. `Exchange gain/loss`) can be added and removed under **Settings > Subaccounts** if you want to separate it out.

### 1-9. Recording employee salary and withholding tax

aoiko has no payroll calculation or automatic withholding-tax feature. If you employ regular staff (anyone other than a family employee (専従者)), work out the withholding tax yourself using the NTA's official "[Withholding tax table for employment income](https://www.nta.go.jp/publication/pamph/gensen/zeigakuhyo2026/01.htm)" and record it as a normal entry.

1. **Debit**: `5230 給料賃金` (Salaries and wages) for the gross salary (before social insurance deductions)
2. **Credit**: `1130 普通預金` (Ordinary deposit) etc. for the actual net amount paid
3. **Credit**: `2140 預り金` (Withholdings payable) for the withholding tax plus the employee's share of social insurance

### Common patterns

| Transaction | Debit | Credit |
|---|---|---|
| Sale, received by card | 1320 未収入金 (Other receivables) | 4110 売上高 |
| Expense paid by credit card | 5xxx Expense | 2120 未払金 (Other payables) |
| Card auto-debit from bank | 2120 未払金 | 1130 普通預金 |
| Inject cash into business | 1110 現金 (Cash) | 3110 元入金 (Owner's capital) |
| Withdraw personal funds from business account | 1610 事業主貸 | 1130 普通預金 |
| Home rent, 30% business portion | 5260 地代家賃 (Rent) 30% / 1610 事業主貸 70% | 1130 普通預金 |

### 1-10. Fill in a frequent item

Once you register items in Settings ([01. § 6b](01-setup_en.md#6b-register-frequent-items-optional)), a "**Frequent item**" selector appears above the form, as long as there is an item usable with the current income type.

- A revenue or equity account goes to the first credit line, and any other account to the first debit line. The payment or deposit account goes to the first line of the other side
- The tax rate is the item's (or the account's default), and the payment or deposit line is exempt (対象外)
- The amount goes to both sides when each side has one line, and only to the item's line otherwise
- The item name fills the description if it is empty
- A line whose account is replaced has its subaccount, tax category, usage category, inventory item and quantity cleared, and returns to tax included. The home-office ratio becomes the new account's default, and the qualified invoice answer is cleared. Lines carried over from simple input work the same way, and the simple input version is shown below a changed line
- Choosing another item or "**None**" empties the values the previous item filled in and you did not change. Amounts, tax rates and descriptions you changed stay, unless the next item writes that field
- Choosing an item does not save anything. Check the lines and press "**Add entry**"

### 1-11. Finding an account

"**Find**" beside an account field opens "**Find an account**". Type an everyday word or an account name and pick a suggestion, and the field gets that account. Some words ask a question. For things that do not come down to one account, such as refunds and loan repayments, how to record them is shown. "Find" is also on the account fields of CSV import, receipt OCR and order import, on the account fields for subaccounts, vendors, classification rules, frequent items and home-office ratios in Settings, and in the CSV format editor.

## 2. Browsing entries — Journal list

Click **"Journal"** in the navigation to open the journal list.

### 2-1. Filters

The filter row at the top:

| Filter | Input |
|---|---|
| **Year** | number (e.g. `2026`) |
| **Month** | dropdown (`All months` / `1`–`12`) |
| **Description contains** | text (substring match; applied on Enter or blur) |
| **Amount (min)** | number; blank = no minimum |
| **Amount (max)** | number; blank = no maximum |
| **Vendor** | dropdown of registered vendors (only entries created by issuing an invoice, entries recorded with "Payment for an invoice you issued" in simple input, and their reversing entries carry a vendor) |

> **Any two or more in combination** is supported (designed for the search requirement of the Electronic Books Preservation Act's enforcement regulations). Only entries created by issuing an invoice, entries recorded with "Payment for an invoice you issued" in simple input, and their reversing entries carry a vendor, so for other entries write the vendor name in the description and search with "Description contains".

Use **"Reset"** to clear filters (year reverts to the "Current tax year" in Settings, month to the current month).

### 2-2. View entry details

Click on a row to **expand** it. Each debit/credit line is shown with account, subaccount, tax rate, amount, and description. The `▾` / `▸` icon indicates expanded state.

A line whose saved amount cannot be read shows "Cannot read the amount" instead of the amount. An entry with an unreadable amount on the debit side shows the same text in the amount (total) column of the list. An amount with decimals is shown as is, without rounding (for example ¥0.5 or ¥1,234.56). When you filter by amount range, a line with an unreadable amount does not match the range. "Recent entries" on the Home screen look the same. The monthly revenue and expense totals on the Home screen leave out the unreadable lines and show "Entries with unreadable amounts, not included in the totals: 〔count〕".

Below the line details you'll find a list of **receipt photos** (click a thumbnail for full size) and a field to add more. Whether the entry came from CSV import, OCR, or manual entry, you can attach a receipt photo here after the fact (the same confirmation flow from 1-7 applies).

An entry with one revenue or expense line and one payment or deposit line shows "**Save as frequent item**" when expanded (the 事業主貸 line split off by the home-office allocation is not counted). It does not appear for correction entries and corrected entries, expense refunds, sales returns, entries with a tax category or usage category set, entries with a tax-excluded line, entries with more lines, or entries whose home-office ratio differs from the account's default. The amount is not registered unless you check "**Also register the amount (…)**". Subaccounts, inventory items, quantities and whether there is a qualified invoice are not registered. The entry itself does not change.

### 2-3. Pagination

50 entries per page. Use **"← Prev"** / **"Next →"** at the bottom.

## 3. Reversing entries — fixing mistakes

> aoiko **does not allow editing confirmed entries directly**. To meet the audit-history requirement of the Electronic Books Preservation Act, mistakes are corrected via a **reversing entry**. The original entry is retained as history.

### 3-1. How to reverse

1. Click on the entry to expand it
2. Click **"Reverse"**
3. Confirmation dialog: "A reversing entry with debits and credits swapped will be created with today's date, and the original entry will be marked "Reversed". Both entries are retained as history (required by Japan's Electronic Books Preservation Act)." → click **"Reverse"**
4. The original entry now shows a **"Reversed"** badge with strikethrough
5. A new reversing entry appears in the list (today's date)
6. Re-enter the correct entry (manually, via CSV, OCR, or order import)

### 3-2. Example

Original:
```
2026-05-01  Electricity bill
  Debit   5130 水道光熱費  8,000
  Credit  1130 普通預金    8,000
```

Click "Reverse" → today-dated reversing entry is auto-generated:
```
2026-05-26  [訂正] Electricity bill
  Debit   1130 普通預金    8,000
  Credit  5130 水道光熱費  8,000
```

The net effect on the ledger is zero. Add a new entry with the correct amount (e.g. 8,500).

Reversing the entry that recorded the payment of an invoice restores that invoice's receivable balance. When you reverse a purchase registered as a fixed asset, the confirmation shows a notice, and the registered asset stays in the fixed asset register.

### 3-3. Can I undo a reversal?

No — a reversed entry can't be reversed again (the **"Reversed"** badge appears and the button is hidden). A reversing entry itself cannot be reversed either; to restore the original, enter it again as a new entry.

> If many mistakes came from a CSV import, look at the **Import history** for **"Reverse batch"** instead (see [03. CSV import](03-csv-import_en.md)).

## 4. Next steps

- Bulk-import bank/card history → [03. CSV import](03-csv-import_en.md)
- View aggregates and confirmations → [06. Reports](06-reports_en.md)