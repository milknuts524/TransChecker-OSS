# Security and data handling

This is an early-stage, self-hosted application. Use trusted networks and fictional data until you have assessed your deployment. HTTPS and trusted device certificates are required for smartphone cameras and offline caching. Do not expose a shared demo directly to the internet.

Rosters, location history and timestamps can identify people even when the QR itself contains only a random identifier. Restrict access, define retention periods, secure backups, and verify deletion receipts when restoring. Software licensing does not grant permission to publish participant records.

Initial login codes are generated locally, displayed once and stored as hashes. Account changes and their audit records are committed together in SQLite. The demo uses intentionally public, demo-only credentials in a separate database; never reuse those credentials with real data.

Offline devices cannot receive a permission revocation immediately. Synchronization rechecks permissions centrally; records that cannot be submitted remain locally queued. Deleting browser site data can destroy unsent records. Coordinate shared-device handoff and return to the original operator for pending uploads.

Do not put credentials, real identifiers, participant data, private keys or exploit details into public issues. Prefer GitHub private vulnerability reporting when available. Otherwise open a minimal issue requesting a private contact without including sensitive details.

There is no guaranteed response time or service-level commitment. Verify fixes and operational suitability before using a deployment with real people.
