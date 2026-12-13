# Handoff

_Last updated: 2026-12-13 Manila (D77)_

## Marking money with someone deactivated settled (D77, branch `claude/settle-deactivated`, PR #22)

- Server: `PaymentService.markSettled` (route `POST /api/events/:eventId/edges/:edgeId/settle`, `ctx.actor()` so never while acting), rules in `src/domain/payments/MarkSettledPolicy.ts` (pure), facts from `EventAggregate.markableTransfer`/`markingEvent`/`markableTransfers`. Inside `inEvent` it checks the organizer, the event, `expectedFinancialVersion`, the transfer and the amount, then appends one `VERIFIED` `PaymentReport` for exactly what's left, bumps `financialVersion` and audits `payment.marked_settled`. No migration.
- A mark is recognised only by its idempotency key, `settled:<transferId>:<n>` (`MarkSettledPolicy.key`/`isMark`). Phones can't send a `:` in a key, so nothing else can look like one. The `method` column holds `CASH` only because it needs a value: views say `markedSettled: true`, exports say `OUTSIDE_HATIAN`. Never show a mark as cash or QR. The export notice adds its "except money with someone deactivated" clause only when the event has a mark, so ordinary exports read as before.
- `PaymentService.reverse` refuses a mark (409 `marked_settled`). `n` exists because a recipient can still undo an earlier confirmation of their own on the same transfer, which reopens part of it for a second mark.
- View: `settlement.edges[].markSettled` (`{ amount, blockers }`, only for the organizer as themselves, only in Pay), `reports[].markedSettled`, `paymentHistory[].markedSettled`. `NextActions` takes `markable` per transfer and gives the organizer a `markSettled` task after their own payments; Home, the Next card, "See what's left" and reminders all have wording for it.
- UI: `MarkSettled` and `MarkedNote` in `src/ui/event/SettlementSection.tsx`, shown on the organizer's own transfers and under Other payments, which unfolds when the organizer's next step is there. The sheet keeps the amount and version it opened with (as D72g), so a change in between is refused with the reason instead of marking a different amount.
- Open for the owner, not built: undoing a mark, or letting the other person object; keeping the organizer from marking their own debt (allowed now, see D39 vs D77); marking a disputed transfer. A waiting payment or dispute with someone deactivated is blocked but can't arise today (D76 waits for them first), so those blockers are only tested by writing the rows directly.

## Deactivating someone with money in the event (D76, branch `claude/deactivate-member`)

- Server: `EventService.deactivateMember` (route `POST /api/events/:id/members/:memberId/deactivate`, `ctx.actor()` so never while acting), rules in `src/domain/event/DeactivationPolicy.ts`, facts gathered by `EventAggregate.deactivationBlockers`. It only flips `Member.active` (plus admin off and recovery expiry) inside `inEvent`, audits `member.deactivated`, then `advanceIfReady` (it can freeze the bill when that person was the last one waited on). No migration: `Member.active` already existed and every membership lookup already required it.
- `actorId` and `recoveryHash` are kept on purpose: the same browser then gets 403 "Your access to this event was deactivated" on join, and the key gets 410 instead of "not valid". Sessions are per browser, so they are not revoked; other events keep working.
- Held receipts (inactive payer or inactive current claims) refuse edit and delete in `ReceiptService.update`/`remove`; reports to an inactive recipient are refused in `PaymentService.report`. View fields: `members[].deactivationBlockers` (null unless this viewer may deactivate that person), `receipts[].lockedBy`, `receipts[].splitMemberIds`. `NextActions` takes `payBlockers` so a Pay screen with only money owed to or by someone deactivated explains why instead of naming nobody.
- A deactivated or removed phone (or a deleted event) shows "You can’t open this event here" on the next refresh: that comes from the denied-refresh handling in `EventApp.fetchView` that ChatGPT's #12 added, so deactivation needed no client change of its own there.
- Open for the owner, not built: whether a held receipt should ever be correctable; whether other people's claim changes on a held receipt should be blocked. See D76. Closing out money owed by or to someone deactivated is now D77 (above); there is still no reactivation.

## iOS startup images (#23, D75b)

- `src/ui/pwa/startupImages.ts` lists portrait CSS sizes and scales. The layout and static image route use the same list. A new size gets portrait, landscape, light and dark PNGs at build time.
- On an iPhone or iPad with a fresh test profile, use Safari → Share → Add to Home Screen. Open from the icon in each system appearance, including landscape where supported. Check the centred receipt and the transition to a saved theme. Browser tests cover image selection and decoding. Native launch and OS caching remain unverified.

