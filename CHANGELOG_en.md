# Changelog

**Language**: [日本語](CHANGELOG.md) | **English** | [繁體中文](CHANGELOG_zh-TW.md)

This file follows the [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) format and the versions follow [Semantic Versioning](https://semver.org/). For aoiko, a "breaking change" (major) means a change that makes existing backup JSON or in-browser data (IndexedDB) unreadable by the new version.

## [2.1.0] - 2026-12-25

Import with your own CSV formats, receipt entries split by tax rate, and the special rule for the life insurance deduction. Because the consent documents changed, you'll be asked to agree again on the next launch.

### Changed

- Added the special rule for the life insurance deduction. For 2026 (Reiwa 8) and 2027 (Reiwa 9), if you have a dependent under 23, the general life insurance deduction under the new system is calculated with the formula that has a ¥60,000 maximum. It applies to the on-screen estimate and to the 2026 .xtx file
- Dependents on the Income & tax deductions screen have a new "Claimed by someone else" option. People you check are left out of the dependent deduction, specific relative special deduction and disability deduction, but still count for the life insurance deduction special rule and the income adjustment deduction. Use it, for example, when both spouses work and the other one claims the dependent deduction for a child
- You can now import with CSV formats you make yourself or with edited versions of the built-in formats. Turn on "Use custom and edited CSV formats" in Settings to use them. Formats can be exported and imported as JSON files and are included in backups
- The Receipts screen can now create journal entries with a separate line for each tax rate. When the amounts per tax rate can be read, the lines are split automatically
- The disclaimer, privacy policy and security policy were updated to match how the app actually works
- Stability improvements

### Fixed

- When you typed a debit amount one character at a time in a journal entry, only the first character was copied to the credit side
- On narrow screens, journal entry lines ran past the right edge of the form
- Receipt totals were read incorrectly when digit separators were garbled, when 0 and O were confused, or when the amount tendered or the change was taken for the total. The total is now checked against every line of the receipt and the sum of the items
- Reading receipts with long runs of spaces took too long
- The Import screen froze when a regular expression rule took a long time to match. Rows that take too long now show "Rule undecided" and their counterpart account stays empty, and a rule that is stopped twice is no longer used
- Invalid regular expressions and patterns with invisible control characters could be saved as auto-classification rules. The Import screen now tells you about saved rules that can't be used
- Long counterpart account names were cut off on the Import screen
- After a CSV file failed to load, selecting the same file again did nothing
- In the message for files that are too large, the file size and the limit could appear as the same number
- On the Income & tax deductions screen, a spouse, dependents and family employees with an invalid age or number of months worked were still included in the estimate
- Warning, error and success text and red buttons were hard to read in the light or dark theme
- Reports printed from the dark theme kept their dark background
- The Settings screen scrolled sideways in older versions of some browsers
- When aoiko couldn't start because part of the app failed to load, the message didn't match the cause. It now asks you to reload and check your connection
- In the English version, sentences with a count of 1 read unnaturally, and the delete button for dependents ran past the right edge of the card
- Japanese terms were left in the Traditional Chinese screens, manual and documents

## [2.0.0] - 2026-12-01

Support for the e-Tax specifications accepted from January 2027, new inputs for filing notices, the place for tax payment and comprehensive-taxation income, and AI analysis that keeps running in the background. Because the consent documents changed, you'll be asked to agree again on the next launch.

### Changed

- Income tax .xtx files now follow the e-Tax specifications accepted from January 2027 (Reiwa 9). The form XSDs were replaced with the versions the National Tax Agency published on 2026-11-25, the procedure version is now 26.0.0, and the limits on detail rows follow the new forms
- The Income & tax deductions screen has a new "Filing notices" section. For 2026 (Reiwa 8) and later, you can enter withdrawal from blue-return filing, business closure, and valuation and depreciation method notices and change applications, and they are written into the "newly notified items" section of the financial statements and income/expense statements in .xtx files. Notices that don't fit are shown on the Reports screen so you can submit the notice form separately
- "Address" in the filer info is now the place for tax payment, and its type, your address and your business address were added. They are written into the tax return and the financial statements or income/expense statements
- The Income & tax deductions screen now accepts interest, dividends, comprehensive-taxation capital gains other than fixed assets, and occasional income, and offsets profits and losses in the order set by Article 69 of the Income Tax Act. Occasional income moved from Settings to the Income & tax deductions screen. No .xtx file is written when there are comprehensive-taxation capital gains, when the statement for offsetting profits and losses is needed, or when the law doesn't decide how a loss is allocated
- During AI analysis on Receipts, Orders and CSV AI classification, you can now move to other screens. Inputs and results stay until you confirm or discard them. Only one analysis runs at a time, it can be cancelled, and the navigation shows its state with a colored dot
- Added the "Notify me when an analysis finishes" setting. If an analysis finishes while you're away from the screen or tab, a notification tells you. It shows only the screen name and the result, never amounts or counterparties
- Opening aoiko at the old URL (aoiko.pages.dev) now shows a notice at the top of Home about moving to the new URL. The URLs in the README, privacy policy and security policy now point to the new URL
- The widow and single-parent deductions and the working student deduction now check the total income condition automatically, become ¥0 when it is over the limit, and show the conditions on screen
- The guidance on the notice forms for the ¥750,000 blue-return special deduction now matches the National Tax Agency's guidance
- Restoring a backup no longer changes settings that belong to this device only (backup location and history, how many backups and days to keep, the notification setting, and so on)
- The disclaimer and privacy policy were updated to match how the app actually works

### Fixed

- Valuation and depreciation method rows in filing notices could be saved with required fields empty and were written into .xtx files
- In some browsers, aoiko couldn't start when a database index had no values
- On the confirmation screen before sending to the cloud, the destination name was interpreted as HTML

## [1.2.8] - 2026-11-18

A fix for the reference capital-gain estimate shown when a fixed asset is sold.

### Fixed

- Sales of buildings, building fixtures and structures were estimated as comprehensive taxation. They are now estimated as separate taxation: short- or long-term is judged by the holding period as of January 1 of the year of sale, and neither the ¥500,000 special deduction nor the 1/2 rule applies. Settings now shows a separate yearly total, "Capital gains (separate taxation, land and buildings)"

## [1.2.7] - 2026-11-17

Support for the 2026 (Reiwa 8) and 2027 (Reiwa 9) tax rules, plus fixes for input checks, .xtx files and backups. Because the consent documents changed, you'll be asked to agree again on the next launch.

### Changed

- Added support for the 2026 (Reiwa 8) and 2027 (Reiwa 9) tax rules. The tax due is rounded down to the nearest 100 yen, and the income amount adjustment deduction and the disability deduction for a spouse or dependents are now included. From 2027, the special defense income tax is calculated, and the special reconstruction income tax uses a 1.1% rate
- The procedure version written into income tax .xtx files is now 25.0.1
- Rows that don't fit in an .xtx detail section are now shown on screen
- You can now choose which items to include in backup exports and automatic backups. Restoring replaces only the items you choose
- Backup data is now checked before restoring, and a "Check saved data" tool was added
- If the working year can't be read, it is reset on startup and a notice is shown
- Settings now has "Business start and end dates", and these dates are decided per year
- Opening setup can now undo a year that stopped partway, and re-register converted assets
- Registering a fixed asset now checks that the useful life and depreciation method fit together. Assets that can't be calculated can be fixed from "Fix" in the list
- Confirmed journal entries whose date can't be read can now be re-registered with the correct date from the list
- Yayoi-format CSV now follows Yayoi's import specification (character replacement, tax categories, file splitting, department selection, name length)
- In CSV files for tax accountants, values that would be treated as formulas now start with '
- The correction history CSV now handles corrections that cross years
- Reports load faster and no longer reload everything when you switch the analysis axis
- The Guide, Privacy Policy, Security Policy and Disclaimer now match how the app actually behaves

### Fixed

- The public pension deduction and its 2.8 million yen adjustment were calculated incorrectly
- The estimate on the income deductions screen did not match the .xtx calculation
- Amount fields accepted unreadable values, values of 100 trillion yen or more, and decimals
- Number fields such as year, forecast period and age accepted out-of-range values
- The number of digits in the user ID and postal code was not checked
- .xtx files could be exported with unreadable amounts, amounts of 16 digits or more, or amounts that are not whole yen
- Exporting an .xtx file failed with an error when unreadable detail rows appeared after Reports was opened
- Debits to cash, deposits and monetary receivables were counted in purchase tax totals. Years marked as filed before this change keep the result from when they were filed
- Protection for filed years did not apply in other tabs
- Registering accounts could fail when several tabs were open
- Switching the automatic inventory valuation setting while Reports was open did not update the closing inventory estimate
- When detail totals failed to load, the whole report showed an error
- The income deductions screen showed an estimate even when saved data could not be loaded
- Errors in the Traditional Chinese translation

## [1.2.6] - 2026-10-27

Fixes for consumption tax .xtx files and for what is shown when aoiko cannot start.

### Fixed

- The procedure version written into consumption tax .xtx files did not match the e-Tax software's consumption tax module used for a sole proprietor's 2026 (Reiwa 8) return
- With site data blocked in the browser, the screen stayed blank on startup. It now says that aoiko could not start and what to try

## [1.2.5] - 2026-10-19

Fixes for input fields, Journal entries and Reports, and display fixes.

### Changed

- Below 1024px wide, the header navigation now opens from the menu button. It no longer wraps onto two lines at 768–1023px
- Input fields now have names and labels. The browser no longer keeps input history for them, and address or name autofill no longer fills bookkeeping fields
- In Settings (consumption tax) and Reports (20%/30% special rule), closing or reloading the page while an edited field still has focus now asks for confirmation
- After you choose a backup file, the page now scrolls to the "Replace all data and restore" button
- When added to the Home Screen, the disclaimer, confirmation dialogs and the update notice no longer overlap the edges of the screen

### Fixed

- Journal entries could stay on "Loading…". When loading fails, it now shows the error and a reload button
- Amounts, numbers and IDs with full-width digits or commas could fail to save, be treated as 0, or crash the screen. Values that can't be read are now flagged under the field
- Reports: rows for transfers of specified small-amount assets were not saved
- The update notice appeared by mistake on the first visit in some browsers. The notice card also covered the last button on the page and appeared in printouts
- In browsers on some devices, date fields overflowed their width

## [1.2.4] - 2026-10-04

Brings the Disclaimer, Privacy Policy, Security Policy, and the wording on screen and in the Guide in line with how the app actually behaves. Because the consent documents changed, you'll be asked to agree again on the next launch.

### Changed

- Corrected the Disclaimer, Privacy Policy and Security Policy to match what is actually sent (order import and CSV), backups, and where files are saved
- The confirmation shown before sending data to an external AI now says exactly what is sent (receipt images, the description and amount of unclassified CSV-import rows, and the full text of a pasted order page)
- In the order-import review table, you can now choose the tax rate (10% or 8%) per item. A discount line takes the tax rate of the item it reduces
- When you mark a year as filed, you can now choose the consumption tax method. The tax payable under that method (national portion) is used as the prior-year amount for next year's interim filing
- Reversing a carryover entry now asks for confirmation, and the button name matches what it does (it cancels with a reversing entry)
- Unified the Japanese and Traditional Chinese terminology. "開業精霊" is now "開業設定" (Opening Setup), and journal entries created by Opening Setup carry that name in their description
- Fixed mistranslations and omissions in the English Guide, and corrected the Traditional Chinese Guide
- Updated the Guide and on-screen descriptions to match the changes above and the actual behavior

### Fixed

- The default counterpart account set on a vendor was not used in CSV import. Rows whose description contains the vendor name and that match no auto-classification rule now get that account (marked "Vendor")
- Order import registered every item at a 10% tax rate
- The receivable entry created when issuing an invoice showed an internal ID instead of the vendor name. Entries created earlier are also shown with the vendor name
- A "Reverse" button was shown on reversing entries themselves

## [1.2.3] - 2026-09-27

Receipt scanning with the built-in rule engine (Tesseract) now works offline.

### Changed

- The Guide now describes how the language data is fetched as it actually works

### Fixed

- The built-in rule engine (Tesseract) fetched its language data again on every scan, so receipts could not be read offline. The language data fetched on your first scan is now kept on your device, and later scans work offline

## [1.2.2] - 2026-09-26

Brings the Disclaimer, Privacy Policy, Security Policy and parts of the calculations in line with the law and how the app actually behaves. Because the consent documents changed, you'll be asked to agree again on the next launch.

### Changed

- Corrected the Disclaimer, Privacy Policy and Security Policy to match the available engines and actual behavior
- Blue-return special deduction: added "Double-entry + e-Tax filing only (¥650,000)", the cash-basis election (Income Tax Act Art. 67(1)), and the check based on total business revenue two years prior
- Deductions: you can now apply the home-worker expense rule (Special Taxation Measures Act Art. 27)
- Fixed assets: added the old straight-line, old declining-balance and lease-period straight-line methods
- Opening Setup: you can now enter a closing date, and amortize pre-opening expenses by any amount
- 20%/30% consumption-tax special provisions: you can now enter tax on sales returns and specified small-asset transfers
- Updated the Guide to match

### Fixed

- Salary income deduction not following Appended Table 5 of the Income Tax Act
- White return family employee deduction not being calculated or written on the return
- Fixed-asset sales missing from taxable sales for consumption tax (4th category under simplified taxation, calculated as two categories when your configured category differs)
- Interim-filing check ignoring the months in the preceding taxable period
- The ¥3,000,000 cap for the small-asset special provision not being prorated correctly in the opening or closing year
- Wrong cost and undepreciated balance for assets converted from personal use
- Wrong tax categories in the Yayoi-format CSV

## [1.2.1] - 2026-09-14

Fixes for narrow screens and for canceling a change in Settings.

### Changed

- You can now see at a glance whether a table continues to the right
- In the vendor list, Delete now always sits in the same place at the right-hand end

### Fixed

- Canceling the confirmation for switching the filing type did not put the selection back

## [1.2.0] - 2026-09-13

OCR reading returns, and the browser's built-in AI can now read too.

### Added

- Receipts, CSV classification and order import can now run on the browser's built-in AI. aoiko itself sends nothing, but whether inference runs on your device or an external service is up to the browser's implementation. The option appears only when your browser already holds the AI model

### Changed

- Reading with OCR, taken off the list in 1.1.2, is available again. When reading a receipt, you can choose whether to use the AI engine or the built-in rule engine
- Wording that said "LLM" on screen and in the Guide now says "AI"
- The Gemini settings appear only when Gemini is selected, and the description of the AI features now matches the engine you have chosen
- Receipts, CSV import and order import now confirm before you cancel, so what has been read is not discarded without asking. Choosing another file or source asks in the same way

### Fixed

- The API key field being too narrow to type into on a phone
- The counterpart account list in CSV import showing accounts you cannot actually pick
- The account select in the classification table changing width depending on whether a badge is shown
- The tax-category select truncating the option it was displaying
- A wrong account name

## [1.1.2] - 2026-09-06

This release lets you pick the AI model used for reading receipts.

### Changed

- The Gemini part of the AI integration now lets you choose a model. After choosing one, press "Test connection" — only a model that passes is confirmed to work
- The OCR engines still need tuning, so they have been taken off the list for now. If you had one selected, you are returned to the default, Gemini

### Fixed

- The model ID could not be changed from the screen, leaving you stuck once that model was retired
- The save result and the error message sat side by side and squeezed each other when the text was long
- The warning symbol on errors had no color, making it hard to tell apart from a success
- In the browsers on some devices, the menu could not be closed by tapping outside it or pressing Escape

## [1.1.1] - 2026-08-30

A round-up of places the display language did not reach. No new features.

### Changed

- Going to Settings from the notice on the home screen now lands on the backup section

### Fixed

- Error messages still appearing in Japanese on the English and Traditional Chinese screens
- Some input hints in Settings not matching the display language
- A confirmation prompt not matching the display language
- The full-text link in the disclaimer being split mid-sentence
- The order-import instructions not matching the actual modifier keys
- Numbers that are not 13 digits being accepted as a registration number
- On some mobile browsers, the header being hidden behind the top of the screen after scrolling

## [1.1.0] - 2026-08-22

Backups are now written as loose files inside a folder instead of one archive, and a year you have already filed can no longer be rewritten by accident. Ledger speed has also been improved across the board.

### Added

- **Folder backups**. Backups are now written as loose files inside a folder. Receipt photos are deduplicated by SHA-256, so a ledger with many photos writes out quickly and only the differences grow from one backup to the next. Receipt photos no longer referenced can be deleted automatically after a number of days you set (off by default)
- **Protection for filed years**. Any operation that would change a year already marked as filed is detected and warned about before it is written. The same safeguard now also covers paths that bypass the screen, so import and year-end processing can no longer rewrite a filed year silently
- **Allowance for doubtful accounts**. Individual and lump-sum valuations are now handled separately, and the individually valued portion can be deducted as a necessary expense on white returns too. The reversal entry at the start of the following period (the write-back method) is now generated as well
- **Redo for Opening Setup**. Opening Setup can now be run again from the start even after it has already been run once. A second run no longer double-books pre-opening expenses or converted assets
- **Editing invoice and quote drafts**. Drafts can now be edited after being created. Printouts now show the reduced-rate notice and the payment due date
- The copyright notices of the third-party software we bundle can now be opened from within aoiko. Dependencies distributed only through CSS are now included as well

### Changed

- Backup export and restore switched from a single zip to loose files inside a folder. The "backup interval" setting has been removed as a result
- Links to the full text of the disclaimer and the third-party licenses now open within aoiko instead of leaving it
- Sending to a `.local` address now also counts as sending outside the device, and shows the send confirmation
- Improved ledger speed for large books. Rendering the confirmation table for 2,000 rows now takes 0.33 seconds (0.74 seconds even at 5,000 rows); backup export and restore are now streamed, alongside image processing, so the screen no longer freezes. Also fixed CSV import memory usage growing without bound as row count increased

### Fixed (ledger and backups)

- A failed restore could leave the ledger fully erased with no way back. Erasing and writing now happen as a single unit
- A backup that had exported successfully could fail to restore. Restore now also verifies the backup's CRC32
- Backup zips over 4 GiB were corrupted (zip64 support added)
- Ledgers with many receipt photos could fail to save, so export was not possible
- The ledger itself is now restored even when an attachment is corrupted. Orphaned line items are no longer imported, and a failed save of income deductions is no longer silently swallowed
- On browsers that cannot observe when a save has completed, a canceled backup was treated as saved
- The screen now reloads automatically after a backup is restored
- Reading a receipt photo that had been evicted from the device and remained only in cloud storage could hang indefinitely

### Fixed (tax filings and forms)

- On the blue-return statement (real estate), the allowance for doubtful accounts and expenses with no matching field were dropped (KOA220)
- On the income/expense breakdown statement, expenses entered in the additional-item field with no matching field were dropped (KOA110, KOA130)
- The single-parent deduction is now year-specific, supporting the ¥380,000 amount for tax year 2027 (Reiwa 9) onward
- Redoing the carryover entry now uses reversing entries, so the history is preserved
- Fixed the displayed year not updating after a restore, year-end depreciation not being checked against a filed year, and negative amounts on line items not being handled the same way everywhere

### Fixed (import)

- Order import now stops and shows a reason when the line-item total does not match the grand total
- Switching the import source left the already-loaded table in place

### Fixed (printing)

- Print settings had no effect, the screen froze after printing, and some reports could not be printed at all
- Tables did not fit on A4, and borders disappeared in dark mode

### Fixed (screen)

- The receipt image picker opened the camera directly, leaving no way to choose from the photo library or files
- On mobile browsers, the disclaimer dialog was hidden behind the status bar on some devices
- Just opening the share sheet showed an error
- `<html lang>` stayed Japanese even after switching the UI language
- Layout issues on narrow screens: overflowing button labels, text links too small to tap, cramped account columns, and mismatched form control heights
- Japanese shinjitai (simplified) kanji forms used in Japan had leaked into the Traditional Chinese translation
- Misleading states after a failed load: the heading updating to the new year while old figures remained, and lists staying stuck on "loading"
- Connection failures now also show the actual reason

## [1.0.4] - 2026-08-13

### Added

- The copyright notices of the third-party software we bundle are now included in what we distribute, as `THIRD_PARTY_LICENSES.txt`, reachable from the disclaimer screen and from Settings. This is what MIT, BSD-2-Clause, Apache-2.0 and OFL-1.1 each require

### Changed

- The purely local OCR engine switched from tesseract.js to tesseract-wasm. The engine, the WASM core and the Japanese model are now all served by aoiko itself, so the local OCR engine makes no external request at all (previously the trained data was fetched from a CDN on first use). The download also shrank from over 12 MB to about 5 MB
- The "trained data source" setting was removed, since the model is now bundled

### Fixed

- The purely local OCR could pick up the wrong total when it misread the thousands separator on a receipt. Reading `合計 2,200円` as `2.200` or `2.,200` caused the total to be imported as ¥200

## [1.0.3] - 2026-07-31

Fixes wrong figures on tax filings, plus a set of defects that lost ledger data or corrupted backups in ways a later update cannot undo. **If any of these apply to you, see "What to check" below.**

### Fixed (figures on tax filings)

- Real-estate income was treated in full as the blue-return special deduction, and disappeared from the main form. Exporting `.xtx` now stops and prompts you when the real-estate section of the Deductions screen has not been filled in
- The balance sheet on the financial statement did not balance: accumulated depreciation was dropped (so fixed assets were reported at acquisition cost) and "income before the blue-return special deduction" was never written. A balance sheet is required for the ¥650,000 / ¥750,000 deduction
- The basic deduction for tax year 2026 (Reiwa 8) is now the post-reform amount (¥620,000 plus the income-based addition). The dependent income threshold is updated from ¥580,000 to ¥620,000
- The white-return family employee deduction was never subtracted anywhere. Family employee entry (name, relationship, age, months worked) has been added and now flows into both the income/expense breakdown statement and the main form. A spouse or relative registered as a family employee is automatically excluded from the spouse and dependent deductions
- The declining-balance method wrote acquisition cost into the "base amount for depreciation" column (from the second year on it should be the prior year-end book value, or the revised acquisition cost after the switch to the revised rate). On the general blue-return statement the column was left blank entirely
- Ending inventory was written as a negative number, overstating cost of sales by twice the ending inventory
- Deductible consumption-tax input was computed separately on screen and in the `.xtx`, differing by up to ¥100. The per-rate breakdowns on Attachments 1-3 and 2-3 are also fixed
- Rental properties appeared in the depreciation schedule of the general income/expense breakdown statement
- On the real-estate blue-return statement, family employee salary went into the "additional item" expense rows instead of its own field
- The provision to the allowance for doubtful accounts (real estate) was not added back to income on white returns
- The due dates for the first three monthly installments of consumption-tax interim filing (11-installment case) were wrong

### Fixed (ledger and backups)

- **Fixed-asset disposal/sale and rental property details could not be saved.** Saving failed as soon as an amount was entered, with no error shown, so the input was lost on leaving the screen
- **Backup snapshots were not atomic.** A backup taken while you were entering data could contain journal lines whose parent entry was missing, and restore accepted them
- **A backup requested while another was being written was discarded and never retried.** Entries made while a backup was compressing could end up in no backup at all
- Invoices dated December 31 received duplicate numbers (duplicate qualified-invoice numbers), and double-clicking Issue created duplicate journal entries and receivables
- A CSV decoded with the wrong character encoding did not raise an error; every description was imported as mojibake. The app now tells you the selected source is wrong
- Cancellation and refund rows on SMBC card statements (`-1,110`, `▲732`) made the whole import fail
- Receipt OCR could create a journal entry that appeared on no screen at all when the date could not be read
- Inventory valuation counted returns in the wrong direction, shifting ending inventory and cost of sales
- Opening Setup always failed for converted assets with a useful life of 21 years or more (such as a 22-year wooden or 47-year reinforced-concrete building), and long-held assets produced a negative book value that aborted the whole operation
- The tax office setting could be silently overwritten with an empty value on save after editing the field
- The submit buttons on receipt OCR and order import stayed active during processing, creating duplicate entries

### Changed

- Leaving a screen with unsaved input now asks for confirmation (journal entry, deductions, invoices, receipt OCR, order import, CSV import, Opening Setup), covering in-app navigation, the browser back button and closing the tab

### What to check

- **If you registered a fixed-asset disposal or rental property details**: it may not have been saved. Check the Settings screen
- **If you use automatic backup**: take a fresh manual backup on this version
- **If you issued invoices dated December 31**: two or more on the same day share a number
- **If you have already exported `.xtx`**: regenerating on this version may change the figures

## [1.0.2] - 2026-07-27

### Fixed

- Receipt OCR always failed when Tesseract was selected as the OCR engine. The worker and WASM core are now served from the same origin instead of an external CDN (first use still needs a connection to fetch the language data)
- Automatic backup reported "OK" while never actually saving on some environments. The capability check now covers the API used for writing; where it is unavailable the status says so and points to manual download (Safari below 26 and iOS are affected). **If you used v1.0.1 or earlier on such an environment, not a single automatic backup was saved — please download one manually from the Settings screen**

## [1.0.1] - 2026-07-16

### Added

- Added a revision history section to the disclaimer (mapping the version number shown in the consent status to its changes)

### Changed

- Refreshed README screenshots; each language's README now shows the UI in that language

### Fixed

- Mobile width (~400px) support: the header collapses into a hamburger menu on narrow screens, and the journal list, recent entries on Home, and import history tables scroll horizontally (the amount column used to be cut off). Also fixed the fixed-asset form select overflowing the screen and the monthly summary numbers being clipped on narrow widths
- Updated Guide pages, UI strings, and disclaimer statements that were left stale after the income-deduction and consumption-tax `.xtx` features landed (triggers a one-time disclaimer re-consent)

## [1.0.0] - 2026-07-13

Initial release.

### Added

- Double-entry bookkeeping: journal entries, reversing entries, audit history that preserves the original entry, composite search by year / month / description / amount range / vendor
- Both blue and white return support: blue-return financial statements (general / real estate) and income/expense breakdown statements (general / real estate)
- e-Tax `.xtx` export: tax return bundled with the financial statement, plus consumption tax returns (general taxation / simplified taxation / 20% special provision)
- Bank and credit-card CSV import, import history, duplicate detection, batch-level reversal
- Receipt OCR, order-page paste import, and AI account classification (Gemini / OpenAI-compatible incl. Ollama / Tesseract; the pre-send confirmation dialog is skippable via a setting)
- Depreciation (straight-line, 200% declining-balance, small-asset special provision, lump-sum), home-office allocation, prior-period carryover, Opening Setup
- Consumption tax estimation with method comparison (general / simplified taxation, plus whichever special provision applies to that year — the 20% special provision through 2026, the 30% special provision for 2027–2028), transitional 80/70/50/30% input-tax credit applied automatically
- Reports: monthly sales, P/L, balance sheet, monthly P/L, vendor / subaccount breakdowns
- Invoice and quote creation (auto-generates the receivable journal entry on issue, corrections via reversing entries, quote-to-invoice conversion)
- Amended filing guide (diff between filed snapshot and current values)
- JSON backup and restore (File System Access API with OPFS automatic fallback)
- PWA: bookkeeping, reports, depreciation, consumption-tax calculation, `.xtx`, invoices/quotes, and backup restore work offline (Tesseract's first-time language data fetch, cloud engines, and the third-party license list require a connection); trilingual UI (Japanese / English / Traditional Chinese)

[2.1.0]: https://github.com/Lonshaus/aoiko/releases/tag/v2.1.0
[2.0.0]: https://github.com/Lonshaus/aoiko/releases/tag/v2.0.0
[1.2.8]: https://github.com/Lonshaus/aoiko/releases/tag/v1.2.8
[1.2.7]: https://github.com/Lonshaus/aoiko/releases/tag/v1.2.7
[1.2.6]: https://github.com/Lonshaus/aoiko/releases/tag/v1.2.6
[1.2.5]: https://github.com/Lonshaus/aoiko/releases/tag/v1.2.5
[1.2.4]: https://github.com/Lonshaus/aoiko/releases/tag/v1.2.4
[1.2.3]: https://github.com/Lonshaus/aoiko/releases/tag/v1.2.3
[1.2.2]: https://github.com/Lonshaus/aoiko/releases/tag/v1.2.2
[1.2.1]: https://github.com/Lonshaus/aoiko/releases/tag/v1.2.1
[1.2.0]: https://github.com/Lonshaus/aoiko/releases/tag/v1.2.0
[1.1.2]: https://github.com/Lonshaus/aoiko/releases/tag/v1.1.2
[1.1.1]: https://github.com/Lonshaus/aoiko/releases/tag/v1.1.1
[1.1.0]: https://github.com/Lonshaus/aoiko/releases/tag/v1.1.0
[1.0.4]: https://github.com/Lonshaus/aoiko/releases/tag/v1.0.4
[1.0.3]: https://github.com/Lonshaus/aoiko/releases/tag/v1.0.3
[1.0.2]: https://github.com/Lonshaus/aoiko/releases/tag/v1.0.2
[1.0.1]: https://github.com/Lonshaus/aoiko/releases/tag/v1.0.1
[1.0.0]: https://github.com/Lonshaus/aoiko/releases/tag/v1.0.0