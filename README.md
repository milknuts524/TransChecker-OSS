# TransChecker

**Offline-capable QR attendance, movement and checkpoint tracking.**

[日本語](README.ja.md) · [MIT license](LICENSE) · [Roadmap](ROADMAP.md) · [Demo guide](DEMO-GUIDE.md)

TransChecker helps event organizers record check-in, attendance, checkpoint passages, shuttle boarding and arrivals. Operators can record while disconnected after signing in and preparing the browser online, then synchronize as the same operator when connectivity returns.

It is an early-stage, self-hosted web application. Contributions, translations and use in any country are welcome. Commercial use, modification and redistribution are permitted under the MIT license. No subscription or external cloud service is required.

## Features

- Random participant QR codes without requiring a name; optional rosters and checkpoint-based attendance.
- Browser QR display and camera or manual scanning; USB scanners that act as keyboards can use the manual input field.
- A4 print layouts: one participant, six participants, or 27 mm × 190 mm wristbands (ten per sheet).
- Checkpoints, named devices, shuttle trips, boarding and arrival confirmations, and individual trip changes.
- IndexedDB queues, idempotent synchronization, out-of-order delivery handling, separate event sessions, and cancellation history.
- Tag replacement, duplicate-ID merging and undo, preserving original record IDs.
- Operator and administrator accounts, event-scoped access, audit trails, CSV export, SQLite backup and restore, and closed-event deletion tools.
- Japanese / English UI switch. CSV headings and system labels follow the selected UI language; Japanese output remains available via Jp. CSV timestamps default to Japan Standard Time (JST); the CSV timezone selector supports other named timezones. Translation review and further languages remain on the roadmap. User-entered names and identifiers are not translated.

## Quick start

Requirements: Node.js **22.13 or later** (Node 22 is the baseline), npm, and a modern browser.

```sh
git clone https://github.com/milknuts524/TransChecker-OSS.git
cd TransChecker-OSS
npm ci
npm run setup:staff
npm start
```

Keep the initial login codes printed by `setup:staff`. Open **http://127.0.0.1:3000**. `field-01` is an operator; `hq-01` is an administrator. The first server start imports the initial `data/staff.json` into SQLite; subsequent account changes must use administrator account management. Editing the initial JSON after import does not update active accounts.

On Mac, `Start-TransChecker.command` starts the server. On Windows, use `Start-TransChecker.cmd`. These launchers require Node.js; they can install missing dependencies on first run. Keep the launch window open while using the server; stop with Ctrl+C. These are scripts, not signed application installers.

Use **a new empty data directory**. This public edition refuses databases with unsupported tables. Do not copy an unrelated database or existing browser queues into it.

## Try fictional demo data

```sh
npm run demo
```

