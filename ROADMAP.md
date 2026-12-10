# Roadmap / 進捗

Updated: 2026-12-10. Public edition, MIT licensed. Scope: attendance, movement and checkpoint confirmation. English and Japanese documentation are available; further localization is welcome.

## Implemented

- Name-free QR issuance, optional roster, checkpoint-based attendance and roster corrections.
- Participant QR display and A4 single / six-person / 27 mm wristband print layouts.
- Checkpoint and named-device recording; shuttle boarding / arrival, per-person trip change and confirmation history.
- Offline queues, acknowledged deletion, idempotent retry, out-of-order delivery, event separation, closed-event holds.
- Tag replacement, duplicate-ID merge and undo, cancellations and CSV export.
- Two roles (operator / administrator), event grants, staff management, transactional credential/audit updates, backups and deletion receipts.
- Japanese / English UI, isolated fictional demo with six participants and two roles.
- Japanese / English CSV headers and system labels follow the UI language; API defaults to Japanese and accepts `lang=ja|en`. User data, IDs, JST timestamps, UTF-8 BOM, CRLF and formula protection are preserved. Unsupported languages return HTTP 400. Offline asset cache updated to deliver the new export links.
- Configurable CSV timezone per page/export: defaults to `Asia/Tokyo` with unchanged JST output; API accepts a named `timezone`. Other zones use zone-labelled headers and per-timestamp UTC offsets, including DST changes. No stored timestamps are modified. The selector resets to JST on reload, retains its value across Jp/En changes, and is not persisted as an event/server setting. Invalid/empty/numeric-offset zones return HTTP 400.
- Independent browser storage namespace and rejection of unsupported database tables.

## Verification

- Automated temporary-DB tests cover concentrated concurrent recovery (24 clients, 288 participants), late/repeated uploads, trip changes, cancellations, CSV, roster changes, staff update crashes/races, backup/restore and event deletion.
- Chrome regression uses an isolated profile and temporary DB: process restart, simulated 24h/73h, checkpoint/device/operator/time retention, A→B→A handoff, lost acknowledgements and duplicate-free recovery.
- Browser acceptance covers demo launch, two-role login, roster, attendance, movement counts, QR and three print layouts, tag history, Japanese/English and a narrow viewport.
- 2026-12-10: all 20 Node tests passed on Node 22.22.3 and Node 26.0.0 on Mac. Both Chrome offline recovery and browser acceptance passed, with no page errors. The Node 22/24 GitHub Actions matrix also passed: https://github.com/milknuts524/TransChecker-OSS/actions/runs/48486032874 .

- 2026-12-10 CSV localization: `npm test` passed all 21 tests on Node 22.22.3 and Node 26.0.0, including unchanged Japanese defaults, English headers/status/stages, preserved Japanese user data and JST timestamps, and unsupported-language rejection. `npm run test:browser` passed actual Japanese/English CSV downloads after UI switching with no page errors. `npm run test:offline` passed restart, simulated 24h/73h, handoff and lost-acknowledgement recovery. Browser acceptance and offline recovery also passed on Node 22.22.3. Published CSV implementation: `311ad50`. GitHub Actions Node 22/24 both passed: https://github.com/milknuts524/TransChecker-OSS/actions/runs/48494917571 .

- 2026-12-10 CSV timezone: all 25 tests passed on Node 22.22.3 and Node 26.0.0. Coverage includes unchanged default/explicit JST output, UTC date rollover, half-hour offsets, DST overlap/summer time, both CSV timestamp columns and languages, unchanged non-time data, invalid values and re-export after a timezone change. Chrome browser acceptance passed actual UTC, America/New_York and JST downloads, UI-language switching, initial JST selection and the 430px viewport with no page errors. `npm run test:offline` also passed restart, simulated 24h/73h, operator handoff and lost-acknowledgement recovery on Node 26.0.0. Published timezone implementation: `555b06c`. GitHub Actions Node 22/24 both passed: https://github.com/milknuts524/TransChecker-OSS/actions/runs/48495793818 . Browser/server zone lists and rules depend on their Intl/ICU versions; real device coverage remains pending.

These are automated checks and browser emulation, not real iPhone/iPad/Android/Windows fleet validation or a real 72-hour endurance run.

## Publication materials

- 2026-12-10: prepared an English-first note article with a Japanese version covering setup, the fictional demo, main features, offline limits and CSV timezone selection. An English cover was also prepared from the supplied banner. The article has not been posted to note; publication assets remain outside this source repository.

## Next

- [ ] Review translations and localize remaining guides, and add more languages.
- [ ] Validate Windows startup and mixed mobile devices, secure camera access and shared-device handoff.
- [ ] Add browser regressions for event-permission changes and further reconnection races.
- [ ] Verify real 72-hour operation, OS power-saving effects and storage retention.
- [ ] Test actual-size printouts, QR readability and wristband material when devices/paper are available.
- [ ] Actual print / cut / distribution speed is on hold. Software preparation time has not been measured and must not be described as print speed.
- [ ] Expand accessibility and keyboard/screen-reader checks.

No hosted service, public participant data, preconfigured TLS trust, performance guarantee or guaranteed support response is provided.
