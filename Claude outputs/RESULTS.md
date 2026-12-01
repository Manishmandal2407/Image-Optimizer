# SSO production-blocker fixes: evidence

Result: 23/23 unit-level tests and 8/8 end-to-end (HTTP) tests pass on synthetic data (Linux, Node 22, sharp 0.33.5).
Raw results: results-unit.json, results-e2e.json. Run: `node run.js` then `node e2e.js` (paths inside point at /tmp/build).

| Blocker | What changed | Tests (all pass) |
|---|---|---|
| B01 recovery capacity | Vault must be on another drive (else refused). Free-space check on both drives incl. a reserve kept for restore. Rollback is a rename (needs no space). Partial vault copies removed. | B01-1..5 |
| B02 duplicate removal | Switched off (server returns 403, UI hides the buttons, function also refuses). Restoring earlier removals still works. | B02-1 |
| B03 lost concurrent writes | Live file is renamed aside, hashed, then the new file is linked in without overwriting. A change made after the vault copy, or at the last moment, is kept (never lost). Restore compares hashes, not sizes. Replace/Restore are locked until the operator confirms Medcross and other writers are stopped. | B03-1..4, B03-gate, E2E-6 |
| B04 content fidelity | Both files are fully decoded (truncated = refused). Lossless mode requires identical pixels, bit depth, channels, colour space and profile. Stored original/candidate SHA-256 enforced at replace time. JPEG and PDF are not recompressed by default. | B04-1..5, E2E-3, E2E-5 |
| B05 interruption/restore | Recovery note written and fsynced to the vault drive BEFORE any change. On start-up every note is reconciled (finish, undo, or flag). Unexpected content is never touched and blocks further replacing. Logging can no longer throw. | B05-before-swap, -after-aside, -after-link, -before-state-save, -restore-crash, -attention, -log, -journal-first |

Not covered (cannot be shown from code): a genuinely full volume, real power loss, Windows/NTFS behaviour, Medcross database consistency, clinical readability.
