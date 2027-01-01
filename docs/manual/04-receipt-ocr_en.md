# 04. Receipt OCR

Generate journal candidates from photos or images of paper receipts.

**Language**: [日本語](04-receipt-ocr.md) | **English** | [繁體中文](04-receipt-ocr_zh-TW.md)

> **By the end of this chapter you can**
> - Choose per receipt between the "AI engine" and the "Built-in rule engine", extract date, vendor, total, and qualified invoice registration number, and turn it into a journal entry
> - Understand what each of the built-in rule engine's sub-engines can and cannot read
> - Know which path sends data off the device and which does not
> - Understand the pre-send confirmation dialog and the "Don't ask again" toggle
>
> **Prerequisites**: to use the AI engine, configure Gemini or an OpenAI-compatible endpoint (Apple Intelligence and the browser built-in AI need no setup and appear when available) in [01. § 7](01-setup_en.md#7-prepare-ocr--ai-if-needed) first. This is not required if you only use the built-in rule engine.

## 1. Picking a reading method (summary)

The reading method (AI engine or built-in rule engine) and which sub-engine the built-in rule engine uses are both chosen on the Receipt OCR screen itself. Settings only chooses which AI engine is used.

| Reading method | Off-device transmission | Required |
|---|---|---|
| **AI engine** (Gemini) | Yes | Gemini API key |
| **AI engine** (OpenAI-compatible / Ollama etc.) | None for localhost / Yes for remote | Endpoint + vision-capable model |
<!-- only:apple -->
| **AI engine** (Apple Intelligence) | None | Appears only on a supported device with macOS 26 / iOS 26 or later and the system setting turned on |
<!-- /only -->
<!-- only:browser -->
| **AI engine** (your browser's built-in AI) | None | Appears only when the browser already holds the AI model |
<!-- /only -->
| **Built-in rule engine** (Tesseract) | None | None — always available on this device |
<!-- only:apple -->
| **Built-in rule engine** (the OS's built-in text recognition) | None | None — always available on every OS aoiko supports |
<!-- /only -->
<!-- only:windows -->
| **Built-in rule engine** (the OS's built-in text recognition) | None | Supported devices only; re-checked automatically every time the Receipt OCR screen opens |
<!-- /only -->

> Detailed AI engine setup is in [01. § 7](01-setup_en.md#7-prepare-ocr--ai-if-needed).

## 2. Import flow

Click **"Receipts"** in the navigation to open the Receipt OCR screen.

### 2-1. Choose an image

Click the file input under **"1. Choose an image"**:

- PC: pick a JPEG / PNG / GIF / WebP / BMP / HEIC image from the file dialog
- Phone or tablet: choose from the photo library, take a photo on the spot, or pick a file

The chosen image is shown as a preview below.

> **Capture tips**:
> - Flat surface, avoid shadows
> - Whole receipt in frame
> - Avoid fluorescent-light glare
> - For a receipt of a few thousand yen, about 1–2 MP is plenty

### 2-2. Analyze

Below the preview, a two-way switch for the reading method appears: **"AI engine"** / **"Built-in rule engine"**.

- Choosing **"AI engine"** shows one line below stating the engine actually in use (matching the Settings choice)
- Choosing **"Built-in rule engine"**:
  - A **"Reading engine"** dropdown appears only when this device has two or more usable sub-engines
<!-- only:browser -->
  - Only one sub-engine (Tesseract) is ever usable here, so no dropdown appears and it is used directly
<!-- /only -->
<!-- only:apple -->
  - Tesseract and the OS's built-in text recognition are both always usable, so the dropdown always appears
<!-- /only -->
<!-- only:windows -->
  - When only one is usable (most devices), no dropdown appears and that one is used directly
<!-- /only -->
<!-- only:apple -->
  - Whether the OS's built-in text recognition includes Japanese depends on the OS version, and it is already included in every macOS, iOS, and iPadOS version aoiko supports
<!-- /only -->
<!-- only:windows -->
  - The OS's built-in text recognition is offered only on supported devices. It is re-checked with the device every time the Receipt OCR screen opens, so after you add Japanese text recognition to the OS, it becomes selectable when you reopen the screen
<!-- /only -->

Once chosen, click **"Analyze"** to send to the selected reading method.

#### AI engine (Gemini / remote OpenAI-compatible): pre-send confirmation

Because data leaves the device, the **"Confirm send to external AI"** dialog appears right after you click the button:

> This data (a receipt image, the description and amount of unclassified CSV rows with the source account and the candidate counterpart accounts, or the full pasted order-page text — check it for delivery names and addresses) will be sent to [host]. It is handled per the destination's privacy policy and your API plan. Free tiers may be used for model training; a paid-tier API key is recommended for sensitive receipts. Proceed?
>
> ☐ Don't ask again

- Check the content, then click **"Send"** to proceed
- **"Cancel"** to abort
- Checking "Don't ask again" before "Send" skips this dialog for all future external sends (one flag shared by OCR, CSV, and order-import AI sends)

> **If you've checked it**: if that was a mistake, undo it from **Settings > Basic info > "Restore hidden confirmations"**. **Settings > Data management > "Delete all data"** also clears it but wipes your books — last resort only.
<!-- only:browser -->

#### AI engine (your browser's built-in AI): no dialog

aoiko itself sends nothing, so no confirmation dialog appears. Whether inference runs on your device or in an external service is decided by the browser's implementation. This engine is selectable only when your browser already holds the AI model (aoiko never fetches it).
<!-- /only -->
<!-- only:browser -->

#### Built-in rule engine (Tesseract): no dialog
<!-- /only -->
<!-- only:native -->
#### Built-in rule engine (Tesseract, the OS's built-in text recognition): no dialog
<!-- /only -->

Tesseract processes on-device only, so no confirmation appears.
<!-- only:browser -->
Its language data (`jpn.traineddata`) is served by aoiko itself. It's fetched on your first scan and saved on this device, so it works offline afterwards. It's fetched again after you clear this site's browser data, or when aoiko updates the language data. On your very first visit, if you scan before that save finishes, that scan fetches it over the network and your next scan fetches it again.
<!-- /only -->
<!-- only:native -->
Its language data (`jpn.traineddata`) is bundled with the app itself, so no external request is ever made, even on your first scan.
<!-- /only -->
<!-- only:apple -->

The OS's built-in text recognition shows no dialog either, and fetches nothing extra at all — recognition runs entirely on-device using the OS's own engine.
<!-- /only -->
<!-- only:windows -->

The OS's built-in text recognition shows no dialog either, and aoiko itself fetches nothing extra at all — recognition runs entirely on-device using the OS's own engine. Reading Japanese requires the Japanese OCR language feature to be present in Windows (preinstalled, or added in Windows settings); aoiko neither downloads nor installs it.
<!-- /only -->

#### Moving to another screen while analyzing, and stopping

Analysis can take from a few seconds to several tens of seconds. In the meantime you can move to other screens and carry on, for example reviewing journal entries.

- While it runs, a round mark appears next to **"Receipts"** in the navigation: yellow while it runs, blue when it finishes, and red if it fails. When the screen is narrow and the navigation is folded into a menu button, the button shows the mark too (if there are several, only one is shown, in the order red, blue, yellow). Opening the menu also shows the state in words: **"Analyzing"**, **"Ready to review"**, or **"Failed"**. A notice also appears at the bottom of the screen; select it to return to the Receipts screen. The notice disappears after a few seconds, but the mark stays until you open the Receipts screen
- When you return, the chosen image and the extracted result are still there. They are kept until you register the entry or discard them with **"Cancel"**
- Reloading the page, or closing the tab or app, loses the image and the result (a confirmation appears when you try to close)
- Only one analysis runs at a time. While any of Receipts, Orders, or the AI classification on the CSV import screen is analyzing, the analyze buttons on the other screens are disabled and show "Another analysis is already running, so this one can't start."
- You cannot choose a different image while analyzing. This keeps the result and the image from getting out of step
- **"Stop analysis"** cancels it, and the result of a cancelled analysis is not used. Most engines stop right away
<!-- only:apple -->
- Apple Intelligence and the OS's built-in text recognition cannot be interrupted. After you cancel, "**Stopping…**" stays on screen until the processing ends, and then you can start the next analysis
<!-- /only -->
<!-- only:windows -->
- The OS's built-in text recognition cannot be interrupted. After you cancel, "**Stopping…**" stays on screen until the processing ends, and then you can start the next analysis
<!-- /only -->
- Cancelling does not take back data that has already been sent to an external AI

### 2-3. Review and edit the extracted result

When done, **"2. Extracted result (editable)"** expands below:

| Field | Content |
|---|---|
| Transaction date | Receipt date, `YYYY-MM-DD` |
| Vendor | The store or vendor name (editable) |
| Total amount (¥) | Tax-inclusive total (editable, integer) |
| Amount by tax rate (tax included) | One row per tax rate (editable, see below) |
| Invoice registration number | Shown only when a T+13 number is recognized (informational) |
| Line items | Collapsible list if any (informational; not reflected in the entry) |
<!-- only:browser -->

> **AI engine path vs built-in rule engine path**:
> - The AI engine extracts vendor and total, and picks up line items
> - The built-in rule engine (Tesseract) only extracts **date, total, T+13 invoice number, and, when they add up to the total, the amounts per tax rate** by rule-based extraction. **Vendor and items are left blank**. Raw OCR text is only held in memory as internal extraction data until you save the entry: it is not shown on any screen and not saved to the journal entry (description or memo)
<!-- /only -->
<!-- only:native -->
> **AI engine path vs built-in rule engine path**:
> - The AI engine extracts vendor and total, and picks up line items
> - Tesseract, one of the built-in rule engine's sub-engines, only extracts **date, total, T+13 invoice number, and, when they add up to the total, the amounts per tax rate** by rule-based extraction. **Vendor and items are left blank**
> - The OS's built-in text recognition, the other sub-engine, also extracts the **vendor** and **line items** on top of that. It returns the position and size of every word, so the line printed largest at the top of the receipt is taken as the vendor name, and rows between the top of the receipt and the total with a name on the left and an amount on the right are taken as items
> - For both paths, raw OCR text is only held in memory as internal extraction data until you save the entry: it is not shown on any screen and not saved to the journal entry (description or memo)
<!-- /only -->

#### Amounts by tax rate

Below the total, the **"Amount by tax rate (tax included)"** rows are listed. Each row holds the tax-inclusive amount for one rate, and saving creates one debit line per row.

- Rows are filled in automatically only when the built-in rule engine reads per-rate amounts printed on the receipt, such as "8%対象 ¥540" and "10%対象 ¥1,100", and they add up to the total amount (Standard 10% first, then Reduced 8%, then Reduced 1%). The AI engines do not fill them in
- A line that says 軽減 without a rate, such as "軽減対象", is read as 1% when the transaction date is from April 1, 2027 to March 31, 2029, and as 8% otherwise. When the transaction date cannot be read, the amounts are not split by rate. When a receipt has both a 軽減 line without a rate and a line at 8% or 1%, either the amounts are not split by rate, or the line without a rate is also read as 8%
- Otherwise a single row starts with the extracted tax rate, or "Out of scope" when no rate was read. Change its rate, or use "Add row", to match the receipt
- Each row's rate can be "Standard 10%", "Reduced 8%", "Reduced 1% (food)" or "Out of scope". "Reduced 1% (food)" appears when the transaction date is April 1, 2027 or later. A note about the rate appears under a row that is at 8% within the period, or at 1% outside it. Use "Out of scope" for amounts that carry no consumption tax. Rows marked out of scope are not counted as input tax
- While there is only one row, editing the total amount updates that row's amount too
- If the row amounts do not add up to the total, two rows share a rate, or an amount is not an integer, an error is shown and "Save entry" stays disabled

#### Built-in rule engine warning banner

For built-in rule engine output, a caution banner appears below the result header. For Tesseract:

> Result from purely local OCR (Tesseract). Be sure to check and correct the total, date, and vendor. The full OCR text is neither shown on screen nor saved with the entry.
<!-- only:native -->

For the OS's built-in text recognition:

> Result from the OS's built-in text recognition. Be sure to check and correct the total, date, and vendor. The full OCR text is neither shown on screen nor saved with the entry.
<!-- /only -->

### 2-4. Choose counterpart account and payment source

Two dropdowns at the bottom of the result:

| Dropdown | Default | Meaning |
|---|---|---|
| **Counterpart account (expense)** | `5910 雑費` (Miscellaneous expenses) | The expense account for this receipt |
| **Payment source** | `1110 現金` (Cash) | How it was paid (cash / ordinary deposit / payable etc.) |

For a simple business expense (no home-office allocation), switch to the appropriate account (e.g. food receipt → `5170 接待交際費` (Entertainment expenses); stationery → `5200 消耗品費` (Consumables)).

For card payment, change **"Payment source"** to `2120 未払金` (Other payables) (or the subaccount of that specific card if you use them).

### 2-5. Save

Click **"Save entry"** to confirm. An entry (debit = expense, one line per tax-rate row / credit = payment source) is created and shown in the Home recent list.

> If an **invoice registration number** was extracted, the line is saved with its `invoiceCompliant` flag set to `true` (shown as "Qualified"; eligible for input tax credit under general taxation).

## 3. Practical tips per engine

### AI engine (OpenAI-compatible / Ollama, LM Studio etc.)

- **Vision-capable model required** (text-only models fail on image input)
<!-- only:browser -->
- To point it at localhost, allow aoiko's public URL in Ollama's `OLLAMA_ORIGINS` setting
<!-- /only -->
<!-- only:native -->
- No extra setup needed for localhost either — the app relays the request
<!-- /only -->
<!-- only:apple -->

### AI engine (Apple Intelligence)

- No API key or endpoint setup needed. Appears when the device is supported, macOS 26 / iOS 26 or later, and the system setting is on
- Reading and structuring run entirely on-device; neither the image nor its contents are sent externally
- Always verify and correct manually
<!-- /only -->
<!-- only:browser -->

### AI engine (your browser's built-in AI)

- No API key or endpoint setup needed. Appears in the picker only when your browser already holds the AI model
- Images and text share one context window, so full-size images may not fit; they're downscaled before sending
- Always verify and correct manually
<!-- /only -->

### Built-in rule engine (Tesseract)

- Vendor and items are never extracted (those fields stay empty)
- T+13 invoice number is extracted by regex (`T` + 13 digits). If the `T` was not read, a 13-digit number on a line labeled 登録番号 or インボイス is used instead
- Date and total are filled in only when the matching pattern is detected; otherwise the field stays empty. Always verify and correct manually
<!-- only:browser -->
- The language data is served by aoiko itself. It's fetched on your first scan and saved on this device, so it works offline afterwards (clearing this site's browser data, or an update to the language data, triggers another fetch)
<!-- /only -->
<!-- only:native -->
- The language data is bundled with the app itself, so there is no external communication, even on your first scan
<!-- /only -->
<!-- only:apple -->

### Built-in rule engine (the OS's built-in text recognition)

- No AI engine needed, and no extra download
- On top of date, total, invoice number and, when they add up to the total, the amounts per tax rate, it also extracts the **vendor** and **line items**. Position and size come back per word, so the largest line at the top of the receipt becomes the vendor name, and rows between the top of the receipt and the total with a name on the left and an amount on the right become items. Misreadings pass straight through, so still check them
- The total is the rightmost amount on the line carrying the total keyword, so a layout that prints a quantity on the same line (`合計／ 1点 ¥159`) does not yield the quantity
- Rows of the "text on the left, digits on the right" form such as phone numbers, cash register numbers and slip numbers, rows whose words contain separators, and rows whose left side is a date or digits only are not picked up as items
- Always verify and correct the total and date
<!-- /only -->
<!-- only:windows -->

### Built-in rule engine (the OS's built-in text recognition)

- No AI engine needed, and aoiko itself downloads nothing extra
- On top of date, total, invoice number and, when they add up to the total, the amounts per tax rate, it also extracts the **vendor** and **line items**. Position and size come back per word, so the largest line at the top of the receipt becomes the vendor name, and rows between the top of the receipt and the total with a name on the left and an amount on the right become items. Misreadings pass straight through, so still check them
- The total is the rightmost amount on the line carrying the total keyword, so a layout that prints a quantity on the same line (`合計／ 1点 ¥159`) does not yield the quantity
- Rows of the "text on the left, digits on the right" form such as phone numbers, cash register numbers and slip numbers, rows whose words contain separators, and rows whose left side is a date or digits only are not picked up as items
- Always verify and correct the total and date
<!-- /only -->
<!-- only:apple -->
- The leading `T` of the invoice number is sometimes dropped. Text recognition returns several candidates per word, so the candidates are searched in order for one matching `T` plus exactly 13 digits. If no candidate has the right digit count the field is left blank (a wrong number that happens to have the right format would go unnoticed even if you looked at it)
- Whether this text recognition includes Japanese depends on the OS version, and it is already included in every macOS, iOS, and iPadOS version aoiko supports
<!-- /only -->
<!-- only:windows -->
- The leading `T` of the invoice number is sometimes dropped. Text recognition returns only one result per word, with no second candidate to fall back on. If it does not match `T` plus exactly 13 digits, the field is left blank (a wrong number that happens to have the right format would go unnoticed even if you looked at it)
- **Not every device can use it.** It is offered only when Japanese text recognition is present in the OS. Availability is re-checked every time the Receipt OCR screen opens, so after you add Japanese text recognition to the OS, it becomes selectable when you reopen the screen
<!-- /only -->

## 4. Troubleshooting

| Symptom | Action |
|---|---|
| Total is off | Retake or edit manually |
| Date is empty | aoiko tries to read both `YYYY/MM/DD` and Reiwa-era (令和○年) dates. If it still can't be read, enter it manually |
| Vendor has stray Latin characters or is garbled | Improve photo quality and resolution. Tesseract does not extract the vendor, so type it in |
| Invoice number not detected | Retake the photo centered on the printed number, with good lighting |
| Connection error | Check API key / endpoint in Settings via **"Test connection"** |

## 5. Privacy notes

- If a receipt shows third-party personal information (customer names, addresses), check before sending it to the AI engine
- See [PRIVACY_en.md](../../PRIVACY_en.md) for details

## 6. Next steps

- For itemized imports from Amazon / Rakuten etc. → [05. Order import](05-order-import_en.md)
- Review and edit imported entries → [02. Creating journal entries](02-journal_en.md)