# Hatian · 2026-12-13 Manila

[Backlog](BACKLOG.md) · [Session notes](docs/handoff/2026-12-13-chatgpt.md) · [Checks](docs/test-report.md)

- The event screen uses conditional responses (#7). People → Activity now loads history separately (#9). No migration is needed.
- F4 (#11) adds one shared limit for writes without changing the financial and IP rules. A denied refresh clears the displayed event (#12). F3 needs a privacy decision before any post-revocation cache window.
- #13 (F8) distinguishes a direct return after a corrected bill from a fresh payment. This does not change any balances, transfer order or payment history.
- After a retried Quick Split, keep an existing recovery key or confirm a replacement on the same screen (#17). A late request cannot silently replace the newest key from that screen.
- F6 (#20) collects correction and reversal reasons in the app rather than browser prompts. The existing permission gates and immutable settlement history still apply.
- #14 (D75a) works with #16’s Appearance choice. Every newly rendered HTML document gets its own script nonce, including the public offline fallback. The manifest and icons stay static.
- #23 (D75b) supplies iPhone and iPad startup images in both orientations and system appearances. A native Home Screen launch still needs a device check. See the [dated handoff](docs/handoff/2026-12-13-chatgpt.md) for the latest merges and remaining owner decisions.
- #24 (D72h) adds a [read-only count for F5](docs/runbooks.md#f5-browser-identity-count), tested on synthetic data. Production counts and any cleanup decision remain with the owner.
- Production health and deployed revisions are recorded on each merged PR. No private live event is used for testing.
