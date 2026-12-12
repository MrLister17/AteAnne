# Hatian · 2026-12-13 Manila

[Backlog](BACKLOG.md) · [Session notes](docs/handoff/2026-12-13-chatgpt.md) · [Checks](docs/test-report.md)

- The event screen uses conditional responses (#7). People → Activity now loads history separately (#9). No migration is needed.
- F4 (#11) adds one shared limit for writes without changing the financial and IP rules. A denied refresh clears the displayed event (#12). F3 needs a privacy decision before any post-revocation cache window.
- #13 (F8) distinguishes a direct return after a corrected bill from a fresh payment. This does not change any balances, transfer order or payment history.
- Production health and deployed revisions are recorded on each merged PR. No private live event is used for testing.
