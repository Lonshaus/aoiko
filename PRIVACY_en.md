# Privacy Policy

**Language**: [日本語](PRIVACY.md) | **English** | [繁體中文](PRIVACY_zh-TW.md)

aoiko is a pure-frontend app with **no servers**. As a rule, user data **never leaves your device**. This document spells out what data is collected and sent.

## Information collected: none

The developer / distributor **collects none of the following** from users:

- Personally identifiable information (name, address, phone, email)
- Bookkeeping data, journal entries, transaction history
- API keys, credentials
- Device information, IP address
- Usage analytics (telemetry, analytics)
- Cookies, local-storage trackers
<!-- only:native -->

In-app purchases (the supporter feature) are processed by the store (App Store / Microsoft Store etc.) itself — payment details such as card numbers never reach aoiko. The only item sold now is the supporter badge. All that is stored on your device is the supporter-badge purchase date and the stamps you previously purchased (each with its design, the purchase date, and a purchase time used for ordering); none of it identifies you personally.
<!-- /only -->
<!-- only:apple -->

The iOS edition's `PrivacyInfo.xcprivacy` declares tracking (NSPrivacyTracking) as false and lists no collected data types. The only required-reason API it declares is file-timestamp access (C617.1).
<!-- /only -->
<!-- only:browser -->

The **HTTP access logs** of the host serving <https://aoiko.lonshaus.net> (and the old URL, <https://aoiko.pages.dev>, while it still works) may exist per that service's policy. aoiko cannot control this.
<!-- /only -->

## Data stored on your device
<!-- only:browser -->

The following is stored in your browser's **IndexedDB** (database `aoiko`):
<!-- /only -->
<!-- only:native -->

The following is stored in the app's managed storage (database `aoiko`):
<!-- /only -->