## Script nonces (#14, D75a)

- `src/proxy.ts` sends one policy to the renderer and the browser. `src/server/security/contentSecurityPolicy.ts` also supplies the baseline for API responses and static assets in `next.config.ts`. Keep `connection()` in the root layout and avoid forcing `/offline` static.
- The offline copy in shell v4 includes the original response policy. After a fresh installation, try a saved theme, go offline, navigate to Join and reconnect. Join should open automatically. See `tests/e2e/script-policy.spec.ts`.

## Appearance: Match my phone, Light or Dark (D75, unreleased)

- The picker is at the bottom of the start screen (`src/app/page.tsx`), built from the new `SegmentedChoice` radio group in `src/ui/components/ui.tsx`. Reuse it for any other one-of-a-few choice; keep `.segmented > button[aria-pressed]` for on/off pairs.
- `src/ui/theme/theme.ts` holds the pure logic (no React, so the server layout imports it): the storage key `ateanne:theme`, `applyThemeChoice`, and `THEME_SCRIPT`, the inline `<head>` script. If you change one of the last two, change the other: `tests/unit/theme.test.ts` runs both on the same saved values and compares the results.
- `src/ui/theme/Appearance.tsx` has the picker and `ThemeSync`, rendered once in the root layout and in `global-error.tsx`. It puts the choice back when React resets `<html>` or `<head>` (the development remount, or a client render of the whole page after an error) and follows other tabs.
- Dark tokens live once, in `@variant dark` inside `:root` in `globals.css`. Change them there; the custom `dark` variant at the top of the file expands them for both the phone's dark mode and a chosen Dark. Keep `--bg` equal to `THEME_COLOR` in `theme.ts` (a unit test checks it) so the browser bar matches the page.
- The chosen theme's `theme-color` meta is spelled `rgb()` on purpose: React 19 adopts an existing `<meta>` with the same name and content when it mounts the layout's metas, and could remove ours. Don't "tidy" it to hex.
- The policy hashes `THEME_SCRIPT` directly (D75a). If you change the snippet, keep it in sync with the picker and run the theme and script policy tests.
- Not checked from this session: iOS Safari and Android Chrome on real phones (the browser bar colour in particular), and `global-error.tsx` when it is rendered on the server, where a chosen theme may show only after the page loads.

## F5 measurement (#24, D72h)

