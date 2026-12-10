# Contributing

Contributions from any country are welcome. English and Japanese issues and pull requests are both fine. Useful work includes bug reports, accessibility, translations, device testing and clearer documentation.

1. Open an issue for substantial design changes.
2. Use a branch, add tests for meaningful behavior changes, and run `npm test`.
3. For browser/offline changes, also run `npm run test:offline` and `npm run test:browser` with Google Chrome installed.
4. Explain what changed, why, how it was checked, and which devices remain unverified.

Use fictional names and identifiers. Never commit real rosters, SQLite files, credentials, cookies, certificates, private keys or screenshots containing personal information. Browser clock simulation is not proof of real-duration reliability.

Preserve original record IDs and timestamps. Offline records must retain their original event, checkpoint and operator, and leave the queue only after central acknowledgement. Keep server-side role and event-scope checks.

Translate UI strings through `public/i18n-core.js` and `public/locales/en.js`. Do not translate user-entered data or stored wire values. Additional languages and English CSV headings are welcome. Record device results separately from browser emulation in ROADMAP.md.

By submitting a contribution, you agree that your contribution can be distributed under this repository's MIT license. Third-party code must retain its own applicable license and notices.
