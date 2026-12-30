# Security Policy

**Language**: [日本語](SECURITY.md) | **English** | [繁體中文](SECURITY_zh-TW.md)

aoiko is a pure-frontend BYOK (Bring Your Own Key) app. There is no aoiko server, and your bookkeeping data stays on your device. Content and API keys are sent to the engine you selected when you explicitly start generative AI classification, OCR, order import, or "Ask AI for suggestions" in simple input, and also when you press "Fetch model list" (for Gemini this also saves the API key) or "Test connection" in Settings (nothing is sent if you chose an engine that runs entirely on the device). This document outlines known risks, the support stance, and vulnerability reporting.

## Official distribution sources

aoiko is officially distributed only from:

- Online demo: <https://aoiko.lonshaus.net> (the old URL, <https://aoiko.pages.dev>, will stop working in January 2027)
<!-- only:apple -->
- The App Store (macOS and iOS editions)
<!-- /only -->
<!-- only:windows -->
- The Microsoft Store (Windows edition)
<!-- /only -->
<!-- only:browser -->

If you obtained aoiko from anywhere else (an unfamiliar site, a packaged executable, etc.), **verify it against the online demo above before entering an API key or any sensitive information**.
<!-- /only -->
<!-- only:native -->

If you obtained aoiko from outside the store, **verify it against one of the sources above before entering an API key or any sensitive information**.
<!-- /only -->

Beware of phishing or malware distributed under the aoiko name or a confusingly similar name. If in doubt, check authenticity against the official distribution sources listed above.

## Supported versions
<!-- only:browser -->

The version published at <https://aoiko.lonshaus.net> is the supported version.
<!-- /only -->
<!-- only:native -->
The latest release published in the stores is the supported version. For a report filed against an older release, you may be asked to confirm whether it still reproduces on the latest one.
<!-- /only -->

## Reporting a vulnerability

For confidential reports, please use **GitHub Security Advisories**:

1. From the repo's **Security** tab → **Report a vulnerability**
2. Include scope, reproduction steps, and expected impact
3. Do **not** report via a public issue

Issues that are not security-sensitive (e.g. incorrect account codes, UI bugs) can be filed as regular public issues.

A response within 7 days is the goal but cannot be guaranteed (volunteer-based).

## Security design assumptions

### BYOK model
<!-- only:browser -->

