# 03. CSV import

How to bulk-create journal entries from bank or credit card CSV statements.

**Language**: [日本語](03-csv-import.md) | **English** | [繁體中文](03-csv-import_zh-TW.md)

> **By the end of this chapter you can**
> - Download a supported bank/card CSV and import it
> - Understand how duplicate-file detection works
> - Set up auto-classification rules to pre-fill counterpart accounts
> - Use AI classification
> - Reverse an entire batch from import history when needed
>
> **Prerequisites**: [01. Initial setup](01-setup_en.md) is done. If you use card-specific subaccounts (e.g. `2120 未払金 (Other payables) / Rakuten Card`), register them first.

## 1. Supported banks and cards

| Type | Supported |
|---|---|
| Banks | MUFG / SMBC / SBI Shinsei |
| Credit cards | Rakuten / JCB (incl. Recruit Card) / Saison / SMBC / MUFG / au PAY / PayPay / View (JRE CARD) / Life |
| Payment apps | PayPay (credit-card payments only; balance not supported) |

A CSV that is not in this table can sometimes still be imported if its columns are laid out as a fixed table: create a CSV format for it (see [§ 7](#7-creating-and-editing-csv-formats)).

## 2. Downloading a CSV

Get the CSV from each provider's member portal. Quick guide:

| Service | Where to download |
|---|---|
| MUFG Bank | Direct login → Transaction history → date range → CSV download |
| SMBC Bank | SMBC Direct → Transaction history → CSV |
| SBI Shinsei | Power Direct → Transaction inquiry → CSV |
| Rakuten Card | e-NAVI login → Statement → CSV download |
| JCB / Recruit Card | MyJCB → Statement → CSV |
| Saison Card | Net Answer → Statement → CSV |
| SMBC Card | Vpass → Statement → CSV |
| MUFG Card | Member site → Statement → CSV |
| au PAY Card | Member site → Statement → CSV |
| View Card | VIEW's NET → Statement → CSV |
| Life Card | LIFE-Web Desk → Statement → CSV |

> **PayPay Card**: the member site's navigation changes over time. Accounts where the web version offers no CSV must use OCR or manual entry.
>
> **Encoding**: each source has a fixed encoding (Shift_JIS or UTF-8); there is no auto-detection. If you get an error that the file cannot be decoded, check that you selected the right source.

## 3. The 3-step import flow

Click **"Import"** in the navigation to open the CSV import screen.

### 3-1. Step 1: choose a parser

In the **"1. Parser"** dropdown, pick the source. The statement account is shown automatically (e.g. picking `Rakuten Card` shows **"Statement account: 2120 未払金"**).

If you keep multiple accounts/cards distinguished by subaccounts, select the relevant **"Subaccount (optional)"** (e.g. `Rakuten Card`).

> The statement account is the side every row in the CSV shares (payable for cards, ordinary deposit for banks). The **counterpart** (expense, revenue, etc.) is chosen per row in the next step.

### 3-2. Step 2: pick the CSV file

Click the **"2. CSV file"** field to choose a file.

aoiko reads it automatically and shows a preview.

If a column that the CSV format names for the description or amount is not in the CSV, that column is read as empty and a notice listing the missing column names is shown. With **"The first row is the header"**, a CSV that contains only the header row and no transactions also shows this notice when all of the required column names are present but a description or amount column is missing (zero transactions are read).

#### Duplicate detection

aoiko records a **file hash** (fingerprint of file contents). If you try to import the same file again, a red banner appears:
> This file was already imported on 2026/7/1 (rakuten-2026-06.csv)

This prevents accidental duplicate imports. After this error, choosing the same file again reads it again.

> A re-downloaded CSV for the same period has the same hash and is caught by this check. CSVs with partially overlapping date ranges (e.g. last month-end to this month-end vs. this month) have different hashes, so instead each row is matched against existing entries by (date, account, debit/credit side, amount), and likely duplicates are auto-marked as **"Skip"**. Rows are matched against entries imported from CSV earlier and against entries recorded by hand, by reading a receipt and so on (reversed entries, issued invoices, opening and carry-over entries and the like are left out). A matching row shows "May duplicate a previous import" or "May duplicate a recorded entry", and the top of the screen shows the count of each. A genuine separate transaction with the same date and amount can be flagged by mistake — review the skipped rows and untick **"Skip"** on any that are real.

### 3-3. Step 3: choose the counterpart account for each row

Each CSV row appears as a **candidate** in the table. Per row:

| Column | What |
|---|---|
| Date / Description / Amount | Read from CSV |
| Counterpart account | The other side of the entry (you choose). "Find" beside it searches accounts from words ([02. § 1-11](02-journal_en.md#1-11-finding-an-account)). If the account has subaccounts, a subaccount picker appears below it |
| Tax | Choose Out of scope / Reduced 8% / Standard 10%. Taxable rows also show a "Qualified" checkbox |
| Skip | Tick to exclude this row from the import |

For a row whose amount cannot be read, or is ¥100 trillion or more, a message per row appears above the table: `<date> "<description>": the amount "<value>" cannot be read, so this row will not be imported` (for a row of ¥100 trillion or more: `<date> "<description>": the amount "<value>" is ¥100 trillion or more, so this row will not be imported`). In place of the amount, that row's amount field shows "Cannot read the amount" (for a row of ¥100 trillion or more: "The amount is too large. Enter an amount under ¥100 trillion"), and "Skip" is always ticked and cannot be cleared.

#### Auto-fill badges

The header shows a count such as **"Rows to be registered: 48 / 50"** and each row may show one of these badges:

| Badge | Meaning |
|---|---|
| **Rule** | Matched an auto-classification rule (see [§ 6](#6-auto-classification-rules)) |
| **Vendor** | The description contains a registered vendor's name; that vendor's default counterpart account was filled in |
| **AI↑** | AI suggested a counterpart with high confidence |
| **AI↓** | AI suggested with low confidence — please verify |
| **Rule undecided** | A regex rule could not decide this row. The counterpart stays empty. Picking a counterpart account hides the badge, but the row is still not sent to the AI (see [§ 6-4](#6-4-regex-rules-that-take-too-long)) |
| (no badge) | Not auto-filled; pick manually |

Hover over a badge for details. AI badges appear only on rows filled by **"Fill missing accounts with AI"**.

#### Review pattern

- **Rule**: usually trustworthy as-is
- **AI↑**: glance at it and confirm
- **AI↓**: always verify
- No badge: pick the counterpart yourself

### 3-4. Submit

Click the button with the row count (e.g. **"Register 48"**) to convert all unticked rows into journal entries at once, with no further confirmation.

> Double-check the count and badges before submitting. Corrections are possible afterward but tedious if many entries are wrong. For bulk mistakes, the import history's **"Reverse batch"** is far more efficient (see [§ 5](#5-import-history-and-batch-reverse)).

A message such as **"Journal entries created: 48."** appears at the top. If there were rows with unreadable amounts or amounts of ¥100 trillion or more, the number of rows that were not imported, including the rows of ¥100 trillion or more, is appended to the message, as in "Rows not imported because the amount is unreadable: 2".

## 4. AI classification (optional)
<!-- only:browser -->

If you set up a Gemini API key, an OpenAI-compatible endpoint, or the browser's built-in AI in [01. Initial setup § 7](01-setup_en.md#7-prepare-ocr--ai-if-needed), then pressing **"Fill missing accounts with AI"** on the CSV import screen:
<!-- /only -->
<!-- only:apple -->
If you set up a Gemini API key, an OpenAI-compatible endpoint, or Apple Intelligence on a supported device in [01. Initial setup § 7](01-setup_en.md#7-prepare-ocr--ai-if-needed), then pressing **"Fill missing accounts with AI"** on the CSV import screen:
<!-- /only -->
<!-- only:windows -->
If you set up a Gemini API key or an OpenAI-compatible endpoint in [01. Initial setup § 7](01-setup_en.md#7-prepare-ocr--ai-if-needed), then pressing **"Fill missing accounts with AI"** on the CSV import screen:
<!-- /only -->

- Rows whose **counterpart account is still empty** (skipped rows and rows a regex rule could not decide excluded) are sent to the AI, which proposes a counterpart account
- Badges **"AI↑"** / **"AI↓"** indicate confidence

> - **What's sent**: the description and amount of each row, a question worded according to whether money was received, paid and so on, and the candidate counterpart accounts (code, name, description and examples). The account code of the import source is not sent
> - **Accounts sent**: accounts hidden by your account display settings are still candidates. Accounts whose "Active" box you switched off by hand are not
> - **Where it goes**: the selected engine (`generativelanguage.googleapis.com` for Gemini, your baseURL for local)
> - **Confirmation**: a pre-send dialog is shown for cloud engines (with a "Don't ask again" option)

#### How much is sent at a time, and failed rows

- An AI such as Gemini or an OpenAI-compatible engine is asked 40 rows at a time. The time limit of one request is 120 seconds
<!-- only:apple -->
- Apple Intelligence handles one row at a time. The time limit of one row is 30 seconds. If the work on a row that timed out does not finish, the remaining rows are not classified and count as failed
<!-- /only -->
- A row whose description is over 500 characters is not sent. The result shows "N not sent (description over 500 characters)"
- When a request times out or the connection fails, its rows keep an empty counterpart account, and "N failed (request error)" and the reason are shown. Rows of money received and rows of money paid are asked separately. Within each, after two failures in a row other than time-outs, the remaining rows are not sent and count as failed. After a time-out, the next rows are still sent. If the first request shows that the API key or the destination is wrong, it stops there
- For failed rows, choose the counterpart account by hand, or fix the cause and press "**Fill missing accounts with AI**" again. Only rows whose counterpart account is empty are sent again
- A time-out does not take back data already sent to an external AI

Leaving AI off is fine — you just see more "no badge" rows that you fill in by hand.

### Moving to another screen during AI classification, and stopping

AI classification can take from a few seconds to several tens of seconds. In the meantime you can move to other screens and carry on, for example reviewing journal entries.

- While it runs, a round mark appears next to **"Import"** in the navigation: yellow while it runs, blue when it finishes, and red if it fails. When the screen is narrow and the navigation is folded into a menu button, the button shows the mark too (if there are several, only one is shown, in the order red, blue, yellow). Opening the menu also shows the state in words: **"Analyzing"**, **"Ready to review"**, or **"Failed"**. A notice also appears at the bottom of the screen; select it to return to the Import screen. The notice disappears after a few seconds, but the mark stays until you open the Import screen
- When you return, the loaded rows, the counter accounts you chose so far, and the AI suggestions are still there. They are kept until you import them or discard them with **"Cancel"**
- Reloading the page, or closing the tab or app, loses the loaded rows and the accounts you chose (a confirmation appears when you try to close)
- Only one analysis runs at a time. While any of Receipts, Orders, the AI classification on the CSV import screen, or "Ask AI for suggestions" in simple input is analyzing, the analyze buttons on the other screens are disabled and show "Another analysis is already running, so this one can't start."
- While classifying, you cannot change the import source or choose another CSV file. This keeps the suggestions from being written into the wrong rows
- **"Stop analysis"** cancels it. Suggestions for rows that came back before you cancelled stay filled in, and the other rows get none. Most engines stop right away
<!-- only:apple -->
- Apple Intelligence cannot stop processing it has already started. What happens after you cancel depends on the device
  - If "**Stopping…**" stays on screen, the app is waiting for the rows being processed (up to 10) to finish, which takes about 2 minutes at most. Those rows get no suggestions. You can start the next analysis once they are done
  - If the cancel completes right away, you can start the next analysis right away. An analysis that uses Apple Intelligence does not move forward until the cancelled processing has ended on the device
<!-- /only -->
- Cancelling does not take back data that has already been sent to an external AI

## 5. Import history and batch reverse

Click **"Import history"** in the navigation to open the import history screen. Past imports are listed chronologically.

Each batch row shows:

| Column | What |
|---|---|
| Imported at | When you imported |
| Parser | Which parser was used |
| File name | The original CSV filename |
| Rows | Number of entries created |
| Status | `Active N` / `All reversed` / `Active X / Reversed Y` |

### Reverse the whole batch

Expand a row (click it) → click the **"Reverse batch"** button (shown with the count, e.g. "Reverse batch (48)").

> Confirmation: "All active entries in this batch will be marked "Reversed". A reversing entry will be created for each; both will be retained as history."

Click **"Reverse batch"** to bulk-create reversing entries; the batch status becomes **"All reversed"**. Originals are kept as history (legal requirement).

> Use this when you imported the wrong CSV or chose the wrong statement account — undo all at once and re-import.

## 6. Auto-classification rules

The **"Auto-classification rules"** section of Settings lets you register rules that **pre-fill counterpart accounts** for rows matching a description string.

### 6-1. Rule fields

| Field | What |
|---|---|
| Match type | `Description contains` / `Vendor name equals` / `Regex` |
| Pattern | String to match (e.g. `amazon`, `^Electricity`). With the `Regex` match type, a pattern that is not a valid regular expression shows "The pattern is not a valid regular expression, so the rule cannot be registered" and the rule cannot be registered. For every match type, a pattern that contains control characters or text-direction marks shows "Control characters and text-direction marks are not allowed" and the rule cannot be registered |
| Counterpart account | Account to fill (e.g. `5200 消耗品費` (Consumables)) |
| Priority | Higher priorities are evaluated first; on multiple matches, highest priority wins. Only a whole number of 0 or more is accepted; otherwise "Enter the priority as a whole number of 0 or more" appears and the rule cannot be registered |

### 6-2. Examples

| Pattern | Counterpart | Use |
|---|---|---|
| `amazon` | 5200 消耗品費 | Map Amazon purchases to consumables |
| `AWS` | 5150 通信費 (Communications) | AWS monthly bill |
| `Netflix` | 5150 通信費 | Subscription |
| `Adobe` | 5150 通信費 | Creative Cloud monthly |
| Regex `Electricity\|TEPCO` | 5130 水道光熱費 (Utilities) | Bundle utility companies |

### 6-3. Where rules apply

- **On CSV import**: matched rows get the **Rule** badge and the counterpart pre-filled
- Rule matches **skip the AI** (saves cost and time, and is more accurate)
- A row that matches no rule gets the default counterpart account of a registered vendor whose name appears in its description (set it on the vendor in [01. Initial setup](01-setup_en.md); rules take priority). Such rows skip the AI too

> The more rules you register, the less manual work you do. Add them based on what shows up most often.

### 6-4. Regex rules that take too long

Depending on the pattern and the description, matching a regex rule can take too long. While a CSV is being loaded, regex rules are matched separately from the screen, and "Classifying with regex rules…" is shown meanwhile. When matching one row does not finish within a set time, that row is treated as undecided and matching moves on to the next row. A rule with 2 such rows is stopped there, and the rows it has not matched yet are treated as undecided too. Some browsers stop a long match partway and return "no match", so a row that took long to come back as no match is treated as undecided too. However, a browser with a coarse timer can make a fast row look slow, so such a row is matched once more and treated as undecided only if both matches take long.

- The import screen shows the pattern of the rule that took too long (the first 40 characters if it is long) and the number of rows that could not be decided
- Rows that could not be decided get the **"Rule undecided"** badge and their counterpart stays empty. They are not filled by lower-priority rules or by a registered vendor's default counterpart account, and they are not sent to the AI. Pick their counterpart account by hand
- Picking a counterpart account hides the badge, but the row is still not sent to the AI. If the counterpart account is cleared again, the badge reappears
- When regex rules cannot be run at all, rows that could not be decided are handled the same way
- Review or delete a rule that took too long in Settings → **"Auto-classification rules"**

## 7. Creating and editing CSV formats

If your CSV is not one of the supported ones, you can write down how to read it as your own CSV format. A format holds only a choice of columns and reading options; it never contains expressions, programs, or regular expressions. You can also adjust a built-in format. Formats you create are added to the **"1. Parser"** list on the import screen.

### 7-1. Turn the feature on

In Settings, open the **"CSV formats"** section (right below the **"Auto-classification rules"** section) and tick **"Use custom and edited CSV formats"**. The **"Edit CSV formats"** link then appears; use it to open the editing screen.

While the box is unticked, the editing screen shows only a notice asking you to turn the feature on, with a link to Settings, and the import screen's parser list contains only the built-in formats. The formats you created and your edits are not deleted, and they work again when you tick the box.

If the setting is turned off elsewhere (for example in another tab) while the form has unsaved edits, the form stays open and a notice says that the setting was turned off and that your edits are still there. CSV formats are not used for import until you turn the setting on again in Settings. After you save or discard, the screen changes to the notice asking you to turn the setting on.

### 7-2. Create a format, or edit a built-in one

On the editing screen, under **"New format"**, choose a format in **"Start from"** and press the **"Create"** button to open the form. **"Blank format"** starts from nothing; choosing a built-in format starts with that format's settings filled in, and the **"Display name"** is that format's name followed by **"(copy)"**. Press **"Save"** and the format is added to **"Custom formats"**; on the import screen it appears in the parser list inside the **"Custom formats"** group at the end, with **"(custom)"** added. To go back without saving, press **"Discard and back to list"**. If there are unsaved changes, the confirmation dialog **"Discard your edits?"** appears: choose **"Discard"** to return to the list, or **"Cancel"** to keep editing. With no changes, you return to the list at once.

If something in the form has a problem, the reason is shown near that field, and **"Save"** stays disabled until you fix it.

A **"Display name"** cannot contain invisible characters, spaces at the start or end, or two or more spaces in a row. Invisible characters are not allowed in fields where you enter a column name, either. If the **"Display name"** of a custom format is the same as a built-in format's (ignoring differences such as full-width versus half-width characters, spaces and invisible characters, and upper- versus lower-case), or looks the same because it uses a different but similar-looking character (such as the CJK ideograph 力 in place of the katakana カ, or the Cyrillic Р in place of the Latin P), a warning is shown. You can still save, but a different name avoids mix-ups. If the **"Display name"** is the same as or looks like that of another existing custom format, a separate warning is shown, using the same comparison. When you edit a custom format, its own name is not counted.

To change a custom format, press **"Edit"** in the **"Custom formats"** list to open the form, make your changes, and press **"Save"**. Saving overwrites that format.

To adjust a built-in format, press **"Edit"** in the **"Built-in formats"** list. When you save, your changes are stored as a copy, and the import screen uses that copy in place of the built-in format. The original built-in format is kept. The list shows an **"Edited"** badge, and the parser list on the import screen shows **"(edited)"**, keeping the format in its place among the built-in formats.

Press **"Restore built-in"**, and choose **"Restore"** in the confirmation dialog, to discard your edits and go back to the built-in format. This cannot be undone.

While the form is open, the format you are editing may be deleted or restored in another tab, so that it cannot be found when you save. If an edited built-in format was restored elsewhere, your changes are saved again and a notice says so. If a custom format was deleted, a notice says that it was deleted, together with **"Save as new format"**; pressing it adds what you have entered at that moment as a new custom format. Like **"Save"**, it stays disabled while the form has a problem.

In the import history, the parser of a batch is labelled in the same way as in the parser list on the import screen: **"(edited)"** for an edited built-in format and **"(custom)"** for a custom format. While **"Use custom and edited CSV formats"** is unticked, a batch imported with a custom format shows **"Deleted CSV format"** as its parser, and a batch imported with an edited built-in format shows the built-in format's name without **"(edited)"**.

### 7-3. Decide the columns with a sample CSV

Choose the CSV you want to read under **"Sample CSV"**. Its first 10 rows are shown as a table, and below it the result of reading it with your current settings (up to the first 20 transactions). Setting the columns while looking at the sample is the quickest way. After you change a setting and stop typing, the result is refreshed a moment later.

- The sample is kept in memory only while the screen is open. It is not part of the format, the exported JSON file, or backups, and it disappears when you save or discard the format or move to another screen
- A CSV larger than 50 MB cannot be used as a sample
- The sample is read with the **"Encoding"** setting (UTF-8 or Shift_JIS). There is no auto-detection, so if you get an error that the file cannot be read, check **"Encoding"**

Choose **"Header row"** under **"Header"** to match the shape of the CSV.

- **"The first row is the header"**: the headings in the first row are used as column names
- **"Find the header in the first 30 rows"**: for CSVs with lines such as the card name or payment date before the headings. The first row that contains every one of the **"Required column names"** is used as the heading row
- **"No header (refer to columns by number)"**: for CSVs without headings. Columns are given as numbers counted from 0 (the numbers in the heading of the sample table are the column numbers). List the column names from left to right under **"Column names (left to right)"**, and under **"Minimum number of columns"** enter how many columns a row you read must have at least; a row with fewer columns causes an error. If you turn on **"Show an error if the first row is a date"**, if the **"Date column"** of the first non-empty row holds a date, that is taken as a sign that you chose the wrong format, and it causes an error

For formats with headings, type each column name exactly as it appears in the CSV (uppercase and lowercase, full-width and half-width characters, and spaces all count). When you choose a sample, the values in its first row are offered as suggestions in the input fields. If a required column is not found, you get an error that lists the names not found.

Under **"Date column"**, give the column that holds the date. For formats with headings, it must be one of the required column names. A date is read when it has a 4-digit year, then month and day in that order, separated by `/`, `-`, `.`, or the characters 年, 月 and 日. If a time follows the date, only the date part is used. **"Rows to read"** is either **"Rows whose date is not empty"** or **"Rows whose date looks like a date"**. If the end of the CSV has rows such as totals that have no date, choose the latter to skip them.

Under **"Description columns (the first non-empty one is used)"**, give the columns for the description. If you give several, the first one that has a value is used. If you add a value such as `-` under **"Values treated as empty"**, a cell that equals it (ignoring surrounding spaces) is read as empty.

### 7-4. Amount settings

Choose **"Amount columns"** under **"Amount"** according to how the CSV holds amounts. In both cases, debit and credit here mean the side of the format's **"Account"** (the bank or card side).

**"One column (the sign decides debit or credit)"** is for CSVs that keep the amount in one column. List the columns under **"Amount columns (the first non-empty one is used)"**, and set **"Side when there is no sign"** for each. The amount of the first column that has a value is used. If the value starts with `-`, `−`, `－`, `▲` or `△` (a space may follow), the sign is removed and the side is reversed.

`三井住友カード` (SMBC Card) is an example of this setting (you can check it by choosing it under **"Start from"**). Its CSV has a column for the amount used (`ご利用金額`) and a column for the confirmed payment (`今回お支払額`). Both columns are listed in this order, and both are set to credit when there is no sign. If `ご利用金額` has a value it is used; for a row such as a cashback, where `ご利用金額` is empty, `今回お支払額` is used. If `今回お支払額` is negative, such as `-732`, the side is reversed and the row becomes a debit.

**"Separate withdrawal and deposit columns"** is for CSVs that keep withdrawals and deposits in different columns. Set **"Withdrawal column (credit)"** and **"Deposit column (debit)"**, and choose what happens under **"When both have a value"**. **"Read only rows where exactly one has a value"** reads rows where only one of the two has a value, and skips rows where both have a value or both are empty. **"Prefer the withdrawal"** reads the withdrawal if it has a value, and looks at the deposit only when the withdrawal is empty. If you turn on **"Read deposits only from rows containing a word listed here"**, a deposit is read only when the value in **"Column to search"** contains one of the **"Words"**.

`PayPay（クレジット決済）` (PayPay, credit-card payments) is an example of this setting. The withdrawal column is `出金金額（円）`, the deposit column is `入金金額（円）`, and **"Prefer the withdrawal"** is chosen. Deposits are read only from rows whose `取引内容` column contains `返金`, `返品` or `キャンセル` (refund, return, cancellation). So payment rows are read as credits, refund-type rows as debits, and deposit rows such as earned points are skipped. The `-` in the withdrawal and deposit columns is listed under **"Values treated as empty"**, so those cells count as empty.

With separate withdrawal and deposit columns, signs are not interpreted. A value with a sign, such as `-1,200`, becomes an amount that cannot be read.

In both cases, an amount can be read when, after the commas are removed and full-width digits are converted to half-width, it consists only of digits (a decimal part is allowed). `１，２３４` can be read, but `¥1,234` and `1,234円` cannot. An amount of ¥100 trillion or more cannot be read either. A row whose amount cannot be read is skipped in the import screen's table and is not imported.

### 7-5. Memo and balance

Under **"Memo"**, add the columns to use as memo with **"Add a memo part"**. For each memo you can set **"Column"**, **"Values to leave out"**, and a template. A memo is not added when its cell is empty or equals one of the **"Values to leave out"**. In a template, `{value}` is replaced by the cell value; for example, with `{value}回目` the value `3` becomes `3回目`. When there are several memos, they are joined with the **"Separator"**.

Under **"Balance column (leave empty to skip)"** you can give a balance column.

The memo and the balance are only there for you to check in this screen's parsed result. They are not saved in journal entries. The description of a journal entry comes from the value of the column you give under **"Description columns (the first non-empty one is used)"**.

### 7-6. Check the parsed result

When you choose a sample CSV, the parsed result appears as a table of date, description, amount, side, balance and memo. At most the first 20 transactions are shown, but every row is read when you import. Compare it with the original CSV:

- Does the number of transactions match the CSV?
- Are the dates and amounts correct?
- Is the side correct as a debit or credit of the bank or card account?

If a column name you entered for the description or amount is not in the sample CSV, that column is read as empty and a notice listing those column names appears with the parsed result. With **"The first row is the header"**, the same notice also appears when the sample contains only the header row (zero transactions), as long as all of the required column names are present but a description or amount column is missing.

If the CSV cannot be read, the reason (a required column is not found, a date cannot be read, and so on) is shown as an error. While the form has problems, no parsed result is shown. You can save a format without a sample CSV, but it is a good idea to check it against a sample at least once before saving.

### 7-7. Duplicate and delete

Press **"Duplicate"** on a custom format to add a new custom format with the same settings and **"(copy)"** added after its display name. If the name is long, the original name is shortened so the result stays within the 40-character limit on display names. Built-in formats cannot be duplicated; to start from a built-in format, choose it under **"Start from"** in **"New format"**.

Press **"Delete"** and choose **"Delete"** in the confirmation dialog to remove the format. This cannot be undone. Batches already imported with the deleted format stay, and the import history shows **"Deleted CSV format"** as their parser.

### 7-8. Export and import as JSON

In the **"JSON file"** section you can turn formats into a JSON file to keep them or move them to another device.

- **"Export all as JSON"** writes all custom formats and edited built-in formats into one file. **"Export JSON"** on a row writes only that format. The file holds only the format settings, never a sample CSV or transaction data
- Choose a file under **"Import JSON"**. The file can be up to 1 MB, and one file can hold 1 to 100 formats
- Before anything is read in, the whole file is checked. If even one format has a problem, nothing is imported. The message names which format and which field has the problem (using the same field name as the editing screen) and the reason. When an entry is not shaped like a definition, or contains an unrecognized item name, no field name is shown and the message says that the entry is not a CSV format definition. If the file contains a format exported by a newer version of aoiko than this one, the message says that format cannot be read
- If there is no problem, the dialog **"Import this CSV format file?"** lists, for each format, its display name, its account (code and account name; a code that is not in the chart of accounts shows **"Not in the chart of accounts"**), and its encoding. A format whose display name is the same as or looks like a built-in format's is marked **"Same as or looks like a built-in format's name"**, and a format whose display name is the same as or looks like that of an existing custom format, or of another format in the same file, is marked **"Same as or looks like another custom format's name"**. Names are compared in the same way as for the warnings in the form. Neither mark stops you from adding the formats. Press **"Add"** to add them, or **"Cancel"** to add nothing
- Every imported format is added as a new custom format, even if it came from an edited built-in format, and appears in the **"Custom formats"** group of the parser list on the import screen. Existing formats and built-in formats are not changed
- You can keep up to 200 formats in total, counting custom formats and edited built-in formats together. If importing would take you over 200, nothing is added and an error is shown. The same limit applies to creating, duplicating, and saving a built-in format for the first time
- Saved formats that cannot be read, or whose definition has a problem, are not shown in the list but still count toward the limit of 200. When there are any, an **"Unused CSV formats"** section appears on the editing screen with the number of such formats and their names (**"(name unreadable)"** when the name cannot be read). Press **"Delete"** on a row and choose **"Delete"** in the confirmation dialog to remove it and free up a slot

### 7-9. The account check on import

The format's **"Account"** is checked for each year of the rows being imported. When you load a CSV, for the year of each row's date, aoiko checks whether that year's chart of accounts contains the format's account code. If the year has no accounts at all, the check uses the accounts of the latest earlier year that has accounts (or, if there is no earlier year, the earliest later year that has accounts). Whether an account is active or inactive does not matter. Built-in formats get the same check.

If any year lacks the account code, an error naming the code and the years is shown. The rows stay in the table, but counterpart accounts are not filled in automatically by rules, vendors or AI, and **"Fill missing accounts with AI"** and the register button cannot be pressed. The same check runs again when you register, and if the account is missing nothing is registered.

To fix it, open the editing screen ([§ 7-2](#7-2-create-a-format-or-edit-a-built-in-one)), choose a different **"Account"** that exists in that year's chart of accounts, and save. Saving changes the format, so the loaded table is discarded (see the next section); choose the CSV again. A format imported from a JSON file can carry a code that is not in the chart of accounts; **"Not in the chart of accounts"** in the confirmation dialog is the sign.

### 7-10. When the format changes during an import

If the format you are using changes while a CSV is loaded and its table is shown (you saved an edit, restored a built-in format, switched **"Use custom and edited CSV formats"**, and so on), the message **"The loaded table was discarded because the CSV format changed. Please select the file again."** appears and the table is discarded. If AI classification was running, its result is not applied either. If the format changes while you are registering, nothing is registered. This keeps rows that were read with the old format from being registered under the changed one. Choose the CSV again and it is read with the new format.

## 8. Next steps

- See aggregates of what you booked → [06. Reports](06-reports_en.md)
- Import paper receipts → [04. Receipt OCR](04-receipt-ocr_en.md)
- Import order details from Amazon / Rakuten etc. → [05. Order import](05-order-import_en.md)