Open the printed demo URL (normally **http://127.0.0.1:3300/demo**). The dedicated `demo-data` directory contains six fictional participants, two attendance confirmations and one shuttle arrival. The page explains the two roles and the shared demo-only code. These credentials have no special access in a normal installation.

Restarting preserves demo changes. Use a fresh folder for a new demo rather than deleting records while a server is running. Never enter real participant details in a shared demo. See [DEMO-GUIDE.md](DEMO-GUIDE.md).

## Smartphones, camera access and HTTPS

The default HTTP server accepts only local connections. To use smartphones, put the server and devices on the same trusted LAN and provide HTTPS with a certificate trusted by each device:

```sh
TRANS_HOST=192.168.1.10 TRANS_TLS_CERT=/path/to/cert.pem TRANS_TLS_KEY=/path/to/key.pem npm start
```

Or copy `server.config.example.json` to `data/server.json` and set your address and certificate paths for the double-click launcher. The demo uses its separate `demo.config.json` file. Certificates and private keys are not provided or committed. A localhost URL created on a PC will not point to that PC when opened on a smartphone; create participant links from the same reachable HTTPS origin used by devices.

Camera access and offline caching require a secure browser context. Ignoring a certificate warning alone is not a reliable setup. Do not expose a demonstration or an unreviewed deployment directly to the public internet.

## Offline workflow and limits

1. Sign in online, select the event and checkpoint, and wait for the offline-ready message.
2. Record while disconnected. Keep the browser's site data intact.
3. Reconnect and synchronize as the **same operator**. Local records are removed only after the server acknowledges their IDs.

Central login lasts 12 hours; a previously authenticated operator may record offline for up to 72 hours from login. Re-authentication is required for synchronization after central session expiry. Changes to permissions cannot reach an offline device immediately. Another operator cannot submit the first operator's records. Queued records for a closed or unauthorized event remain on the device. The server rechecks the original session, credentials and event access after receiving each protected request body and before writing, so a slow upload cannot retain authorization that was revoked while it arrived. Rejected event batches do not partially commit.

Anonymous QR issuance does not make all resulting data anonymous: rosters, locations and timestamps may identify people. Define retention and access rules for your deployment. The code license does not publish or grant rights to participant data. See [SECURITY.md](SECURITY.md).

CSV API: `/api/summary.csv?training=<event-id>&lang=en` exports English; `lang=ja` or an omitted `lang` exports Japanese. Other language values return HTTP 400. Event, checkpoint, trip and device names and tag IDs are preserved. CSV retains UTF-8 BOM, CRLF line endings and spreadsheet formula protection.

Choose **CSV timezone** beside the export button before downloading. The initial value is `Asia/Tokyo` (JST), independent of the device timezone and UI language. The selection applies to exports from this page and resets to JST on reload; it is not an event or server setting. Changing Jp/En keeps the selected timezone. Available choices come from the browser's timezone list, plus JST and UTC.

For API exports, add `&timezone=UTC` or `&timezone=America%2FNew_York` (URL-encode named IANA timezones). Omitting `timezone` or using `Asia/Tokyo` preserves the existing JST headers and timestamp text. Other zones appear in both time-column headers (aliases may be normalized); each timestamp includes its UTC offset, for example `2026-11-01 01:30:00 UTC-04:00`, so repeated local hours during daylight-saving changes remain distinguishable. Invalid, empty or numeric-offset timezone values return HTTP 400. Supported zones and timezone rules depend on the server's Node.js/ICU data. Only exported text changes; stored timestamps and the rest of the UI remain unchanged.

All tabs in one browser profile share the server login and local queue. Switching operators in one tab updates the other tabs when connected. A pending record remains owned by its original operator; use that operator to recover it. A valid acknowledgement for an already committed A record can remove that record after switching to B, but must not remove B’s new records. Use separate browser profiles to keep different operator sessions open independently.

## Tests and maintenance

```sh
npm test
npm run test:offline  # installed Google Chrome required; no browser download is performed
npm run test:a11y     # keyboard workflows + axe checks; development dependencies required
```

Set `TRANS_CHROME_PATH` to an absolute Chrome executable path if detection fails. Tests use fictional data, temporary SQLite databases and disposable browser profiles. Browser restart, simulated 24h/73h expiry, operator handoff, lost responses and duplicate-free resending are covered. The same browser check changes permissions through the administrator API: event access removal/re-grant with mixed-event queues, login-code rotation, and account disable. It checks rejected uploads, retained record identity, recovery after reauthorization, and disabled-account records surviving restart. Controlled network gates also check grant removal before upload authorization and after commit/before acknowledgement, plus two tabs submitting the same queued record while one reply is lost. `npm test` additionally splits an HTTP request body across a real socket to test permission removal, credential rotation, logout, expiry and disable during reception. Browser checks cover cross-tab A→B→A handoff during uploads and delayed acknowledgements, including retention of B’s new records when A’s acknowledgement arrives. Simulated time is **not** a real 72-hour endurance test.

Back up with `npm run backup -- <new-folder>` and restore with `npm run restore -- <backup-folder> <new-folder>`. Backups include credentials as hashes and access settings; restrict access to them. Restore into a new directory, verify it, and stop all servers before replacing a live database. Use `TRANS_DB` and `TRANS_STAFF_FILE` to point a verification instance at the restored files. Existing sessions are excluded from backups.

`npm run retention:preview -- <event-id>` shows record counts. After closing an event and backing up as required by your policy, `npm run retention:purge -- <event-id> --confirm <event-id>` deletes it. Preserve exported deletion receipts separately; old backups must not reintroduce previously deleted event data.

## Keyboard and accessibility checks

Use Tab / Shift+Tab to move between controls and Enter / Space to activate buttons and disclosure headings. A **Skip to main content** link appears on focus. Successful login moves focus to the active screen heading; logout returns it to the operator ID. After recording a manual scan, focus returns to the tag input; **Next check-in** returns to the issuance button. The native history dialog closes with Escape or its close button and returns focus to its opener. CSV timezone and print-layout selects support keyboard text search.

`npm run test:a11y` uses a fresh fictional demo, a temporary database and disposable Chrome contexts. It checks keyboard login/required fields, issuance, manual passage, operator creation, CSV download, print-layout changes, modal/background focus and focus return. It also runs axe-core checks for selected WCAG A/AA (2.0/2.1/2.2) and best-practice rules across 43 Japanese/English screen states, including a 430px viewport, plus a forced-colors focus-outline check. Correction/error cases cover invalid credentials and tag input, blank/duplicate roster names, abandoning an edit, roster removal confirmation/cancel/restore, missing cancellation reasons, a simulated cancellation HTTP 500 with retry, invalid/unissued merge tags, merge undo and tag reissue. The checks also verify original event IDs and unchanged server data when an action fails or is abandoned. Results include unresolved manual-review items and their affected elements when reported. The axe packages are pinned development dependencies and are not served by the application.

Roster name correction now opens an inline form with **Save correction** and **Cancel**; Escape abandons its draft. Removal asks for confirmation in the same row, preserving history, and removed participants can be shown and restored. Error messages are linked to the relevant correction/tag/reason input. Rebuilt history dialogs focus **Close** and closing returns to the opener, or tag search if the opener was replaced. Named table regions accept keyboard focus so horizontal overflow can be scrolled with arrow keys. QR links in history have a minimum 44px target height.

Some narrow-screen table text is clipped by horizontal scrolling, so axe cannot determine its contrast automatically; these `incomplete` results are retained for manual review, not counted as passes. The test checks keyboard access to overflowing tables, but does not complete that visual contrast review.

These checks do not establish WCAG conformance or verify screen-reader announcements. VoiceOver/NVDA/TalkBack, real browser zoom, remaining trip-change/permission-error paths, Windows/mobile keyboards, and physical devices still need separate assessment. Device validation remains on hold.

## Status

The core is tested with temporary databases and Chrome on Mac. Windows double-click startup, mixed iPhone/iPad/Android fleets, real QR cameras, physical printing and real 72-hour operation still require device validation. No capacity or reliability guarantee is implied. See [ROADMAP.md](ROADMAP.md) for the distinction between implemented, automatically tested and unverified work.

## License and contributions

[MIT](LICENSE). Third-party packages retain their licenses; see [THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md). Please keep copyright and license notices when redistributing.

International deployments, bug reports, translations and pull requests are welcome. Please use fictional data in issues and examples. See [CONTRIBUTING.md](CONTRIBUTING.md).