- The API keys / endpoint settings of the OCR/AI engine (Google Gemini API / OpenAI-compatible / Tesseract / the browser's built-in AI) chosen by the user are **registered by the user and kept in the user's browser IndexedDB** (Tesseract and the browser's built-in AI need neither an API key nor any setting)
<!-- /only -->
<!-- only:apple -->
- The API keys / endpoint settings of the OCR/AI engine (Google Gemini API / OpenAI-compatible / Tesseract / the OS's built-in text recognition / Apple Intelligence) chosen by the user are **registered by the user and kept in the app's managed storage** (Tesseract, the OS's built-in text recognition and Apple Intelligence need neither an API key nor any setting)
<!-- /only -->
<!-- only:windows -->
- The API keys / endpoint settings of the OCR/AI engine (Google Gemini API / OpenAI-compatible / Tesseract / the OS's built-in text recognition) chosen by the user are **registered by the user and kept in the app's managed storage** (Tesseract and the OS's built-in text recognition need neither an API key nor any setting)
<!-- /only -->
- The developer / distributor **does not obtain, transmit, or retain** the user's API keys or endpoint information
<!-- only:browser -->
- External API requests are sent **directly from the user's browser to the chosen endpoint** (no proxy). Engines that run on the device make no AI API requests
<!-- /only -->
<!-- only:native -->
- External API requests are sent **by the app directly to the chosen endpoint** (there is no aoiko relay server). Engines that run on the device make no AI API requests
<!-- /only -->

### Storage

- Bookkeeping data, API keys, and settings are all stored in **IndexedDB (on-device)**
<!-- only:browser -->
- Backup: a sync folder (File System Access API, on browsers that support it) / OPFS (the fallback on browsers that don't) / manual export
<!-- /only -->
<!-- only:native -->
- Backup: a sync folder (the app remembers one) / manual export
<!-- /only -->
<!-- only:browser -->
- After a Chromium browser has closed the connection to the database, a copy of the ledger (without API keys and the backup folder) is kept temporarily in the same browser's OPFS so that the ledger is not lost, and a marker for it is kept in localStorage
<!-- /only -->
<!-- only:windows -->
- After the browser component the app is built on has closed the connection to the database, a copy of the ledger (without API keys and the backup folder) is kept temporarily in a separate place inside the app's storage so that the ledger is not lost, and a marker for it is kept in localStorage
<!-- /only -->
- **No transmission to any aoiko management server** (aoiko has no such server). When using AI/OCR APIs, requests go only to the external endpoint configured by the user (Gemini, OpenAI-compatible, etc.)

## Known risks

### 1. No server-side audit log

- There are **no detection mechanisms** for unauthorized access or data leaks
- Device compromise = data leak

### 2. On-device storage leakage
<!-- only:browser -->

- IndexedDB and OPFS may be read by other users on the same device, malware, or browser extensions
<!-- /only -->
<!-- only:native -->

- The app's storage may be read by other users on the same device or by malware
<!-- /only -->
- Personal information, transaction history, and API keys can be read directly
- Using a business-only device and enabling full-disk encryption are recommended
- When "API keys" is selected in "Items to include in backups" or "Choose what to export", API keys are written to backup files unencrypted; the same applies when "Filer info (user identification number, name, place for tax payment, address, business office location, tax office)" is selected. Neither is selected by default. If selected in "Items to include in backups", they are written on every automatic backup, and if you deselect them later, they stay in the backups already written until those are removed by "Delete old backups" or you delete them by hand. If the backup destination is inside a synced folder, they reach the sync service as they are, and a sync service that keeps earlier versions of files may hold them even longer. If you cannot confirm that every backup containing API keys is gone, revoke the keys with the issuer as described under "Hardening recommendations" below
<!-- only:browser -->
- Backups saved in OPFS cannot be viewed as files or deleted by hand. They are removed only by the "Delete old backups" and "Delete unused receipt photos" settings, by "Delete all data" in Settings, or by clearing the browser's site data
- The copy of the ledger is stored unencrypted, just like the ledger. It also holds filer info (user identification number, name, address, etc.) that you did not select for backups. It is deleted automatically when it is no longer needed, and by "Delete all data" in Settings
<!-- /only -->
<!-- only:windows -->
- The copy of the ledger is stored unencrypted, just like the ledger. It also holds filer info (user identification number, name, address, etc.) that you did not select for backups. It is deleted automatically when it is no longer needed, and by "Delete all data" in Settings
<!-- /only -->
- Selecting "AI and external sending settings" on restore replaces the AI engine and destination (baseURL) with the backup's. If you do not select "API keys", the keys on this device stay, so when you later send with the OpenAI-compatible engine, this device's OpenAI-compatible API key goes in the `Authorization` header to the restored baseURL. Pressing "Fetch model list" or "Test connection" in Settings sends it without a confirmation dialog, and if this device has the pre-send confirmation turned off, ordinary sends are not confirmed either. Select "AI and external sending settings" only when restoring a backup you made yourself

### 3. AI API transmission content risk

- Unclassified CSV-import rows (description and amount) with the candidate counterpart accounts (code, name, description and examples), what you typed for "Ask AI for suggestions" in simple input with expense or income and the candidate accounts (code, name, description and examples), receipt images, and the full text pasted into order import (which may include delivery names, addresses, and phone numbers) are sent according to the user's selected engine:
  - **Gemini** → `generativelanguage.googleapis.com` (handled per Google's data policy; whether it is used for training depends on your plan)
  - **OpenAI-compatible** (Ollama etc.) → user-specified baseURL. No off-device transmission for localhost
<!-- only:browser -->
  - **Tesseract** → no transmission (processed in WASM on-device; the program and language data are fetched from aoiko's own server on first use and stored, and no other request is made)
<!-- /only -->
<!-- only:native -->
  - **Tesseract** → no transmission (processed in WASM on-device; the language data is built into the app, so no request is made)
<!-- /only -->
<!-- only:browser -->
  - **The browser's built-in AI** → nothing sent by aoiko (where inference runs is decided by the browser's implementation, not necessarily on the device)
<!-- /only -->
<!-- only:native -->
  - **The OS's built-in text recognition** → no transmission (processed entirely on-device)
<!-- /only -->
<!-- only:apple -->
  - **Apple Intelligence** → no transmission (inference runs entirely on-device)
<!-- /only -->
- Receipt images are downscaled and re-encoded as JPEG before sending only when their long edge exceeds 2048px (and only if that makes them smaller); otherwise the original file is sent as is, so any Exif data such as the shooting date and location reaches the destination too
- The Gemini API key is sent as a URL query parameter, which is how Google's API takes it. The connection is encrypted with HTTPS, but if your workplace network or security software inspects HTTPS traffic, the full URL, API key included, may be logged there
- Review highly sensitive data before sending it (a pre-send confirmation dialog is shown for external engines; there are two settings that skip it, one for generative AI classification, OCR, and order import and one for "Ask AI for suggestions", and each also covers any engine or destination you switch to later; they belong to each device, are not included in backups, and restoring does not change their values on this device)
- Generative AI classification, OCR, order import, "Ask AI for suggestions", and the "Fetch model list" (for Gemini, also saves the API key) and "Test connection" buttons in Settings send only as **actions you take** (UI buttons) — no automatic transmission (the OpenAI-compatible "Save" button sends nothing)
<!-- only:browser -->

### 4. PWA cache

- If an old build is still cached by the Service Worker, there can be a delay before a bug-fix version reaches you
<!-- /only -->

## Hardening recommendations

- Enable full-disk encryption on the device
<!-- only:browser -->
- Separate browser profiles for business and personal use
- Don't install untrusted browser extensions
<!-- /only -->
- Run backups regularly
- **Always revoke** unused API keys with the issuer (Google, the OpenAI-compatible service, etc.)

## Dependency vulnerabilities

- High-severity CVEs are addressed promptly when found, but coverage is not guaranteed