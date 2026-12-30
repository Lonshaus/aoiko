# 05. Order import

Create item-level journal entries by pasting text from online-store order pages (Amazon, Rakuten, etc.).

**Language**: [日本語](05-order-import.md) | **English** | [繁體中文](05-order-import_zh-TW.md)

> **By the end of this chapter you can**
> - Paste an order-page text and generate per-item journal candidates
> - Assign different expense accounts per item within one entry
> - Handle discount lines (negative amounts) as credit-side adjustments
> - Reconcile the item-sum / total mismatch
>
<!-- only:browser -->
> **Prerequisites**: [01. § 7](01-setup_en.md#7-prepare-ocr--ai-if-needed) has set up **Gemini API key**, **OpenAI-compatible endpoint**, or **the browser's built-in AI** (the built-in rule engine is not supported here).
<!-- /only -->
<!-- only:apple -->
> **Prerequisites**: [01. § 7](01-setup_en.md#7-prepare-ocr--ai-if-needed) has set up **Gemini API key**, **OpenAI-compatible endpoint**, or **Apple Intelligence** on a supported device (the built-in rule engine is not supported here).
<!-- /only -->
<!-- only:windows -->
> **Prerequisites**: [01. § 7](01-setup_en.md#7-prepare-ocr--ai-if-needed) has set up **Gemini API key** or **OpenAI-compatible endpoint** (the built-in rule engine is not supported here).
<!-- /only -->

## 1. Why this feature exists

The card CSV only shows "楽天市場 ¥3,280" — enough for the payment side, but splitting expense accounts by line item (book → 新聞図書費 (newspapers and books); consumables → 消耗品費 (consumables), etc.) used to require manual work.

**Order import** asks an AI to extract line items from a pasted order page.

## 2. Import flow

Click **"Orders"** in the navigation to open the order import screen.

### 2-1. Get the order page text

Open the **individual order detail** page (not the order history list). Examples:

- **Amazon**: Your Orders → individual **"Order details"**
- **Rakuten Ichiba**: Purchase history → detail page for each order
- **Yahoo! Shopping**: Order history → click an order ID

On that page, select all (Mac: `Cmd+A`; Windows and Linux: `Ctrl+A`; phone or tablet: long-press the text and choose "Select All") → copy (Mac: `Cmd+C`; Windows and Linux: `Ctrl+C`; phone or tablet: "Copy" from the menu).

> Headers, navigation, recommendations, footers, etc. are fine in the clipboard. The AI filters out noise. You don't need to be precise about selection range.

### 2-2. Paste and analyze

Paste into the text box under **"1. Paste the order page text"** (Mac: `Cmd+V`; Windows and Linux: `Ctrl+V`; phone or tablet: long-press and choose "Paste").

Click **"Analyze"** to send to the selected AI engine.

#### When using a cloud engine

Same as [04. § 2-2](04-receipt-ocr_en.md#2-2-analyze) — a pre-send confirmation dialog appears. The "Don't ask again" setting is shared with receipt OCR and CSV import; the confirmation of "Ask AI for suggestions" in simple input is separate.

#### Moving to another screen while analyzing, and stopping

Analysis can take from a few seconds to several tens of seconds. In the meantime you can move to other screens and carry on, for example reviewing journal entries.

- While it runs, a round mark appears next to **"Orders"** in the navigation: yellow while it runs, blue when it finishes, and red if it fails. When the screen is narrow and the navigation is folded into a menu button, the button shows the mark too (if there are several, only one is shown, in the order red, blue, yellow). Opening the menu also shows the state in words: **"Analyzing"**, **"Ready to review"**, or **"Failed"**. A notice also appears at the bottom of the screen; select it to return to the Orders screen. The notice disappears after a few seconds, but the mark stays until you open the Orders screen
- When you return, the pasted text and the extracted result are still there. They are kept until you register the entry or discard them with **"Cancel"**
- Reloading the page, or closing the tab or app, loses the text and the result (a confirmation appears when you try to close)
- Only one analysis runs at a time. While any of Receipts, Orders, the AI classification on the CSV import screen, or "Ask AI for suggestions" in simple input is analyzing, the analyze buttons on the other screens are disabled and show "Another analysis is already running, so this one can't start."
- While analyzing, the paste box is read-only. This keeps the result and the source text from getting out of step
- **"Stop analysis"** cancels it, and the result of a cancelled analysis is not used. Most engines stop right away
<!-- only:apple -->
- Apple Intelligence cannot be interrupted. After you cancel, "**Stopping…**" stays on screen until the processing ends, and then you can start the next analysis
<!-- /only -->
- Cancelling does not take back data that has already been sent to an external AI

### 2-3. Review and edit the extracted result

After analysis, **"2. Extracted result (editable)"** expands.

#### Header section (editable)

| Field | Content | Example |
|---|---|---|
| Order date | Order confirmation date | `2026-05-20` |
| Vendor | Site + store | `Amazon.co.jp` / `Rakuten Ichiba - Yodobashi.com` |
| Order number | Site's order ID (optional) | `250-1234567-1234567` |
| Total amount (¥) | Final payment total (shipping, tax, discounts applied) | `4,580` |

#### Items table (editable)

Each item is one row:

| Column | Content |
|---|---|
| **Item** | Item name (model / spec included; editable) |
| **Amount** | Unit × qty (integer; editable; discount lines are negative, e.g. `-300`) |
| **Tax rate** | Consumption tax rate of this item (10% or 8%, default 10%; a discount line uses the rate of the item it reduces) |
| **Account** | Expense account for this item (default `5200 消耗品費` (Consumables), dropdown) |
| ✕ | Delete the row |

"**Find**" beside the account field searches accounts from everyday words ([02. § 1-11](02-journal_en.md#1-11-finding-an-account)). The payment source field has it too.

A **"Add row"** button below the table lets you add items the AI missed.

If the amount of a row that has an item name is not an integer (negative values are allowed as discounts), or its absolute value is ¥100 trillion or more, "Enter the amount as a number of 0 or more (e.g. 5000)" or "The amount is too large. Enter an amount under ¥100 trillion" appears below that row. If you press **"Save entry"** with the error still there, nothing is registered, and "Enter the amount as a number of 0 or more (e.g. 5000)" appears at the top of the screen.

#### Payment source

Below the table, **"Payment source (default: 未払金)"** dropdown. For credit card payment, `2120 未払金` (Other payables) (use a subaccount per card if you have them). For PayPay balance, `1110 現金` (Cash) or your configured account.

### 2-4. Item-sum / total mismatch

When you press **"Save entry"**, aoiko checks whether the item subtotal matches the entered total. If it doesn't, the entry is not saved and an error message is shown instead:

> Item subtotal does not match the total (items ¥4,280 / total ¥4,580). Correct one of them before saving.

Because each item becomes a debit line and the total becomes the single payable credit line, the entry can't balance while the two disagree. Fix either the item amounts (common causes: the AI missed a "point use −¥300" line, shipping wasn't included as an item, tax rounding differs) or the "Total amount" field, then press **"Save entry"** again.

If the "Total amount" is ¥100 trillion or more, pressing **"Save entry"** also registers nothing, and "The amount is too large. Enter an amount under ¥100 trillion" appears.

### 2-5. What entry is created

Example: 3 items + shipping, total ¥4,580, credit card paid:

```
2026-05-20  Amazon.co.jp 250-1234567-1234567
  Debit   5200 消耗品費   ¥1,580   Screw set
  Debit   5200 消耗品費   ¥2,580   USB-C hub
  Debit   5120 荷造運賃   ¥420     Shipping
  Credit  2120 未払金     ¥4,580   Total
```

If there are discount lines (negative), they're routed to the credit side:

```
2026-05-20  Rakuten Ichiba - Yodobashi.com
  Debit   5200 消耗品費   ¥3,000   Item A
  Credit  5200 消耗品費   ¥500     Coupon discount (deducted from the same account)
  Credit  2120 未払金     ¥2,500   Total
```

> Each item's name is saved as the memo of that item's line in the entry (the text at the right of the examples above). Items are saved tax-included, and you choose each item's rate, 10% or 8%, in the item table's "Tax rate" column (default 10%). A discount line is saved at the rate of the item it reduces (that rate when all items share one rate; when an order mixes 10% and 8% items, choose the reduced item's rate in the discount line's "Tax rate" column). There is no field for a qualified invoice — every line is saved without one — so if you need to treat the order as a qualified invoice, enter it by hand in [02. Journal entries](02-journal_en.md).
>
> The entry's **source** field is recorded internally as `paste` (the journal list has no filter for it).

## 3. Practical tips

### Suggested account by item type

| Item example | Recommended account |
|---|---|
| Books / e-books | `5910 雑費` (Miscellaneous expenses) (add a subaccount such as `新聞図書費` (newspapers and books) under **Settings > Subaccounts** if you want to separate it out) |
| Stationery / cables / USB hubs | `5200 消耗品費` |
| Business PC / monitor | `1510 工具器具備品` (Tools & equipment) → register separately as a fixed asset ([08. Depreciation](08-depreciation_en.md)) |
| AWS / SaaS monthly | `5150 通信費` (Communications) (subaccount: service name) |
| Shipping | `5120 荷造運賃` (Packing/freight) or roll into the item |
| Coupon discount | Same account as the item, negative (or `4910 雑収入` (Miscellaneous income) as positive) |

### Pasting tips

- Paste the **individual order detail**, not the order history list (the list mixes multiple orders and confuses the AI)
- Paste **one order** at a time, and check that the extracted items and amounts match the order you pasted
- Long pages with extensive recommendation noise are OK as long as the order summary block is included

### Amazon Business / Rakuten Business

Their business-focused portals may offer **"Order history report CSV"** for direct download. There is no built-in parser for this CSV, but if it meets the following conditions you can read it by creating your own CSV format, as described in [03. CSV import § 7](03-csv-import_en.md#7-creating-and-editing-csv-formats). The encoding is UTF-8 or Shift_JIS, and each row becomes one journal entry candidate. The date column must have a 4-digit year, then the month and the day in that order, separated by `/`, `-`, `.`, or the characters 年, 月 and 日. An amount must consist only of digits (a decimal part is allowed) after the commas are removed and full-width digits are converted to half-width: `１，２３４` can be read, but `¥1,234` and `1,234円` cannot. An amount of ¥100 trillion or more cannot be read either. A leading `-`, `−`, `－`, `▲` or `△` (a space may follow) is accepted only when the amounts are set as **"One column (the sign decides debit or credit)"**, where it reverses the side (you may also list several columns and use the first one that has a value); with **"Separate withdrawal and deposit columns"**, a value with a sign cannot be read. Each format uses one fixed account. If you import both this CSV and the card CSV that covers the same purchases, rows that match an existing CSV-derived entry on the same account by date, debit/credit side and amount are automatically set to **"Skip"**, but the other purchases that appear in both are counted twice, so import only one of them. If the CSV does not meet the conditions, either paste each individual order page into order import, one order at a time, or register the entries manually one by one in [02. Creating journal entries](02-journal_en.md).

## 4. Troubleshooting

| Symptom | Action |
|---|---|
| "Analyze" doesn't progress | **Settings > AI features > "Test connection"** to verify API key / endpoint |
| Output is not in Japanese | The prompt is in Japanese, so this is uncommon. For local AI, switch to a model with better Japanese support |
| Some items missing | AI extraction limitation. Use **"Add row"** to add manually |
| Amount wrong | Edit the row. If items don't sum to the total, saving fails with an error; fix either the item amounts or the total |
| Empty order number | Optional field — ignore. Entry description will use vendor only |
| Shipping / fees not in items | Add a row for shipping with the right amount and account |

## 5. Privacy notes

- Order pages often contain **shipping address, name, phone number**. Double-check before sending to a cloud AI
- If your home address appears in the text, remove personal-info lines from the text box before clicking Analyze
- See [PRIVACY_en.md](../../PRIVACY_en.md)

## 6. Next steps

- Review and edit imported entries → [02. Creating journal entries](02-journal_en.md)
- Aggregate / verify → [06. Reports](06-reports_en.md)
- Month-end card statement reconciliation: import the card CSV in [03. CSV import](03-csv-import_en.md) and tick "Skip" on the rows for orders you already registered with order import (otherwise the same purchase is counted twice)