| Data | Storage | Sent to |
|---|---|---|
| Journal entries, lines, chart of accounts, vendors, subaccounts | IndexedDB | Not sent (except that the accounts offered as candidates, with code, name, description and examples, are sent when you use generative AI classification or "Ask AI for suggestions" in simple input with an external engine) |
| Fixed assets | IndexedDB | Not sent |
| Receipt photos (attached images) | IndexedDB | Not sent (no screen to update or delete them; included in backups only when "Receipt photos" is selected, which it is by default and which is available only together with "Bookkeeping data") |
| Per-account home-office allocation ratios (in settings) | IndexedDB | Not sent (in backups, part of "Business and filing settings", included by default) |
| Invoices and quotes | IndexedDB | Not sent |
| Simple inventory item master | IndexedDB | Not sent |
| Frequent items (item name, account codes, tax rate, amount) | IndexedDB | Not sent (in backups they are part of "Bookkeeping data". Restoring "Bookkeeping data" replaces the items on this device with the backup's. Restoring an earlier backup without items removes the items on this device) |
| Pending items (text you typed as the description, expense or income, date, amount, payment method, account and so on; attached photos are stored as receipt photos) | IndexedDB | Not sent automatically (if you bring one back and press "Ask AI for suggestions", the description text is sent). In backups they are part of "Bookkeeping data" and are always included in automatic backups (and uploaded to the sync service if the destination is inside a synced folder). Photos are part of "Receipt photos". Restoring "Bookkeeping data" replaces the items on this device with the backup's, and restoring an earlier backup without them removes them |
| Account display answers (industry, and whether you have purchases or stock, salaries, promissory notes and loans) | IndexedDB | Not sent (in backups they are part of "Business and filing settings", included by default. Restoring that item replaces the answers with the backup's. Restoring an earlier backup without answers returns them to not set) |
| Budgets | IndexedDB | Not sent |
| Receivables and payables | IndexedDB | Not sent |
| Income and tax deduction inputs (names, ages, and income of dependents and family employees; whether another person claims a dependent; the spouse's income and age; disability, single-parent, and similar statuses; salary, pension, and other income; medical expenses and insurance premiums; names and addresses of real-estate payees; interest, dividends, capital gains taxed together with other income, and occasional income [including the type, payer name, and payer address]; filing notices [closure date, year of withdrawal from blue-return filing, contents of valuation and depreciation method notices], etc.) | IndexedDB | Not sent (in backups, part of "Bookkeeping data": always in automatic backups, and left out of a manual export only when you deselect "Bookkeeping data") |
| CSV-import classification rules | IndexedDB | Not sent |
| CSV formats you made and built-in CSV formats you edited (format name, source account code, CSV column names, text entered in conditions, etc.) | IndexedDB | Not sent (in backups, part of "Bookkeeping data"; the "Use custom and edited CSV formats" setting is part of "Business and filing settings". Restoring "Bookkeeping data" replaces the CSV formats on this device with those in the backup; restoring a backup from a version without CSV formats deletes them. The sample CSV you load while making a format is not saved) |
| Filed-year snapshots | IndexedDB | Not sent |
<!-- only:native -->
| Stamps (design and purchase date/time) and the supporter-badge purchase date | IndexedDB | Not sent (excluded from backup; kept as-is across restore) |
<!-- /only -->
| Gemini API key | IndexedDB | When you start generative AI classification, OCR, order import, or "Ask AI for suggestions" in simple input (via the confirmation dialog), and also when you press "Fetch model list" (which also saves the key) or "Test connection" in Settings (these two skip the dialog), sent to the Gemini API as a URL query parameter. Not included in backups by default. It is written unencrypted only when "API keys" is selected in "Items to include in backups" or in "Choose what to export". If you select it in "Items to include in backups", it is written to the backup folder on every automatic backup (and uploaded to the sync service if that folder is synced), and "Export backup" also starts with it selected. Deselecting it later does not remove the key from backups already written: it stays until those backups are removed by "Delete old backups" or you delete them by hand (a sync service that keeps earlier versions of files may hold it even longer). If you had turned on the earlier setting that put API keys into backups in an earlier version, "API keys" is already selected. On restore, the key is replaced only when you select "API keys"; otherwise the key on this device is kept |
| OpenAI-compatible API key, baseURL | IndexedDB | When you start generative AI classification, OCR, order import, or "Ask AI for suggestions" in simple input (via the confirmation dialog), and also when you press "Fetch model list" or "Test connection" in Settings (these two skip the dialog; "Save" sends nothing), sent to your specified baseURL via an `Authorization: Bearer` header (not sent off-device when localhost is specified). In backups and on restore the API key is handled like the Gemini API key. The baseURL is part of "AI and external sending settings", included by default in both automatic backups and exports (you can deselect it); on restore it is replaced only when you select "AI and external sending settings" yourself |
| Business profile (trade name, invoice registration number) | IndexedDB | Not sent (in backups, part of "Business and filing settings", included by default) |
| Filer info (user identification number, name, place for tax payment, address, business office location, tax office) | IndexedDB | Not sent (whether backups include it is chosen with the "Filer info (user identification number, name, place for tax payment, address, business office location, tax office)" item, not included by default. If you had turned on the earlier setting that put filer info into backups in an earlier version, it is already selected. When you restore a backup that contains filer info, it starts selected; restoring without selecting it keeps the filer info already on the device) |
| Backup folder handle | IndexedDB | Not sent |
| Import history (file name, identifier of the CSV format used, row count, date and time, file hash) | IndexedDB | Not sent |
<!-- only:browser -->
| Copy of the ledger (kept temporarily, only after the browser component has closed the connection to the database. It holds all the IndexedDB data in this table, such as journal entries, receipt photos and settings, including filer info (user identification number, name, address, etc.) that you did not select for backups, and the baseURL of an OpenAI-compatible server. API keys and the backup folder are not included) | OPFS | Not sent (deleted automatically when it is no longer needed, and by "Delete all data") |
<!-- /only -->
<!-- only:windows -->
| Copy of the ledger (kept temporarily, only after the browser component has closed the connection to the database. It holds all the IndexedDB data in this table, such as journal entries, receipt photos and settings, including filer info (user identification number, name, address, etc.) that you did not select for backups, and the baseURL of an OpenAI-compatible server. API keys and the backup folder are not included) | The app's storage area | Not sent (deleted automatically when it is no longer needed, and by "Delete all data") |
<!-- /only -->

The record of your consent to the disclaimer, confirmations you turned off with "Don't ask again" and similar, the backup folder, the choice of items to include in backups, and the like stay on this device only. They are not included in backups, and restoring does not change their values on this device.
<!-- only:browser -->

Besides these, the display language is kept in localStorage, and short-lived hand-offs such as the result notice right after a backup restore and the destination when moving between screens are kept in sessionStorage. sessionStorage is cleared when the tab is closed, but if the browser restores a closed tab or a previous session, its contents may come back as well. None of this is sent. While a copy of the ledger is kept because the connection was closed, a marker for it (a random identifier, dates and times, a count of starts, and a hash of the copy) is kept in localStorage. When you replace the current ledger with the copy, a checksum of the ledger at the time you confirmed is kept in sessionStorage until the page has reloaded. Neither is sent. Whether there has been a ledger with journal entries is kept in localStorage too. It is not sent, and "Delete all data" removes it.
<!-- /only -->
<!-- only:native -->

Besides these, the display language is kept in localStorage, and short-lived hand-offs such as the result notice right after a backup restore and the destination when moving between screens are kept in sessionStorage (cleared when the app is closed). None of this is sent. Whether there has been a ledger with journal entries is kept in localStorage too. It is not sent, and "Delete all data" removes it.
<!-- /only -->
<!-- only:windows -->

While a copy of the ledger is kept because the browser component closed the connection to the database, a marker for it (a random identifier, dates and times, a count of starts, and a hash of the copy) is kept in localStorage. When you replace the current ledger with the copy, a checksum of the ledger at the time you confirmed is kept in sessionStorage until the screen has reloaded. Neither is sent.
<!-- /only -->
<!-- only:browser -->

The browser edition also keeps the app's own files (so it works offline) and, if you use Tesseract, its recognition program and language data in Cache Storage. All of the above exists only locally on your device. **Clearing browser site data wipes it completely**.
<!-- /only -->
<!-- only:native -->

All of the above exists only locally on your device. **Deleting the app's data wipes it completely**.
<!-- /only -->
<!-- only:windows -->

Uninstalling the app deletes the data too.
<!-- /only -->
<!-- only:apple -->

On iPhone and iPad, deleting the app deletes the data too. On a Mac, the storage area remains after you delete the app.
<!-- /only -->

## Data sent off-device

### OCR / generative AI engines (optional, BYOK, selected in Settings)

When you **explicitly invoke** generative AI classification, receipt OCR, order import, or "Ask AI for suggestions" in simple input, and also when you press "Fetch model list" (for Gemini this also saves the API key) or "Test connection" in Settings, content or the API key is sent to the selected engine (the OpenAI-compatible "Save" button sends nothing):

- **Vision-capable generative AI path (Gemini / OpenAI-compatible)**: generative AI classification = the description and amount of each CSV-import row that is not marked "Skip" and has no counterpart account yet (except rows whose classification rules could not be evaluated), plus a question worded according to whether money was received, paid and so on, and the list of candidate counterpart accounts (code, name, description and examples). The account code of the import source is not sent, and rows with a description over 500 characters are not sent. "Ask AI for suggestions" = what you typed (up to 200 characters), whether it is an expense or income, and the list of candidate accounts (code, name, description and examples). OCR = receipt image (Base64) + extraction prompt (images whose long edge exceeds 2048px are downscaled and re-encoded as JPEG before sending, unless that does not make them smaller; anything else is sent as the original file, so any Exif data such as the shooting date and location goes with it). Order import = the full pasted text (including the delivery name, address, phone number, etc. if they were in the part you pasted) + extraction prompt
<!-- only:browser -->
- **Tesseract path (OCR only)**: no generative AI. The image is processed inside WASM on the device — never sent externally. The recognition program (worker and WASM) and the Japanese language data (`jpn.traineddata`) are fetched from aoiko's own server (<https://aoiko.lonshaus.net>, or <https://aoiko.pages.dev> if you opened the app at the old URL) the first time you read a receipt with Tesseract, stored in the browser's Cache Storage, and reused after that. No request goes anywhere other than aoiko's own server
<!-- /only -->
<!-- only:native -->
- **Tesseract path (OCR only)**: no generative AI. The image is processed inside WASM on the device — never sent externally. The recognition program and the Japanese language data (`jpn.traineddata`) are built into the app, so no request is made
<!-- /only -->
<!-- only:apple -->
- **The OS's built-in text recognition path (OCR only)**: no generative AI. The image is processed on-device by the recognition your operating system provides; aoiko guesses the vendor from the text and writes it to the description field. Item names are guessed too, but shown on screen only — never written to the journal entry. Nothing extra is downloaded either
<!-- /only -->
<!-- only:windows -->
- **The OS's built-in text recognition path (OCR only)**: no generative AI. The image is processed on-device by the recognition your operating system provides; aoiko guesses the vendor from the text and writes it to the description field. Item names are guessed too, but shown on screen only — never written to the journal entry. aoiko itself downloads nothing. Reading Japanese requires the Japanese OCR language feature to be present in Windows (preinstalled, or added in Windows settings); aoiko neither downloads nor installs it
<!-- /only -->
<!-- only:apple -->
- **Apple Intelligence path (generative AI classification, OCR and "Ask AI for suggestions" alike)**: inference runs entirely on the device and neither images nor text are sent externally. The model on the device is given, for classification, the description and amount of each row with the candidate accounts (code, name, category, description and examples), and, for "Ask AI for suggestions", what you typed, expense or income, and the candidate accounts. The model is downloaded by the operating system when Apple Intelligence is turned on; aoiko never fetches it or starts that download
<!-- /only -->
<!-- only:browser -->
- **Your browser's built-in AI path (generative AI classification, OCR and "Ask AI for suggestions" alike)**: for classification and "Ask AI for suggestions", the browser's AI is given a text with the same content as in the generative AI path above. aoiko itself sends nothing, but whether inference runs on the device or in an external service is decided by the browser's implementation (the API specification permits cloud-backed implementations, so aoiko cannot guarantee the content stays on the device). This engine can be used only when your browser already holds the AI model — aoiko never fetches that model itself
<!-- /only -->

| Engine (selected in Settings) | Destination | Off-device transmission |
|---|---|---|
| Google Gemini (default) | `generativelanguage.googleapis.com` | Yes (cloud) |
| OpenAI-compatible / Ollama etc. when localhost | On-device (e.g. `http://localhost:11434`) | **None** |
| OpenAI-compatible / Ollama etc. when remote | The host you specified | Yes |
<!-- only:browser -->
| Tesseract (purely local WASM OCR) | The image never leaves the device. The program and `jpn.traineddata` are fetched from aoiko's own server on first use and stored | **None** (no request goes anywhere other than aoiko's own server) |
<!-- /only -->
<!-- only:native -->
| Tesseract (purely local WASM OCR) | The image never leaves the device. `jpn.traineddata` is built into the app | **None** (no request is made) |
| The OS's built-in text recognition | The image never leaves the device | **None** (no external request is made) |
<!-- /only -->
<!-- only:apple -->
| Apple Intelligence | Images and text never leave the device | **None** (no external request is made) |
<!-- /only -->
<!-- only:browser -->
| Your browser's built-in AI | Decided by the browser's implementation (not necessarily on the device). Usable only when your browser already holds the AI model (aoiko never fetches it) | None from aoiko. **Whether the browser sends it externally is something aoiko cannot guarantee** |
<!-- /only -->
<!-- only:browser -->

- Requests go **directly** from your browser to the destination — aoiko has no management server in the path
<!-- /only -->
<!-- only:native -->
- Requests go **directly** from the app to the destination — aoiko has no management server in the path
<!-- /only -->
- For **cloud (external) engines, a pre-send confirmation dialog** is shown. You can turn it off with the setting's checkbox or "Don't ask again" in each dialog, but there are two settings: one covers generative AI classification, receipt OCR, and order import, and the other covers only "Ask AI for suggestions" in simple input. Both also apply to sending after you later change the engine or destination. The settings belong to each device and are not included in backups. Restoring does not change their values on this device, so a device where you turned the dialog off still skips it after a restore; on another device, you set it on that device. "Restore hidden confirmations" in Settings turns the dialog back on
- With an OpenAI-compatible server on localhost, the content above is still passed to that server. What the server does with it depends on its settings
- Gemini: data handling follows Google's privacy policy and your API plan contract; whether data is used for training depends on your plan (free vs. paid)
- When using a local engine (e.g. Ollama on localhost), data stays on the device (vision-capable model required for OCR). The engines that run entirely on the device send nothing either
- Tesseract: no generative AI is used. Extraction from WASM OCR text is rule-based (T+13-digit registration number, date, total, and the amounts per tax rate when they add up to the total; nothing else). Vendor and items are not guessed. Manual verification by the user is required
<!-- only:native -->
- The OS's built-in text recognition: no generative AI is used. Extraction from the OS recognition text is rule-based (T+13-digit registration number, date, total, and the amounts per tax rate when they add up to the total). In addition, aoiko guesses the vendor and writes it to the description field; item names are guessed too but shown on screen only, never written to the journal entry. Manual verification by the user is required
<!-- /only -->
<!-- only:apple -->
- Apple Intelligence: inference runs on the device and none of your data is sent externally. It appears as an option only when this device supports Apple Intelligence
<!-- /only -->
<!-- only:browser -->
- Your browser's built-in AI: aoiko never sends your data anywhere, but whether inference runs on the device is up to the browser's implementation (the specification permits cloud-backed implementations). This engine can be used only when your browser already holds the AI model, and whether or when the browser obtains that model is outside aoiko's control
<!-- /only -->

### Backup (your choice)

| Method | Destination |
|---|---|
<!-- only:browser -->
| A sync folder (File System Access API, on browsers that support it) | The **local** folder you choose |
| OPFS (the fallback on browsers that don't; the copy of the ledger is kept here on browsers that do as well) | Browser-managed **on-device** storage |
| Manual export | Your "Downloads" folder |
<!-- /only -->
<!-- only:native -->
| A sync folder (the app remembers one) | The **local** folder you choose |
<!-- /only -->
<!-- only:windows -->
| Manual export | The location you choose |
<!-- /only -->
<!-- only:apple -->
| Manual export | On a Mac, the location you choose. On iPhone and iPad there is no location picker; the file is saved to this app's Documents folder (you can get it from the Files app) |
<!-- /only -->

**Nothing** is sent to any aoiko server. However, if the backup destination is inside a folder synced by Google Drive, iCloud Drive, Dropbox, OneDrive, or a similar service, that service's sync app uploads the backup to the service. By default, backups contain bookkeeping data (including third parties' personal information, such as the names and income of dependents and the names and addresses of real-estate payees), receipt photos, business and filing settings, and AI and external sending settings (including the destination). API keys (unencrypted) and filer info are included only when you select them. Deselecting an item does not change backups already written. Receipt photos already written to the backup folder also stay until "Delete unused receipt photos" removes them or you delete them by hand. That setting removes a photo in the cleanup that runs with a backup when at least 24 hours have passed since the last completed cleanup, after the given number of days has passed since the newest backup that references it, or, when "Delete old backups" is on, after every backup that references it has been deleted.
<!-- only:browser -->

Backups saved in OPFS cannot be viewed as files or deleted by hand. They are removed only by the "Delete old backups" and "Delete unused receipt photos" settings, by "Delete all data" in Settings, or by clearing the browser's site data.
<!-- /only -->

## Cookies and trackers

- aoiko itself uses no cookies
- No third-party advertising or analytics tags
<!-- only:browser -->
- aoiko's server sends `Referrer-Policy: no-referrer`, so requests from aoiko to outside services (such as AI APIs) and links you open from aoiko carry no Referer header
<!-- /only -->

## Legal alignment

- Intended for use within Japan. The "personal information handling business operator" requirement under the Act on the Protection of Personal Information is considered **not applicable** because aoiko's developer / distributor does not collect personal information from users.
- The user is responsible for managing third-party personal information (vendor names, customer names on receipts, etc.) that they handle via aoiko.
- Use in the EU is not contemplated; aoiko is unlikely to count as a data controller under the GDPR, since no data is collected.

## Change history

This policy may change without notice. Material changes can be tracked in aoiko's CHANGELOG.