- The [owner query](runbooks.md#f5-browser-identity-count) counts identities with neither a member nor a live session, including a breakdown by Quick Split retry state. The integration test runs the same SQL against temporary tables. Production counts are unknown and the cleanup job is unchanged.

## Reason sheets (D72g)

- Bill correction keeps the original financial version. Both ordinary and cash payment reversals keep their original IDs. If a version changes, reopen the sheet only after checking the updated bill. See the [session note](handoff/2026-12-13-chatgpt.md) for outstanding decisions.

## Quick Split retry (D72f)

- A saved split is never duplicated to get another key. If a key’s reply is lost, stay in the original browser until the replacement is saved. No automatic retries of key rotation, schema changes or persistent plaintext keys.

## Return wording (D72e)

- “Give back” is a display hint on an existing transfer, not a different payment type. Wait for confirmation before following up on a partial return. Keep the original payment history and verify the language with a group.

## Denied refresh (D72d)

- Opening an event, losing access, then refreshing must not leave its balances visible. A transient error can still show the previous authorized view with a warning. This is not a promise of instant revocation while the phone is offline.

## Actor write budget (D72c)

- `route.ts` counts actor-bound mutations once. Keep admission outside transactions. Anonymous join and recovery guesses still use their IP budgets before creating an identity. Observe real 429s before tuning limits.

## People → Activity (D72b)

- Open the sheet to fetch the latest 40 changes. Reload any tab open since before #9 to see the separate list.
- [Session note](handoff/2026-12-13-chatgpt.md) and [backlog](../BACKLOG.md).

## Event view conditional GET (D73, unreleased)

- `route(handler, { etag: true })` in `src/server/http/route.ts` adds a strong ETag to a GET's JSON body and answers a matching `If-None-Match` with a 304 and no body. Only `GET /api/events/:eventId` opts in. The tag mixes in the actor and the acting-as guest; keep that if you change it.
- The tag is made from the finished body of each request, so it is safe for any GET handler that returns plain data. A body that changes on every call (a timestamp) just never gets a 304. A handler that returns its own `Response` is left alone.
- On the phone, `api.getIfChanged` (`src/ui/api.ts`) is used only by `fetchView` in `src/ui/event/EventApp.tsx`. It keeps up to 8 answers per acting-as person and URL and returns the same object on a 304, so `LastShown` (`src/ui/net/lastShown.ts`) skips the re-render. Plain `api.get` never sends validators. The service worker leaves `/api/` alone, so it doesn't interfere.
- Not done: a version stamp that skips building the view. The view also depends on the exchange-rate table, the Manila date, days left before deletion, settings and writes outside the event lock (the receipt scan audit entry), so a stamp can't be proven complete without triggers on about 20 tables. Read D73 before trying again.
- Not checked from this session: 304s through Vercel's edge. After a deploy, watch one event screen's refresh in the browser's network panel: expect 304 with no body while nothing changes, and 200 after a change.

## Ready for many people (D72, v0.11.0)

- Event loads use Prisma `relationJoins` (preview). If it ever misbehaves, remove `previewFeatures` from `prisma/schema.prisma`; everything else keeps working.
- `BaseService.transaction` sets per-transaction `lock_timeout`/`statement_timeout`, retries deadlocks, and turns other waits into 503 `busy` (`TransientDbError.ts`). `route.ts` sends Retry-After for it.
- New receipts take an optional `idempotencyKey`; the editor sends one per draft. Replays reuse `QuickSplitSave` with scope `rcpt:<hash of event id>`.
- Load test: `scripts/load-test.mjs` (with `scripts/latency-proxy.mjs`) against a local production build. Never point it at production.
- `npm run db:seed` works with the current Add & claim flow again and ends in Pay.
- Still open: per-IP limits may affect people sharing a carrier address; watch for 429s in the pilot. A cheap version check on `GET /api/events/:id` would cut polling load further (D73 added a conditional GET instead; see above for why the version check wasn't done).

## Browser-first onboarding and sample (D71)

- Home now distinguishes split-one-expense, itemized-receipt, and join actions. All walkthrough entry points are opt-in.
- `/quick-split?demo=1` uses its own interactive component with the existing exact-money allocator, no identity or event API, and no Save action. The normal composer and event-targeting route still save normally.
- The first mobile browser continuation retains the existing session choice and recovery-key reveal. Installation is optional from Home; browser users with events see an explicit reminder to keep recovery keys before switching to the installed app.
- See [test report](test-report.md) for checks performed.

## Web Analytics (D70)

- `<WebAnalytics />` in `src/app/layout.tsx` wraps `@vercel/analytics/next` so it can pass `beforeSend` (a function prop needs a client component). URL rules are in `src/ui/analytics/redactAnalyticsUrl.ts`. Add any new URL that carries a code or id there, with a case in `tests/unit/analytics-url.test.ts`.
- The `package-lock.json` entry was written by hand because the registry was unreachable. If `npm ci` complains, run `npm install @vercel/analytics@2.0.1 --save-exact` and commit the regenerated lockfile.
- Data appears in Vercel → Analytics after the deploy and a page visit. Content blockers can hide visits.

## Quick split, balances and QR pay (D69)

- `/quick-split` opens a new draft and `/quick-split?event=<id>` targets an existing collecting event. `QuickSplitDraft.ts` interprets input locally. The review stays in memory until Save and the server validates all the posted fields.
- `ReceiptService` writes explicit participants for quick splits. Legacy equal receipts keep their active-roster behavior. New events use the anonymous browser session, then persist the event, reviewed guests, first receipt and retry record together. Recovery keys retain their one-time reveal and can be rotated from People.
- `/api/me/summary` returns an authorized, compact projection for site Home. Event Home uses the same task rules and supports the Home attention and reminder links. Pending confirmation is tracked separately from a payment that can be chased.
- The payment QR remains private to the existing authorized viewer. The focused screen uses the report form and recipient decision APIs already used by Pay.
- D69 migration is additive and must run before the new server builds and serves traffic. See [test report](test-report.md) for verification.

## Join steps (2026-11-26, D68)

`/join` uses the same one-question pattern as `/new` (`StepProgress`, `PageShell onBack`, one shared `<input>`). A `#code=` link with a full code starts at the name. Code errors (`not_found`, `code_expired`, `joins_closed`) return to the code question. A pasted recovery key stays one step.

## Start a split steps (2026-11-26, D67)

`/new` asks one question per screen: the occasion, your name, then who paid, with More options and Create event on the last step. `PageShell` has an `onBack` prop for in-page steps. Both typing questions use the same `<input>` on purpose, and Next blocks `mousedown` focus, so the iPhone keyboard stays up. Don't key the input by step. Join got the same pattern in D68.

## Copy rules (2026-11-26, D66)

UI copy is English only, with no period at the end of a statement. PR #4 (English-only copy) and the closing-period sweep are live: `main` `04f23f0`, and production health reports `04f23f0`. The owner's standing instruction is to merge to `main` and push to deploy once checks pass (in `CLAUDE.md`). The rule is in `CLAUDE.md`. Strings are one sentence each, and periods stay only in abbreviations, list markers, the LLM prompt and code comments.

## Organizer confirmation

Home → **Confirm for everyone** posts to `/api/events/:eventId/confirm-split`. The organizer confirms receipt entry, funding, and pending shares against one financial version in the event transaction. People → **Activity** names the organizer. The existing roster and payment gates still apply. No database migration is needed.

## Hatian name update

The app is branded Hatian as of `87c6e4a`. The production URL remains https://ateanne.vercel.app. Keep the manifest ID, session identifiers, local storage keys, and settlement policy identifiers stable for existing users. See [test report](test-report.md) for verification.

## Current state (v0.10.0)

- **v0.10.0 (D64): running event payments and credit.** It is built on v0.9.1 (compact event screens, D63, PR #1).
  - Anyone can record cash already handed over, during Add & claim or Pay. The recipient confirms it.
  - Confirmed cash counts everywhere through `EventAggregate.confirmedTransfers()`.
  - Paying ahead shows as Credit.
  - During Pay, a confirmation re-plans the statement in the same transaction.
  - The migration `20261120120000_running_event_payments` is additive. It was released without a backup at the owner's request.
  - Live on `main` `77e083a`. Branch CI 44757925185 passed, and production health and the smoke test passed (no payment saved; the event was deleted).
  - On 2026-11-23, a production smoke test on `77adccc` saved and confirmed real cash, showed Credit, returned the money and cancelled the event. The cancelled "SMOKE TEST" event stays until the 30-day purge, because events with payments can't be deleted. See the [test report](test-report.md).
- **Preserve:**
  - Apply transfers to raw nets only.
  - Allow one cash question at a time during Pay.
  - Re-planning keeps the receipt facts, shares and locked rates.
  - Never fetch FX inside a lock.

## Current state

- **v0.9.0 (Sprint S10, D58–D62): mixed currencies.** The owner approved every decision and asked for merge and deploy. What it does:
  - Each receipt has its own currency and purchase date.
  - Each event has one settle-up currency (default ₱).
  - A foreign receipt converts at the ECB rate of the day it was bought, fixed at the freeze.
  - **Show totals in** gives a per-person "≈" view at today's rate.
  - **Pay in** lets someone send another currency the receiver accepts, at the rate of the day it's sent, locked into the payment.
  - Migration `20261119120000_currencies` is additive.
  - Rates come from Frankfurter/ECB, fetched only outside event locks. `/api/health` reports `fx`.
  - Local full chain passed (258 unit / 74 integration / 75 browser).
  - Live on `main` `b040a74`. Branch CI 44482869560 passed.
  - Production health: `fx.ok: true`, with a real ECB rate fetched.
  - The synthetic production smoke test passed and its event was deleted.
- **Preserve S10:**
  - The money engine still sees integers only. Conversion is once per receipt, then a largest-remainder split.
  - Only `PaymentReport.amountCentavos` (the settle-up credit) enters the ledger.
  - Never fetch rates inside `inEvent`.
  - The settle-up currency can't change after any payment report.
- **Remote `main` / production: v0.8.0**, code commit `1557289` (fast-forward from `720e6f7`). CI run 44452776502 passed; https://ateanne.vercel.app health `ok:true`, version `1557289`, scanner `groq`; production smoke passed and its synthetic event was deleted. The owner approved the S9 plan with every recommended decision and asked for this merge and deploy.
- **Preserve S9:** one next step per person from `src/domain/event/NextAction.ts` via `view.next`/`view.group`, shown in the **Next for you** card on Home, Claim and Pay; the tab dot, guest list, "See what's left" and reminders read the same list. New receipt photos are never stored (410 `receipt_photos_off`); older ones stay viewable/removable until their event is purged. Payment wording is Sent / Received / Didn't arrive. Rate-limit counters run before event transactions; join/recover create identities only after their checks pass; 429s carry Retry-After.
- **Preserve v0.7.1 / v0.7.0 / v0.6.1:** compact People roster and focused sheets (D52); Add & claim → Pay → Done, automatic first freeze, manual corrected freeze, next-day close (D49–D51); focused Home reading order (D48).
- No migration in S9. Production schema is unchanged since `20261118150000_equal_receipt_split`.
- Schema: S10 added migration `20261119120000_currencies` (after `20261118150000_equal_receipt_split`).

**Verification:** local 240 unit / 64 integration / 71 browser plus reference, lint, types and build; GitHub CI 44452776502; production health and smoke. Before/after measurements are in `test-report.md`. Production SQL numbers (storage by image type, scans, connections, RLS/grants) have **not** been collected yet; the queries are in `runbooks.md`.

## What changed

0. S9 (v0.8.0): **Next for you** card everywhere (one action), Claim summary + **See items**, no new receipt photos, Sent / Received / Didn't arrive payment wording with a reason sheet, busy/error/retry feedback that also works with Reduce Motion, one refresh on return and none once Done, rate limits outside transactions, no identities for wrong join/recover attempts, RLS regression test.

1. Mobile create/join still starts with Home Screen installation guidance and an explicit browser fallback. Safari requires Share → Add to Home Screen. Recovery is never blocked by installation.
2. Organizer replacement access is still a private 15-minute single-use key after checking identity in person. It preserves the member, roles and financial records; redemption revokes the old browser’s event access.
3. Whole-receipt equal sharing still requires each person’s own acceptance, with exact conservation and final shares within one centavo. In v0.7.0, claiming is the agreement; there is no separate approval round.
4. Home → Next step → Copy reminder previews and copies current person/group tasks for manual Messenger pasting. It never sends automatically or prompts a duplicate pending transfer.
5. Before Done, Home → Next step → *Something wrong with the bill?* → **Correct the bill** preserves statements and confirmed money. Resolve pending reports/disputes first, correct receipts/claims in Add & claim, then the organizer manually freezes the corrected bill. Overpayments become return transfers. Done remains read-only.
6. S8 People: tap a roster name for their permitted actions. **Add someone without a phone** opens its form; **Your profile & access**, **Download event record**, **Event settings**, **Help & privacy** and **Activity** open focused sheets. Back returns to the parent; Close returns to the roster. The labels and hints stay visible for discoverability.

## Run and verify

Use README setup, an isolated PostgreSQL test database and Node 22. Commands: reference, lint, typecheck, unit, integration, build, E2E. Never reset production. This session’s Node 22 executable lives under `/home/agent/.npm/_npx/52027bd8fc0022aa/node_modules/node/bin`; local `.env` uses synthetic development secrets and is ignored. PostgreSQL runs via Docker Compose. Browser tests run against a production build on port 3100 and an isolated test database.

**Rollback:** once correction statements exist, v0.5 is not accounting-compatible even though the migration is additive. Use a compatible forward fix; never reset money/history to roll back.

## Remaining human checks

- v0.9.0:
  - Try a real Bangkok-style trip on an iPhone: a ฿ receipt typed or scanned (check the scanned currency and date), **Show totals in ฿**, **Pay in** baht, and the receiver confirming the baht.
  - Check that `/api/health` shows `fx.ok: true` on production on a few different days.

- v0.8.0: hand a phone to someone new at the "2 of 2 confirmed" screen and ask what they'd do next, without coaching. Try **I'm done adding receipts**, **Everyone's here**, a partial **I sent**, **Yes, I got it** and **It didn't arrive** on a real iPhone, including with Reduce Motion on. Run the read-only production SQL in `runbooks.md` and record the numbers before any index or pool change (follow-up F1/F7).

- v0.7.0: run one real hatian with relatives. Do people claim right away without waiting, does the organizer find **Everyone’s here**, and is the automatic freeze understood ("Everyone’s done — time to pay")? The daily close relies on the existing Vercel cron (03:17 Manila); check that a fully paid test event closes the next day.
- v0.7.0 trade-off to watch (D50): with no approval round, mistakes are caught by each person’s own claims and by *Something wrong with the bill?*. If groups freeze wrong bills often, revisit.
- v0.6.1 Home / v0.7.1 People: watch a relative who has never used AteAnne find their current task, join code, person details, own recovery key, downloads, help and correction path without guidance.
- Real iPhone Safari installation and reopening, including joining from a Messenger link. Chromium emulation does not test the OS Share sheet or actual Safari storage behavior.
- Try the access hand-over and big-text screen with a relative; verify identity in person and send keys privately.
- Confirm a corrected split’s carry-forward/return-transfer explanation with a real group before relying on it.
- More real receipt photos and the pilot guide. No real bank transfers, scanner-provider calls or adoption evidence were created. Production health, migration and synthetic API smoke were checked; actual iOS installation still needs a person.

Still deferred: referenced-member deactivation (FR-18/AT-19), multi-funder receipts, automatic push reminders, post-Done changes and whole-event deletion after payment reports. Every event still expires after 30 days; export beforehand.
