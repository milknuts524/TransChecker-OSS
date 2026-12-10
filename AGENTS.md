# TransChecker public edition

Read README.md (or README.ja.md), ROADMAP.md and `git status --short --branch` before changes. Preserve local work.

Scope: attendance, check-in, participant QR display/printing, checkpoints, movement/shuttle confirmations and their shared offline/authentication/audit infrastructure. Keep the public history and sample data independent of any other codebase or data directory.

Priorities:
1. Keep public release tests and demo reproducible; record device results separately from browser simulation.
2. Review English translations and add English CSV headings. Welcome international contributions and additional languages.
3. Extend operator handoff, revoked permissions and long-duration offline checks. Real 72-hour operation and physical printing remain unverified; do not waste paper for simulated throughput tests.

Preserve original record IDs, event/checkpoint/operator identity and recorded timestamps. Clear queued records only after acknowledgement. Validate roles and event grants on the server. Staff settings, revisions, retry receipts and audit updates must commit together. Store credential hashes, not plaintext replay codes. Keep demos isolated with fictional data and clearly public demo-only credentials.

Use the translation helpers for new UI strings; never translate user-entered data or wire values. Tests must use temporary databases and disposable browser profiles. Do not commit real rosters, databases, credentials or TLS material. Update ROADMAP.md after work, including implemented behavior, test results, limitations and next tasks; update README when operation changes.
