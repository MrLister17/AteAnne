# Backlog

Improvements still open. Claim an item before starting it (see [AGENTS.md](AGENTS.md)). Older planning lives in [docs/implementation-plan.md](docs/implementation-plan.md); the `F` numbers come from there.

## In progress

See open pull requests; each one's body names its claim.

## Ready to take

- **F3 Private browser cache for QR bytes:** let the payment QR image be cached privately in the browser.
- **F5 Orphan browser sessions:** clean up Actor rows that never joined an event.
- **Stricter Content Security Policy:** drop `'unsafe-inline'` for scripts by using nonces.
- **Dev tooling audit:** `npm audit` reports issues only in build and test tooling; update them (for example `cross-spawn`) without changing app behaviour.
- **Theme colour:** match the browser theme colour to light and dark mode, and consider a theme switch.
- **Quick split recovery key after an automatic retry:** today the person is told to make a new key in People. Any fix must never leave someone holding a key that no longer works.
- **Deactivate a member who has money records** (FR-18 / AT-19): remove access, keep the money history.
- **Delete an event after payments** once every member approves.
- **Correction proposals:** accept or decline an organizer's correction instead of direct audited edits.
- **Several funders on one receipt** and pooled advances.
- **iOS splash screens** (`apple-touch-startup-image`) per device size.

## Done

- **F2a Lighter event-screen refreshes:** unchanged event views answer 304 (#7, D73).
- **Accessibility check on every main screen:** axe WCAG 2.2 A/AA in the browser tests, light and dark (#10, D74).

## Waiting on pilot data

- **Per-IP limits:** people on the same mobile carrier can share an address; watch for 429 answers in the pilot before changing limits.

## Owner choices (ask Yvan first)

- **Database plan:** whether to move to a paid plan or bigger compute as traffic grows, and `DATABASE_POOL_MAX` on Vercel.
- **Prisma `relationJoins` preview:** keep it, or remove it from `prisma/schema.prisma` (one line).
- **Object storage** for private files (an S3-compatible bucket costs money).
- **Web push notifications** need a push service and people's opt-in.

## Completed this session

- **F8 Return-transfer wording** [claimed: chatgpt, 2026-12-13] in #13. Clearly attributable overpayments say “Give back” and pending returns wait for confirmation.
- **Clear an open event after access loss** [claimed: chatgpt, 2026-12-13] in #12. A denied event refresh hides the previous event and its sheets.
- **F4 Coarse write limit** [claimed: chatgpt, 2026-12-13] in #11. One 120/min budget across events, sessions and guests per real actor.
- **F2b Lazy Activity** [claimed: chatgpt, 2026-12-13] in #9. Only the open sheet reads the latest 40 actions.
