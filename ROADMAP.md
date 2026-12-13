# Roadmap / 進捗

Updated: 2026-12-13. Public edition, MIT licensed. Scope: attendance, movement and checkpoint confirmation. English and Japanese documentation are available; further localization is welcome.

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

- 2026-12-13 permission-change browser regression: `npm run test:offline` now changes staff permissions through the real administrator API with a temporary DB and disposable Chrome profile. It verifies HTTP 403 for a stale revoked-event submission, holds that record across browser restart, uploads the permitted event from a mixed-event queue, and recovers the held record after re-grant. Code rotation invalidates the old session (HTTP 401); the same operator can recover using the new code with original record identity and timestamps. Disabled accounts cannot sign in or upload, and their unsent record survives restart. The final record counts including the added race cases are recorded below. `npm run test:offline` passed on Node 22.22.3 and Node 26.0.0 with no page errors; `npm test` passed all 25 tests on Node 26.0.0. The additional in-flight and two-tab cases are recorded below.

- 2026-12-13 reconnection races: extended the same browser regression with controlled network gates. A dispatched browser upload is held before forwarding to the server; removing its event grant yields HTTP 403, retains the original queue entry, and re-grant recovers it. Separately, the server commits before its acknowledgement is held; revoking the grant then delivering the valid acknowledgement clears the already-stored entry without duplication. Two tabs submit the same IndexedDB record before either acknowledgement arrives; both server requests succeed, one reply is lost, and the other clears the queue with exactly one central record. Original IDs, event/operator/device identity and timestamps are checked. Final expected state is ten acknowledged records and one disabled-account record retained across restart. `npm run test:offline` passed on Node 22.22.3 and Node 26.0.0 with no page errors; `npm test` passed all 25 tests on Node 26.0.0. Published permission/race regression: `54f017b`. GitHub Actions Node 22/24 both passed: https://github.com/milknuts524/TransChecker-OSS/actions/runs/49048061454 . The workflow runs Node unit/integration tests; the Chrome regression results above are local. Network gates simulate these boundaries; the subsequent slow-body and cross-tab handoff checks are recorded below.

- 2026-12-13 slow-body authorization: a new real-HTTP split-body regression reproduced a revoked event upload incorrectly returning HTTP 200. Fixed authenticated body reads to refresh the original server session/account after body reception, then apply event grants before writes. The test now requires HTTP 403 and no partial mixed-event insert after scope removal; HTTP 401 and no event writes after credential rotation, logout, expiry or disable; recovery with restored access/new credentials; and no staff/settings/revision/audit writes when an administrator logs out during a staff-management request body. `npm test` covers this without Chrome.
- 2026-12-13 cross-tab handoff: Chrome now pauses A’s request before forwarding, switches the shared login to B in another tab, and verifies the old A session is rejected while A’s queue entry survives until A returns. It also holds a committed A acknowledgement across a switch to B and B’s new recording, then verifies only the acknowledged A entry is removed and B recovers independently. Original IDs, event/operator/device identity and timestamps are preserved. Final state: thirteen acknowledged records and one disabled-account record retained. `npm test` passed all 26 tests and `npm run test:offline` passed with no page errors on both Node 22.22.3 and Node 26.0.0. Published server and regression changes: `15aeebb`. GitHub Actions Node 22/24 both passed all 26 tests, including split-body authorization: https://github.com/milknuts524/TransChecker-OSS/actions/runs/49058875797 . Chrome checks were run locally, not in this CI workflow. The slow-body server check uses a real split HTTP body; the tab checks use controlled network gates, not actual mobile-network timing. Cross-process DB writers and tab handoff with multiple separate browser profiles remain outside this regression.

These are automated checks and browser emulation, not real iPhone/iPad/Android/Windows fleet validation or a real 72-hour endurance run.

## Publication materials

- 2026-12-10: prepared an English-first note article with a Japanese version covering setup, the fictional demo, main features, offline limits and CSV timezone selection. An English cover was also prepared from the supplied banner. Posted to note, confirmed by the author on 2026-12-13: https://note.com/real_quoll1408/n/ndff48f5b04a6 . Publication assets remain outside this source repository. Suggested follow-up: describe shared tab login/queues and the post-body authorization check when updating the article; this follow-up is not yet posted.

## Next

- [ ] Review translations and localize remaining guides, and add more languages.
- [ ] Validate Windows startup and mixed mobile devices, secure camera access and shared-device handoff.
- [x] Add browser regressions for event access removal/re-grant, login-code rotation and disabled accounts.
- [x] Verify permission removal before upload authorization, after server commit/before acknowledgement, and simultaneous two-tab retries with one lost reply.
- [x] Verify slow request-body permission changes and cross-tab operator switching during uploads; refresh authorization after body reception.
- [ ] Expand device/browser coverage for tab handoff, storage retention and OS power-saving behavior.
- [ ] Verify real 72-hour operation, OS power-saving effects and storage retention.
- [ ] Test actual-size printouts, QR readability and wristband material when devices/paper are available.
- [ ] Actual print / cut / distribution speed is on hold. Software preparation time has not been measured and must not be described as print speed.
- [ ] Expand accessibility and keyboard/screen-reader checks.

No hosted service, public participant data, preconfigured TLS trust, performance guarantee or guaranteed support response is provided.
