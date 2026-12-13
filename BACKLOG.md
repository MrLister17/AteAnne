# Backlog

Improvements still open. Claim an item before starting it (see [AGENTS.md](AGENTS.md)). Older planning lives in [docs/implementation-plan.md](docs/implementation-plan.md); the `F` numbers come from there.

## In progress

See open pull requests; each one's body names its claim.

## Ready to take

- **F3 Private browser cache for QR bytes:** let the payment QR image be cached privately in the browser.
- **F5 Orphan browser sessions:** clean up Actor rows that never joined an event.
- **Delete an event after payments** once every member approves.
- **Correction proposals:** accept or decline an organizer's correction instead of direct audited edits.
- **Several funders on one receipt** and pooled advances.

## Done

- **Settle money with a deactivated member:** the organizer marks what's left on a transfer to or from someone deactivated as settled outside Hatian, so the event can reach Done (Yvan chose this on 2026-12-13; #22, D77).
- **Deactivate a member who has money records** (FR-18 / AT-19): access ends, money history stays (#19, D76).
- **Appearance choice:** Match my phone, Light or Dark on the start screen (#16, D75).
- **Dev tooling audit:** updated `cross-spawn`, `minimatch` and `typescript-eslint` in the lockfile (#18). One finding stays: `effect` inside the Prisma command-line tool, whose only fix is moving Prisma back to 6.x.
- **F2a Lighter event-screen refreshes:** unchanged event views answer 304 (#7, D73).
- **Accessibility check on every main screen:** axe WCAG 2.2 A/AA in the browser tests, light and dark (#10, D74).

## Waiting on pilot data

- **Per-IP limits:** people on the same mobile carrier can share an address; watch for 429 answers in the pilot before changing limits.

## Owner choices (ask Yvan first)

- **Database plan:** whether to move to a paid plan or bigger compute as traffic grows, and `DATABASE_POOL_MAX` on Vercel.
- **Prisma `relationJoins` preview:** keep it, or remove it from `prisma/schema.prisma` (one line).
- **Object storage** for private files (an S3-compatible bucket costs money).
- **Web push notifications** need a push service and people's opt-in.
- **Marked settled (D77) follow-ups:** whether a mark can be undone or objected to by the other person, whether the organizer may mark their own debt (allowed now), and whether a disputed transfer with someone deactivated may ever be marked.

## Before taking the remaining items

- **F3 / F5:** follow the [S9 measurement gates](docs/sprint-s9-plan.md). Check QR reads and decide whether an image may outlast access by ten minutes. For F5, the owner still needs to review the [browser identity counts](docs/runbooks.md#f5-browser-identity-count) and decide how to handle any attached Quick Split retry state before any cleanup.
- **Payment and correction policy:** no deletion after payments without an explicit retention decision. Agree on who can approve a correction, how changes invalidate votes and how history is retained before replacing audited edits. Multiple funders and pooled advances are outside [v1 scope](docs/requirements.md) and need allocation rules from Yvan.

## Completed this session

- **F5 measurement query only** [claimed: chatgpt, 2026-12-13] in #24 (D72h). The query returns three counts. No production measurement or cleanup was performed.
- **iOS startup images** [claimed: chatgpt, 2026-12-13] in #23 (D75b). The Home Screen launch artwork follows system appearance and screen size. Native launch still needs a device check.
- **Per-page script nonces** [claimed: chatgpt, 2026-12-13] in #14 (D75a). The exact pre-paint theme script remains allowed and the public offline page retains its matching policy.
- **F6 Reason sheets** [claimed: chatgpt, 2026-12-13] in #20. Correcting a bill and undoing either kind of confirmation now use labelled sheets ([S9 follow-up](docs/sprint-s9-plan.md)).
- **Quick split recovery after a retry** [claimed: chatgpt, 2026-12-13] in #17. No automatic rotation; an explicit replacement is protected against delayed replies.
- **F8 Return-transfer wording** [claimed: chatgpt, 2026-12-13] in #13. Clearly attributable overpayments say “Give back” and pending returns wait for confirmation.
- **Clear an open event after access loss** [claimed: chatgpt, 2026-12-13] in #12. A denied event refresh hides the previous event and its sheets.
- **F4 Coarse write limit** [claimed: chatgpt, 2026-12-13] in #11. One 120/min budget across events, sessions and guests per real actor.
- **F2b Lazy Activity** [claimed: chatgpt, 2026-12-13] in #9. Only the open sheet reads the latest 40 actions.
