# Test report

## Marking money with someone deactivated settled, D77 (2026-12-13 Manila)

Local, Node 22.23.5, PostgreSQL 16.15 (isolated test database), Next 16.4.6, React 19.3.1, Chromium through Playwright 1.63.0, branch `claude/settle-deactivated` (#22). Synthetic data only; no production data was touched. All checks below ran after the last code change on the branch.

| Check | Result |
| --- | --- |
| `npm run test:reference` | Passed; the expected-calculations file is unchanged |
| `npm run lint` | No errors (one warning, in a local-only Playwright config that isn't committed) |
| `npm run typecheck` | Passed |
| `npm run test:unit` | 30 files, 434 passed (420 before, plus 10 in `mark-settled-policy.test.ts`, 3 in `next-action.test.ts` and 1 in `reminders.test.ts`) |
| `npm run test:integration` | 27 files, 174 passed (158 before, plus 16 in `mark-settled.test.ts`; 2 tests in `deactivation.test.ts` were updated for the new wording and the organizer's new task) |
| `npm run build` | Passed from a clean `.next`; the new route `/api/events/[eventId]/edges/[edgeId]/settle` is listed |
| Browser tests, local Chromium on port 3100 | Full suite 126 passed in 5.2 min (120 before, plus the 3 cases of `mark-settled.spec.ts` on iPhone 15 and on 360 px Android); `accessibility.spec.ts` passed unchanged at both sizes, light and dark |

- **Who (`mark-settled.test.ts`).** Through the real route: no session 401, acting for a guest 400 `acting_not_supported`, seven malformed bodies 400 (`confirmed` false or missing, no amount, no version, an amount sent as a number, a negative amount, an extra field), the other person on the transfer and an admin 403 `owner_only`, the organizer 200 and the same request again 409 `stale_version`. The deactivated person and a stranger get not found. The view offers it only to the organizer as themselves, only on a transfer with someone deactivated, and never while acting for a guest.
- **What it writes.** PHP 50.00 paid and confirmed, then the PHP 150.00 left marked: the transfer shows PHP 200.00 confirmed and settled, the earlier record is untouched, raw nets are deep-equal to before, `financialVersion` goes up by one, and the stored row is Ben to Juan, 15,000 centavos, `VERIFIED`, key `settled:<transfer>:1`. The Done gate opens once the other transfer is paid, and the event closes by hand; with the payer deactivated instead, the daily close leaves it after an hour and closes it after 25 hours (D49).
- **What everyone sees.** One `payment.marked_settled` audit row with the organizer, the transfer, both people, the amount and who was deactivated, and the same first row in Activity. The JSON export's notice is unchanged until something is marked and names the exception after; the transfer's record says `OUTSIDE_HATIAN`, marked by Mark, and the CSV status says "VERIFIED (marked settled outside Hatian by the organizer)", never `CASH`. After a cash payment re-plans the transfers, the mark stays in the payment history and in `priorPaymentHistory`, and the old transfer gets 409 `stale_transfer`.
- **What it refuses.** A transfer with nobody deactivated (`not_deactivated`), PHP 150.00 or PHP 250.00 when PHP 200.00 is left (`amount_changed` with `outstanding`), an unknown transfer (404), a screen from before the deactivation (`stale_version`), a waiting cash payment (`settle_blocked` with the reason, and no task for the organizer until it's decided, then it works on the re-planned transfer), a cancelled event (`event_cancelled`) and a Done one (`event_done`). Where a test counts records after a refusal, none was written. A waiting payment and a dispute on such a transfer can't happen in the app today (D76 waits for them first), so those two blockers were tested with rows written straight into the database.
- **Undo.** The recipient's "I confirmed this by mistake" gets 409 `marked_settled`, reject gets `not_pending`, and no reversal row is written.
- **Racing.** With the event row lock held so both requests queue in a known order: marking first and then the recipient undoing an earlier PHP 50.00 confirmation leaves PHP 50.00 open, which can be marked again under key `:2`; the undo first makes the mark fail with `amount_changed` (PHP 200.00 now left) and writes nothing. Nets agree in both orders. Two taps at once, racing freely three times: exactly one marks each time, the other gets `stale_version`, with one record and one audit row.
- **Mutation check.** With the organizer check, the blocker list, the version check and the reversal guard switched off by hand, 7 of the 16 tests in `mark-settled.test.ts` failed; restored, all 16 passed again. This ran before the last small change, which only made the export notice conditional.
- **Unit.** `MarkSettledPolicy` (who, which transfers, exact amount, blockers, phases, the reserved key); `NextActions` gives the organizer a `markSettled` task after their own payments only when nothing blocks it, others wait on the organizer, and it survives the wire format; reminders have wording for it.
- **Browser (`mark-settled.spec.ts`).** Mark (organizer), Juan, Ana and Ben; Ben has paid Juan PHP 50.00 of PHP 200.00, then Ana and Juan are deactivated. Ben sees that the organizer can mark it and no button; Mark's Next card asks "Was PHP 200.00 from Ana to you settled outside Hatian?" and opens the transfer; the sheet shows who, the exact amount, that it was sorted out outside Hatian, that the person was deactivated and that it can't be undone, keeps its button disabled until the box is ticked, keeps focus inside it and returns focus to the button on Escape; after ticking and confirming, the transfer reads "Settled PHP 200.00 with Ana", "PHP 200.00 marked settled" and "Marked settled outside Hatian by you". Other payments unfolds by itself for Ben to Juan, which shows "PHP 50.00 received · PHP 150.00 marked settled" once marked; Ben sees both notes and a "✓ Settled" row in his history; Close it now leads to Done, with the new closing line, the Summary notice and two Activity rows. Axe (WCAG 2.2 AA tags) on Pay, the sheet and the settled state in light and dark mode, and touch targets of 44 px or more with no sideways scrolling at both phone sizes. Not checked: real phones, Vercel, and the production database.

## Deactivating someone with money in the event, D76 (2026-12-13 Manila)

Local, Node 22.23.5, PostgreSQL 16.15 (isolated test database), branch `claude/deactivate-member`. Synthetic data only; no production data was touched.

After merging main (through #16, #18 and #21) into the branch: typecheck, 420 unit tests, 158 integration tests, the production build and all 120 Chromium cases passed, including the accessibility scan of People at both phone sizes. The deactivation branch's own refresh handling was dropped because #12 already clears the screen on 401, 403 and 404.

| Check | Result |
| --- | --- |
| `npm run test:reference` | Passed |
| `npm run lint` | No errors (one warning, in a local-only Playwright config that isn't committed) |
| `npm run typecheck` | Passed |
| `npm run test:unit` | 28 files, 394 passed (376 before, plus 14 in `deactivation-policy.test.ts` and 4 in `next-action.test.ts`) |
| `npm run test:integration` | 26 files, 157 passed (139 before, plus 18 in `deactivation.test.ts`) |
| `npm run build` | Passed; the new route `/api/events/[eventId]/members/[memberId]/deactivate` is listed |
| Browser tests, local Chromium on port 3100 | Full suite 105 passed in 4.6 min (99 before, plus the 3 cases of `deactivate.spec.ts` on iPhone 15 and on 360 px Android); `accessibility.spec.ts` passed unchanged |

- **Integration (`deactivation.test.ts`).** Through the real route: acting for a guest 400, an unconfirmed body 400, no session 401, a member who isn't a manager 403, the organizer 200. Access: the deactivated person's own signed-in session gets 404 on the event and on Activity, and their writes fail; joining again from the same browser gets 403 `member_inactive`; their recovery key gets 410 `member_inactive`; nobody can act for a deactivated guest or show their key; their other events still open. Money: calculation, balances and export are deep-equal before and after, an accepted equal share stays theirs through the freeze, and an item receipt they never answered doesn't hold up the freeze. What waits: the exact blocker wording, in the 409 and in the view, then deactivation once it's resolved. Held receipts refuse edit and delete, others don't. Paying: a report to them gets 409 `recipient_inactive`, cash to them is refused, other payments go through, and the Done check names the open money.
- **Racing a payment.** One test holds the event row lock in a separate transaction so both orders happen for certain: deactivation first makes the payment report fail with `recipient_inactive` and writes no report; the report first makes deactivation fail with `deactivation_blocked` and leaves the person active. A free race, run three times, lets exactly one through each time. Deactivating someone while two other people settle up lets both through with no net amount moving.
- **Mutation check.** With the recipient guard and the blocker list switched off by hand, 5 of the 18 integration tests failed; both were restored and the file passed again.
- **Browser (`deactivate.spec.ts`).** An admin sees Deactivate only for a guest; the organizer first sees what's waiting (unfinished claims), then the confirmation with its checkbox, then **Inactive** in People and the line in Activity. The deactivated person's open page shows "You can’t open this event here" on its next refresh and after reloading, and the receipt they claimed from shows as locked to the organizer with no Edit, Correct or Delete. Touch targets of 44 px or more, no sideways scrolling, and axe (WCAG 2.2 AA tags) in light and dark mode for both sheet states.



## Accessibility test waits and PR-only merge note (2026-12-13 Manila)

- Full browser suite on a fresh production build: 114 passed in 4.6 min (iPhone 15 and 360 px Android, including the accessibility spec at both sizes). `feedback.spec.ts` four times over: 56 passed. An earlier local run against a build left over from before #12 failed every denied-refresh case, which is why the fresh build matters.

## Build and test tooling updates, #18 (2026-12-13 Manila)

- `npm audit` before: 11 findings (1 critical `cross-spawn`, 3 high in the Prisma CLI's `effect`, 7 moderate `minimatch`/`typescript-eslint`). After `npm audit fix` without `--force`: 3 high, all the same `effect` chain under `prisma`.
- Only `package-lock.json` changed. Lint (no errors), typecheck, 378 unit tests, 140 integration tests and the production build passed.

## Browser identity count for F5, #24 (2026-12-13 Manila, D72h)

- The focused integration test ran the [owner query](../scripts/count-unbound-actors.sql) in a read-only transaction using temporary tables. It passed on an empty set and on synthetic fixtures with active, inactive and unbound members, live and expired sessions, a session exactly at expiry, a revoked session and multiple retry rows.
- On a separate migrated PostgreSQL 16.16 database with 100 synthetic identities, the query returned 60 unbound, 20 with Quick Split state and 40 without. UTC, Manila and Los Angeles sessions gave identical results. These are fixture counts only. No production database was queried. [Full checks and deployment](https://github.com/MrLister17/AteAnne/pull/24)

## iOS startup images, #23 (2026-12-13 Manila, D75b)

- On `39652ac` plus the startup changes, reference, lint, typecheck, 424 unit tests, 158 integration tests, production build and 124 Playwright Chromium tests passed (iPhone 15 and 360 px Android, Node 22.24.0, isolated PostgreSQL 16.16). See [#23](https://github.com/MrLister17/AteAnne/pull/23) for the checks after integrating #22.
- After integrating #22, `7c18127` passed reference, lint, typecheck, 438 unit, 174 integration, build and 130 Chromium tests. The 104 PNGs matched the earlier build byte for byte. [Production verification](https://github.com/MrLister17/AteAnne/pull/23#issuecomment-7671266493)
- The installed start URL `/?source=pwa` advertised 104 build-time PNGs in the HTML head. A pixel scan found a centred 192 or 288 px mark in every file. The browser test checked every response, image type, pixel size and opacity, plus a 404 for an unknown filename. Chromium installed the worker without requesting any startup PNGs. The sample split prefetch contained no repeated startup links.
- Three focused unit tests passed, including the receipt’s alignment on an odd-width screen. Two focused browser tests passed. The scale comparison uses the iPhone 11 and 11 Pro Max profiles at 414 × 896 CSS pixels. Playwright’s XR preset used 3×, so it could not exercise the 2× case.
- In Linux WebKit 26.6 the rendered media queries matched one file in each of 156 combinations (26 screen profiles, two system appearances and three screen arrangements including both landscape axis conventions). From the app URL, WebKit decoded eight iPhone 15 and iPad Pro 11 PNGs with the expected size and corner colour.
- Saved Light and Dark, sample split, offline fallback and retry worked in Chromium and WebKit. Five Chromium screenshots matched production `39652ac` byte for byte. This does not verify installation, launch or caching by iOS itself.

## Per-page script nonces, #14 (2026-12-13 Manila, D75a)

- Node 22.24.0, PostgreSQL 16.16 on an isolated local database, Next 16.4.6. Against main through `01953ef`, the reference script, lint, typecheck, 421 unit tests, 158 integration tests, production build and 122 Playwright Chromium cases passed. The mobile suite covers iPhone 15 and 360 px Android. Both new cases in `script-policy.spec.ts` also passed three times each in isolation.
- Checked fresh, matching nonces on Home, the sample, event shell, offline page and a 404. The manifest and icon remain static. Saved Light and Dark applied before the body appeared. The policy still allowed the same-origin analytics script stand-in. Shell v4 kept the offline response with its own CSP and no API entries.
- In an additional iPhone-size Chromium run, Home → sample → offline → Join, Light and Dark matched the five screenshots from the previous live build byte for byte. Automatic reconnect worked. On Linux WebKit 26.6, Playwright’s offline switch returned an internal error, so a local test server cut the connection instead. The saved appearance, sample, cached fallback and Try again passed there. No physical phone, real event or analytics collection was used.

## Appearance (Match my phone, Light or Dark), D75 (2026-12-13 Manila)

Local, Node 22.23.5, PostgreSQL 16.15 (isolated test database), Next 16.4.6, React 19.3.1, Chromium through Playwright 1.63.0, branch `claude/theme-colour`. No production data was touched.

| Check | Result |
| --- | --- |
| `npm run test:reference` | Passed |
| `npm run lint` | No errors (one warning, in a local-only Playwright config that isn't committed) |
| `npm run typecheck` | Passed |
| `npm run test:unit` | 28 files, 400 passed (376 before, plus 24 in `theme.test.ts`) |
| `npm run test:integration` | 23 files, 135 passed |
| `npm run build` | Passed |
| Browser tests, local Chromium on port 3100 | `theme`, `layout` and `home` together 29 passed (the 3 new `theme.spec.ts` tests on the iPhone project, `layout` and `home` on iPhone and 360px Android). `screens` (review screenshots, desktop light and dark, phone dark) 1 passed. The full suite was not run |
| Accessibility, by hand | axe-core 4.14.0 (already installed as a dependency of a dependency) on the start screen at 360px, WCAG 2.0, 2.1 and 2.2 A and AA rules, on a light and a dark phone with each of Match my phone, Light and Dark: no violations in any of the 6. A temporary local spec, not committed; `tests/e2e/accessibility.spec.ts` wasn't in this tree |
| Built output, by hand | The theme script is in `<head>` after the stylesheet and before `<body>`. The built CSS has the light tokens, then the phone-dark rule (skipped with `data-theme="light"`), then the `data-theme="dark"` rule, with the same dark values as before |
| The tests catch a broken script | Changing the script to add its meta last instead of first made 3 theme unit tests fail; then restored |

## Correction and reversal sheets, F6 (2026-12-13 Manila)

- The two phone projects exercised Escape and restored focus, no write on cancel, short reason validation, a 409 with the draft intact and a successful retry on a synthetic bill.
- Undid a PHP 10.00 return confirmation and checked PHP 50.00 was again outstanding. Undid Tess’s THB 5,000.00 handoff and compared the original shares, remaining balances and transfer amounts with the new settlement. The sender could not undo the recipient’s confirmation.
- Reference, lint, typecheck, 378 unit tests, 140 integration tests, production build and 107 browser tests passed. Real phones, physical payment transfers and private production records were not tested.

## Recovering a retried Quick Split (2026-12-13 Manila)

- With synthetic events, dropped the successful save reply and the first confirmed replacement reply. Verified a single split, no key on replay, no rotation on cancel, no old-key advice after an uncertain response and a 409 before a fresh confirmation. The new key recovered the original member from a second browser.
- Two replacements with the same version tag race under the event lock. Only one succeeds and a delayed attempt cannot supersede it. No live key or user data was used.
- Reference, lint, typecheck, 378 unit tests, 140 integration tests, production build and 107 Chromium tests at both phone sizes passed.

## Giving money back, F8 (2026-12-13 Manila)

- The correction browser test starts with a confirmed PHP 50.00, corrects the dinner, checks “Give back” on Home and Pay and verifies that the original payment is still in history. A PHP 10.00 pending return hides the QR action and shows the sent amount. After confirmation the app shows only PHP 40.00 left.
- Pure tests cover direct returns, cash and routed transfers, previous returns, mixed debt and the pause while cash is unresolved. Synthetic data only, not a pilot user study.
- Reference, lint, types, 378 unit tests, 139 integration tests, production build and 105 Chromium tests at both phone sizes passed.

## Denied refresh (2026-12-13 Manila)

- Cleared an isolated browser’s synthetic session and pressed Refresh. Before: HTTP 401 with the event heading still visible. After: the event disappeared and the no-access screen replaced it.
- iPhone 15 and Android 360 px checks cover that real local 401 and intercepted 403/404 responses, including restoring an identical answer after access returns. Offline and server-error cases still pass.
- With #9, #11 and Claude’s #10: reference, lint, typecheck, 376 unit tests, 139 integration tests, production build and 105 Chromium tests passed. No production session or record was touched.

## Actor write budget, F4 (2026-12-13 Manila)

- Local production build with limits on: one synthetic user created an event, then edited their name 121 times. Before: 121 successful edits in 1.7 s. After: 119 successful edits and two 429s, with the event still readable. No live writes.
- Integration cases cover concurrent requests at the threshold, guest and session sharing, separate people, reset, Retry-After, read availability and one charge per request.
- Reference, lint, types, 376 unit and 139 integration tests, the production build and 95 Chromium cases (iPhone 15 and 360 px Android) passed. An earlier Android polling assertion timed out on the original base with rate limits disabled; all 93 browser cases passed unchanged on a full rerun.

## On-demand Activity, F2b (2026-12-13 Manila)

- Node 22.24, PostgreSQL 16.16, local production build, synthetic data. Reference, lint and typecheck passed. 376 unit tests, 137 integration tests, the production build and 95 Chromium browser cases (iPhone 15 emulation and 360 px Android) passed.
- The two phone tests open People without fetching history, exercise failed reads, retry, close, refresh the roster and reopen Activity. HTTP tests cover the 40-row limit, private projection, actor-specific ETags, guests, non-members and revocation.
- Local sample: after 121 synthetic edits the event response had zero history rows (2,092 bytes), and the separate 40-entry list was 7,161 bytes. This measures one fixture, not production performance. No real payment or event was used.

## Event view conditional GET, D73 (2026-12-12 Manila)

Local, Node 22.23.5, PostgreSQL 16.15 (isolated test database), branch `improve/event-view-etag`. No production data was touched.

| Check | Result |
| --- | --- |
| `npm run test:reference` | Passed |
| `npm run lint` | No errors (one warning, in a local-only Playwright config that isn't committed) |
| `npm run typecheck` | Passed |
| `npm run test:unit` | 27 files, 376 passed (358 before, plus 18 in `conditional-get.test.ts`) |
| `npm run test:integration` | 23 files, 135 passed (127 before, plus 8 in `event-view-etag.test.ts`) |
| `npm run build` | Passed |
| Browser tests, local Chromium on port 3100 | Full suite 93 passed (92 before, plus `refresh.spec.ts`); `refresh`, `home` and `layout` together 27 passed |
| Local production build, by hand | First load: 200 with an ETag and `Cache-Control: private, no-store, max-age=0`. The same ETag sent back: 304 with no body and the same headers, also with gzip. A stale ETag: 200. A six-person dinner with six receipts of five lines: 30,729 bytes uncompressed for a full answer, 0 for a 304. One client, 60 requests in a row: median 10.1 ms full, 7.3 ms for a 304 |

## Ready for many people at once, v0.11.0 (2026-12-12 Manila)

Local, Node 22, PostgreSQL 16, on the combined branch `improve/ready-for-many-users`:

- `npm run test:reference`: PASS
- `npm run lint`: clean · `npm run typecheck`: clean
- `npm run test:unit`: 26 files, 358 passed
- `npm run test:integration`: 22 files, 127 passed, with no pg DeprecationWarning
- `npm run build`: compiled
- Browser tests (`npm run test:e2e`) could not run locally because this machine has no Chromium; they run in GitHub CI on the pull request. See the CHANGELOG entry for the CI run.
- Load test (`scripts/load-test.mjs`, one `next start` process, local Postgres behind a 1 ms delay each way, 20 s per scenario, 0 errors): 20 people claiming in one event 8 → 22 claims/s (p95 2198 → 635 ms); 30 events × 6 readers 37 → 101 reads/s (p95 6350 → 1607 ms); Home summary 56 → 269/s (p50 3315 → 152 ms). No unit was claimed twice.
- No production data or pilot was touched in this local run.
- GitHub CI on PR #5 (run 48968151858): reference, lint, types, 358 unit, 127 integration, build and 92 browser tests passed (the first run failed 2 browser tests that still expected a manual retry after a lost reply; the test now checks the automatic retry saves once). Review screenshots are attached to that run as the `screens` artifact.
- After merge (`2762619`): main CI passed, Vercel deployment complete, production `/api/health` `ok: true`, version `2762619`, `fx.ok: true`.

## Browser-first onboarding and sample split (2026-12-03 Manila)

D71 was checked with Node 24 and a local production build. No production events, receipts, or payments were created.

| Check | Result |
| --- | --- |
| `npm run lint` and `npm run typecheck` | Passed |
| `npm run test:unit` | 271 passed |
| `npm run build` | Passed |
| Local Chromium smoke, 360px and 393px | Passed: first-use action labels, one-tap sample, exact shares after changing amount and participants, no Save or event API requests, opt-in walkthrough, browser-first invite, invite code preserved and no API writes |
| Prisma deploy against fresh loopback PostgreSQL 16.16 | All migrations applied |

## Vercel Web Analytics (2026-12-01 Manila)

D70 was prepared in a session that could not reach the npm registry, so the check chain ran in GitHub Actions CI run 46676941627 on `feature/vercel-analytics` (`0608dcd`), Node 22, PostgreSQL 16, Chromium.

| Check | Result |
| --- | --- |
| `redactAnalyticsUrl` cases, run locally with Node 22.23.5 before pushing | 8 of 8 passed |
| `npm ci` (verifies the hand-written lockfile entry and its integrity) | Passed |
| `npm run test:reference` | Passed |
| `npm run lint` | Passed |
| `npm run typecheck` | Passed |
| `npm run test:unit` | 271 passed (266 before, plus 5 in `analytics-url.test.ts`) |
| `npm run test:integration` | 94 passed |
| `npm run build` | Passed |
| `npm run test:e2e` | 89 passed |

## Quick split, balance and payments (2026-12-01 Manila)

D69 was verified with Node 22.23.5, PostgreSQL 16, and synthetic events on isolated databases. The browser profiles use Chromium with iPhone 15 and 360px mobile viewports.

| Check | Result |
| --- | --- |
| `npm run test:reference` | Passed |
| `npm run lint` | Passed |
| `npm run typecheck` | Passed |
| `npm run test:unit` | 266 passed |
| `npm run test:integration` | 94 passed |
| `npm run build` | Passed |
| `npm run test:e2e` | 89 scenarios verified across the full suite and the install retest |
| Prisma migration and schema comparison | All migrations applied and no schema difference detected |

The browser suite verified 87 scenarios in its full run. Two simulated dismissal cases were rerun after the test waited for the destination screen and isolated the synthetic install event. All 8 install checks passed in that retest. The Quick split story passed in both profiles from local preview through recovery, retry, settlement and recipient confirmation.

The automated cold first save took 6.49 seconds on the iPhone profile and 1.10 seconds at 360px. Existing-event saves with two selected people took 0.67 seconds and 0.52 seconds on the same profiles. These timings describe scripted interactions. The under-10-second repeat-use target is a separate usability check with three known participants. The recovery handoff was checked with separate browser contexts simulating installed mode.

The integration database simulated hosted API role grants. Row-level security is enabled for quick-split retry records, and the migration revoked access for the three API roles. The tests cover concurrent retries, late arrivals, exact shares, pending payment handling, and access across browser sessions.


### Production verification

Vercel marked feature commit `b3fe6e1` ready on 2026-12-01. The production health check reported `ok: true`, version `b3fe6e1`, the configured receipt scanner, and healthy ECB rates. The landing page and `/quick-split` returned 200. The anonymous Home summary returned an empty result with `Cache-Control: no-store`. The production checks did not create events or record payments. [Production site](https://ateanne.vercel.app/) · [Feature CI run](https://github.com/MrLister17/AteAnne/actions/runs/46552298450)

## Join with a code, one question at a time (2026-11-26 Manila)

Branch `claude/nice-einstein-jqrcjj` (D68). Same Linux container after a session restart (PostgreSQL 16 started again, isolated `ateanne_test`), Node 22.23.5, pre-installed Chromium, synthetic data, the fake receipt reader and fake exchange rates.

| Check | Result |
| --- | --- |
| `npm run test:reference` | PASS |
| `npm run lint` | Passed |
| `npm run typecheck` | Passed |
| `npm run test:unit` | 260 passed |
| `npm run test:integration` | 87 passed |
| `npm run build` | Passed |
| `npm run test:e2e` | 85 passed (iPhone 15 and 360px Android), 2.7 min |

The new browser test, "Join asks one question at a time…", runs at both sizes. In its first run the shared-link step failed only because the test went from `/join` to `/join#code=…` in the same tab, which is a hash change with no reload. It now loads Home first, as tapping a link in a chat would. The `hatian` and `install` shared-link joins expect to start at the name. Nothing was skipped or removed.

A dark-mode iPhone 15 capture of the three Join steps showed the code, the name and who paid on separate screens, with Join event only on the last.

## Start a split, one question at a time (2026-11-26 Manila)

Branch `claude/nice-einstein-jqrcjj` (D67). Same Linux container, Node 22.23.5, local PostgreSQL 16 (isolated `ateanne_test`), pre-installed Chromium, synthetic data, the fake receipt reader and fake exchange rates.

| Check | Result |
| --- | --- |
| `npm run test:reference` | PASS |
| `npm run lint` | Passed |
| `npm run typecheck` | Passed |
| `npm run test:unit` | 260 passed |
| `npm run test:integration` | 87 passed |
| `npm run build` | Passed |
| `npm run test:e2e` | 83 passed (iPhone 15 and 360px Android), 2.6 min |

The new browser test, "Start a split asks one question at a time…", runs at both sizes. It caught two real gaps in earlier runs, and both were fixed before this result:

- The first question didn't get the cursor, because the input appears only after the install check finishes loading. The fix was `autoFocus`.
- After tapping Back to the first question, the cursor wasn't back in the box. `goBack` now focuses it during the tap.

The 8 existing flows that start a split now tap Next between questions. Nothing was skipped or removed.

A dark-mode iPhone 15 capture of the three steps showed the progress bar (1/2/3 of 3), one question per screen, and Create event only on the last step.

## No closing periods, English-only copy (2026-11-26 Manila)

Branch `claude/nice-einstein-jqrcjj`: PR #4 (`00209c0`) plus the D66 copy sweep. Ran on Linux with Node 22.23.5, a local PostgreSQL 16 (isolated `ateanne_test`), and the pre-installed Playwright Chromium, using synthetic data, the fake receipt reader and fake exchange rates.

Before any change, the PR #4 commit passed 260 unit and 87 integration tests in this container. Final run on the committed code:

| Check | Result |
| --- | --- |
| `npm run test:reference` | PASS |
| `npm run lint` | Passed |
| `npm run typecheck` | Passed |
| `npm run test:unit` | 260 passed |
| `npm run test:integration` | 87 passed in 15 files |
| `npm run build` | Passed |
| `npm run test:e2e` | 81 passed (iPhone 15 and 360px Android), 2.6 min |

Assertions updated for the new wording: 1 unit, 5 integration and 31 browser assertions. They are the same checks with new text, and none were removed or skipped. One earlier full browser run, made before two People-tab lines were shortened, also passed 81/81.

A dark-mode iPhone 15 screenshot of first-visit Home showed "Split the bill by what each person had", "Start a split", and "Money moves outside the app, with no bank logins or payment processing", with no Tagalog and no closing periods.

## English copy and UX patch (2026-11-25 Manila)

Verified the patch on Windows with Node 22.23.5 and isolated PostgreSQL 18.4. The branch started from GitHub `main` at `bf3deb5`. The changelog entry came from the handoff copy and was added alongside the organizer confirmation entry.

| Check | Result |
| --- | --- |
| `npm run lint` | Passed |
| `npm run typecheck` | Passed |
| `npm run test:unit` | Passed, 260 tests in 12 files |
| `npm run test:integration` | Passed, 87 tests in 15 files |
| `npm run build` | Passed |
| `npm run test:e2e` | Passed, 81 tests across iPhone 15 and 360px Android Chromium profiles |

The browser run used the standard suites with a local config on port 54620, synthetic data, the demo receipt reader, and fixture exchange rates. It covered opening the guest form from Home as organizer or admin, closing guest entry after cancellation, acknowledging a copied recovery key, and the existing organizer confirmation flow.

The first PR CI run failed the unit assertion that reminds people who paid nothing to finish receipt entry. The revised copy restores that instruction and points to Home. Lint, type checking, and all 260 unit tests passed locally after the correction.

## Organizer confirmation (2026-11-25 Manila)

Verified on Windows with Node 22.23.5 and isolated PostgreSQL 18.4 databases. The Python reference check, lint, type check, 260 unit tests, 87 integration tests, and production build passed. The new Playwright flow passed on iPhone 15 and 360px Android emulation. It covers closing the review, rejecting use in guest mode, and freezing the confirmed split with the expected centavo totals.

## Production cash smoke test for v0.10.0 (2026-11-23, 10:55–10:56 UTC)

This closes the one gap in the v0.10.0 release record: the earlier production smoke test saved no payment. This run saved, confirmed and returned a real (synthetic) cash payment on production. No code changed.

- **Production version:** `main` `77adccc`. Its CI run [44769011657](https://github.com/MrLister17/AteAnne/actions/runs/44769011657) passed.
- **Health JSON before the run:** `{"ok":true,"version":"77adccc","receiptScan":"groq","fx":{"source":"ecb","today":"2026-11-23","latest":{"day":"2026-11-23","effectiveDate":"2026-11-20"},"ok":true}}`.
- **How it ran:** a Playwright script over HTTPS with two separate browser contexts, so two separate signed-in sessions ("Smoke A", organizer, and "Smoke B"), at iPhone 15 emulation. First the same script passed against a local production build (`next start`, isolated PostgreSQL, `FX_RATES_FAKE=1`). A first local attempt failed only because the script read the balance banner while it still said "Loading your event…". The fix was to wait for it.
- **Event:** THB event **"SMOKE TEST"**, id `cmwt5gtte000208jx4g6yx22l`.

| Step | What happened in production |
| --- | --- |
| Create and join | A created the THB event, and B joined with the join code. |
| One receipt, both claim | A paid THB 1,000.00: A's item THB 400.00, B's item THB 600.00. Both claimed. B's balance was `remaining -60000` (owes THB 600.00), and the event stayed in Add & claim. |
| B records cash (real form) | The Record a payment sheet showed "Once Smoke A confirms: Credit THB 400.00". After submitting and reloading: "THB 1,000.00 to Smoke A · Awaiting confirmation". |
| A confirms (Next card) | The prompt was "Did THB 1,000.00 from Smoke B arrive?". After **Confirm received** and a reload, A saw "Received THB 1,000.00 from Smoke B". |
| B sees credit | Server: B `expenseNet -60000`, `paymentNet 100000`, `remaining 40000`, `credit 40000`; A `remaining -40000`. B's screen after reload: **Credit +THB 400.00** "You paid ahead…", and "Paid THB 1,000.00 to Smoke A". 0 px sideways scroll. |
| Money goes back | A recorded THB 1,000.00 to B (API), and B confirmed it. Both reports were `VERIFIED`. B was back to `remaining -60000`, `credit 0`, and both cash nets were zero. |
| Cancel | A cancelled the event: 200, `cancelled: true`. |
| Delete (expected refusal) | DELETE answered **409 `payments_reported`**. |

- **Result: PASS.** No rows were deleted, and no SQL was run against production.
- **The event stays.** Events with payments can't be deleted (by design), so "SMOKE TEST" remains, cancelled, until the 30-day retention purge (about 2026-12-23).
- **Observation for a person (not a failure):** with credit, the header shows "+THB 400.00 · to receive · est." while the balance card says "Credit". Both are correct numbers. Whether the header should also say "Credit" is a wording choice.
- **Not verified:** a real iPhone, Safari or WebKit (Chromium emulation only), and a production backup. The migration already ran on 2026-11-20 without one, at the owner's earlier request.

## Hatian name update (2026-11-20 UTC)

On the rename branch, the Python reference check, lint, type checking, 260 unit tests, 84 PostgreSQL integration tests, production build, and 77 browser tests all passed. The browser suite used synthetic data and the configured fixture receipt reader. Both GitHub Actions checks on [PR #2](https://github.com/MrLister17/AteAnne/pull/2) passed.

Production served version `87c6e4a` with receipt scanning configured for Groq, and the public manifest returned `short_name: Hatian`.

## v0.10.0 — running event payments and credit (D64, 2026-11-20 Manila)

Branch `claude/admiring-albattani-yinlr3`. It holds v0.9.1 (PR #1 plus the `backup.sh` fix) and then D64, built from `docs/running-event-payments.md`. Local Linux run: Node 22.23.5, PostgreSQL 16 (isolated `ateanne_test`), pre-installed Chromium, fake exchange rates (`FX_RATES_FAKE=1`). Synthetic data only.

| Command | Actual result |
| --- | --- |
| `npm run test:reference` | PASS, no fixture diff |
| `npm run lint` | Passed |
| `npm run typecheck` | Passed |
| `npm run test:unit` | **12 files, 260 passed** (+2 in `next-action.test.ts`) |
| `npm run test:integration` | **14 files, 84 passed** (+10 in `cash-payments.test.ts`) |
| `npm run build` | Passed |
| `npm run test:e2e` | **77 passed in one full run (2.3 min)**, iPhone 15 + 360px (+2: `cash-payments.spec.ts` in both projects) |

The table is from the final run. The same chain also passed once before the last change, which loads cash reversals and disputes only when an event has cash reports.

### What the new tests check

**Integration (`cash-payments.test.ts`, real PostgreSQL):**
- **The spec's example.** THB 2,000.00 against THB 1,734.48 owed gives Sam THB 265.52 credit. Maya's receivable drops THB 2,000.00, to 4,353.56. A later THB 100.00 share paid by Tess drops the credit to 165.52. Σ balances = 0.
- **Permissions and early cash.** An unrelated member can't confirm. Cash before any receipt counts too.
- **Freeze and correction.** A pending report holds the freeze, and confirming it freezes in the same step. The cash is carried once (with `source: "cash"` and its report ID), still once after a correction and a re-freeze, and the residual plan is Tess → Maya 4,353.56 and Tess → Sam 265.52.
- **Idempotency.** A retry with the same key works after the auto-freeze; a reused key with other input conflicts.
- **Disputes.** "Didn't arrive" leads to an agreed re-record (a different amount is refused), or to "no money" with no effect.
- **Undo and refunds.** Undo once with a reason; a refund is recorded as a payment the other way. The CSV gets `cash_payment` rows.
- **Other currencies.** THB cash in a PHP event: a wrong rate date gives `rate_changed`, a wrong credit says "counts as PHP 1,625.00", JPY is not accepted, and the correct report stores rate 1.625.
- **Lifecycle locks.** Delete and currency change are locked, and payment parties can't be removed. Cancelling waits until every handoff is decided and the cash nets are back to zero.
- **During Pay.** Cash above a frozen transfer pauses edge payments, other cash, Done and correction. Confirming it supersedes the statement with identical receipt facts and shares and plans the residual transfers. The old transfer answers "plan changed", and Done is reached after the residual transfers are paid.
- **Pay-phase guards and undo.** Cash waits while an edge report is pending. Undoing a confirmation re-plans again (`cash_reversed`).

**E2E (`cash-payments.spec.ts`, three signed-in browsers):**
- **Before any receipt.** Sam records THB 2,000.00 to Maya. The form shows "Once Maya confirms: Credit THB 2,000.00", then "Awaiting confirmation".
- **Confirmation.** Maya's Next card asks "Did THB 2,000.00 from Sam arrive?" She taps **Confirm received** and sees "Received THB 2,000.00 from Sam".
- **Credit.** After the dinner and claims, Sam's banner shows **Credit +THB 265.52** and "Paid THB 2,000.00 to Maya".
- **After the freeze.** Sam sees "Tess pays you THB 265.52". Tess records THB 5,000.00 to Maya and Maya sees the pause notice. She confirms, the plan updates, and she sees "Pay Sam THB 265.52" and "Pay Tess THB 380.92".
- **Layout.** No sideways scroll.
- **Screenshots:** `test-results/screens/d64-*.png`.

### Measurements (`scripts/measure-db.ts`, synthetic peso event, no cash reports)

| Operation | SQL statements v0.9.0 → v0.10.0 | Max pool connections |
| --- | --- | --- |
| Open event (step 1) | 17 → 18 | 3 → 3 |
| Save claims (step 1) | 57 → 60 | 3 → 3 |
| Open event (step 2) | 17 → 18 | 3 → 3 |
| Report a payment | 24 → 25 | 1 → 1 |
| Confirm a payment | 22 → 23 | 1 → 1 |

Each event load now reads its cash reports: one extra indexed query. Reversals and disputes are read only when cash reports exist. A first version loaded them always (+3 per load) and was changed before release.

### Release

- **CI.** Branch run [44757925185](https://github.com/MrLister17/AteAnne/actions/runs/44757925185) and `main` run [44758989579](https://github.com/MrLister17/AteAnne/actions/runs/44758989579) both passed on `77e083a`. Before that, v0.9.1 CI on `main` ([44754651696](https://github.com/MrLister17/AteAnne/actions/runs/44754651696)) passed on `941134f`.
- **Merge.** `main` was fast-forwarded `941134f → 77e083a` on the owner's instruction. There was no database backup, at the owner's request.
- **Production health** at 15:02:26 UTC returned `{"ok":true,"version":"77e083a",…,"fx":{…,"ok":true}}`. The event loads below read the new `CashReport` table, so the migration ran.
- **Production smoke test** (Playwright, iPhone 15, organizer in light mode, member in dark mode, synthetic THB event **"D64 smoke (synthetic)"**). No payment was saved, because a saved cash report locks deletion.
  - **New view data:** the event view returned `cash: {"reports":[],"paused":false}` and the member's `balances` entry.
  - **Route checks:** a cash payment to yourself was refused with **400 `self_payment`**, and verifying an unknown payment returned **404**.
  - **Screens:** the Payments card showed "Handed someone money already? … Record payment". The Record a payment sheet with THB 2,000 showed "Once Maya confirms: Credit THB 2,000.00". There was 0 px sideways overflow.
  - **Cleanup:** the event was deleted (DELETE 200, then GET 404).
- **Covered only by local tests:** saving, confirming, disputing and re-planning cash. The integration and browser tests above cover them.

### Not verified

- **Real iPhones and relatives.**
- **A production backup.** The owner chose to release without one. The migration only creates tables.

## Compact event screens (2026-11-20 Manila)

Local checks used Node 22.23.5, isolated PostgreSQL 16, and synthetic event data. The running event payments document is an implementation proposal.

| Check | Result |
| --- | --- |
| Reference calculations | Passed |
| ESLint, TypeScript and production build | Passed |
| Vitest | 258 unit and 74 integration tests passed |
| Playwright | 75 passed across iPhone 15 and Android 360 px emulation before the final narrow-layout adjustment |
| Narrow Pay layout | Production rebuild and 8 targeted browser tests passed after the adjustment. A separate 320 px check in light and dark covered keyboard disclosures, long names, large amounts, nested chevrons and horizontal overflow. |

The browser suite checked tap-to-expand balance details and payment history, mixed currencies, receipt claims and corrections.

## Sprint S10 — mixed currencies, rate of the day bought (v0.9.0, 2026-11-19 Manila)

Branch `claude/admiring-albattani-yinlr3` from `main` `bb1993f` (v0.8.0). The owner approved every S10 decision (D58–D62). Local Linux run: Node 22.23.5, PostgreSQL 16 (local cluster, isolated `ateanne_test`), pre-installed Playwright Chromium. Synthetic data only; exchange rates come from the fake provider (`FX_RATES_FAKE=1`: PHP 65 / THB 40 per euro, so 1 THB = 1.625 PHP). Before any change, the v0.8.0 baseline passed 240 unit and 64 integration tests in this container.

| Command | Actual result |
| --- | --- |
| `npm run test:reference` | PASS, no fixture diff |
| `npm run lint` | Passed (exit 0) |
| `npm run typecheck` | Passed |
| `npm run test:unit` | **12 files, 258 passed** (+18 in `currency.test.ts`) |
| `npm run test:integration` | **13 files, 74 passed** (+10 in `currency.test.ts`; `corrections.test.ts` export key renamed `amountPhp` → `amount`) |
| `npm run build` | Passed |
| `npm run test:e2e` | **75 passed in one full run (2.2 min)**, iPhone 15 + 360px (+4: `currency.spec.ts` in both projects) |

The table above is from the final run on the release commit; the same chain had also passed once before the last two changes (peso-only events skip rate queries; the currency list left the payload).

### Measurements (`npx tsx scripts/measure-db.ts`, local, synthetic peso event: 10 people, 10 receipts × 8 lines)

| Operation | SQL statements v0.8.0 → v0.9.0 | Max pool connections | JSON bytes v0.8.0 → v0.9.0 |
| --- | --- | --- | --- |
| Open event (step 1, member) | 17 → 17 | 3 → 3 | 113,040 → 118,229 |
| Save claims (step 1) | 57 → 57 | 3 → 3 | — |
| Open event (step 2, organizer) | 17 → 17 | 3 → 3 | 166,400 → 176,205 |
| Report a payment | 24 → 24 | 1 → 1 | — |
| Confirm a payment | 22 → 22 | 1 → 1 | — |

Peso-only events run no rate queries and no rate fetches: the statement counts are unchanged, and an integration test checks that the fake provider isn't called. The JSON grows by about 5–10 KB, from the new per-receipt fields (`currency`, `purchasedOn`, `rate`, `settlePayable`) and the per-receipt `settleShares`.

### What the new tests check

- **Unit (`currency.test.ts`):**
  - formatting and parsing for two-decimal and zero-decimal currencies; the existing `PHP 495.00` format is unchanged
  - Manila days
  - exact decimals, with float input refused
  - 8-significant-digit half-up rounding
  - the plan's numbers: THB 1,397.00 → PHP 2,270.13; shares 1,135.07 / 1,135.06; Ana pays Mark PHP 835.06
  - yen conversion
  - stale and missing rates refused
  - `ReceiptConverter`: no rate gives exactly the old result, and money is conserved over 600 generated receipts and 4 rates
  - `ForeignPayment`: THB 512.31 clears PHP 835.06; partial payments; more than the full amount refused; snap to capacity; never above capacity for tiny, normal and yen rates
- **Integration (`currency.test.ts`, real PostgreSQL):**
  - a mixed ₱/฿ event freezes with policy v3, and the facts carry currency, day, rate 1.625 and converted shares
  - a purchase date in the future is refused
  - a missing rate never guesses: the freeze blocker says "Waiting for the … THB exchange rate", and the daily job freezes the bill once the rate is back
  - peso-only events fetch no rates
  - paying in baht: wrong rate day → `rate_changed`; wrong credit → "counts as PHP 835.06"; too much → "At most THB 512.31"; replay is idempotent; the receiver sees `paid`; confirm settles it; CSV/JSON currency columns
  - a ฿ + ₱ mix settles to zero
  - accepted currencies are enforced; with no rate, other currencies are refused while paying in the settle-up currency still works
  - a replacement reuses the original rate
  - settle-up currency rules: organizer only, Add & claim only, after a correction allowed, refused once a payment was reported
  - creating an event in THB
- **E2E (`currency.spec.ts`, both phone sizes):**
  - Mark types *Breakfast* in THB bought yesterday; the list shows THB 1,397.00 and PHP 2,270.13; the receipt shows "Counts as PHP 2,270.13 · 1 THB = 1.625 PHP"
  - after the freeze, Ana's Home shows PHP 835.06; **Show totals in → ฿ THB** shows "≈ −THB 513.88" with PHP 835.06 underneath, in both the banner and the header, and the choice survives a reload
  - Pay in **Thai baht** → "Send THB 513.88" → the sheet shows "Counts as PHP 835.06" → **I sent THB 513.88**
  - Mark sees **Did THB 513.88 from Ana arrive? · Counts as PHP 835.06 · 1 THB = 1.625 PHP** → **Yes, I got it** → "PHP 835.06 received"
  - no sideways scroll
  - a peso-only event shows no currency switch
- **Unchanged:** every v0.8.0 browser test passes unchanged, so peso events look and behave as before.

Screenshots (local, ignored folder): `test-results/screens/s10-editor-*.png`, `s10-home-baht-*.png`, `s10-pay-in-baht-*.png`, `s10-receive-baht-*.png`.

### Not verified locally

- **The live ECB fetch.** This container's proxy refuses `api.frankfurter.dev` (403 on CONNECT). It was verified on production instead; see Release below.
- **A real iPhone and real relatives.**

### Release

- **Branch CI.** GitHub CI run [44482869560](https://github.com/MrLister17/AteAnne/actions/runs/44482869560) on `b040a74`: every step passed (reference, lint, typecheck, unit, integration, build, Playwright install, E2E).
- **Merge.** `main` was fast-forwarded `bb1993f → b040a74` on the owner's instruction ("approved everything then merge and deploy"). CI on `main`: run [44483504305](https://github.com/MrLister17/AteAnne/actions/runs/44483504305) passed on `b040a74`.
- **Production health** at 07:57:51 UTC returned `{"ok":true,"version":"b040a74","receiptScan":"groq","fx":{"source":"ecb","today":"2026-11-19","latest":{"day":"2026-11-19","effectiveDate":"2026-11-18"},"ok":true}}`.
  - **The live ECB fetch works:** today's ECB rate wasn't published yet in Manila, so the 18 Nov publication was used.
  - **The migration ran:** health reads the new `ExchangeRate` table.
- **Production smoke test** (Playwright, iPhone 15 emulation, organizer in light mode, member in dark mode, synthetic event **"S10 smoke (synthetic)"**):
  - **Breakfast receipt:** THB 1,397.00 bought 2026-11-18 got the real ECB rate (PHP 69.832 and THB 37.264 per euro), giving **1 THB = 1.8739802 PHP** (`source: "ecb"`).
  - **Converted total:** `settlePayable` 261795, i.e. **PHP 2,617.95**. Checked by hand: 1,397 × 1.8739802 = 2,617.950…
  - **Freeze:** after both claimed and Everyone's here, the bill froze with policy `ateanne-allocation-v3`. The facts hold the same rate and converted shares 130898 / 130897, and the transfer is **PHP 1,008.97**.
  - **Mark's receipt row:** "THB 1,397.00 · PHP 2,617.95".
  - **Ana's Home with Show totals in → THB:** "≈ −THB 538.41 · PHP 1,008.97".
  - **Ana's Pay → Pay in Thai baht:** "At today's rate: 1 THB = 1.8739802 PHP (ECB, 18 Nov) · Send THB 538.41".
  - **Layout:** 0 px sideways overflow.
  - **Cleanup:** the synthetic event was deleted (DELETE 200, then GET 404).
  - **Not exercised in production:** no payment report, transfer or scanner call was made. Paying in baht is covered by the local integration and browser tests.
- **Not verified:** the Vercel deployment ID (the release is identified by the health `version`), a real iPhone, and relatives' usability.

## Sprint S9 — Claim → Pay → Done, lighter storage (v0.8.0, 2026-11-19 Manila)

Branch `claude/stoic-mendel-qflc6n` from `main` `720e6f7` (v0.7.1). Owner approved the S9 plan with every recommended decision (D53–D57). Local Linux run: Node 22.23.5, PostgreSQL 16.15 (local cluster, isolated `ateanne_test`), pre-installed Playwright Chromium. Synthetic data only. Before any change, the v0.7.1 baseline also passed lint, typecheck, 92 unit and 49 integration tests in this container.

| Command | Actual result |
| --- | --- |
| `npm run test:reference` | PASS, no fixture diff |
| `npm run lint` | Passed |
| `npm run typecheck` | Passed |
| `npm run test:unit` | **11 files, 240 passed** (92 before; +148 in `next-action.test.ts`, of which 128 are the "never an empty wait" matrix; `reminders.test.ts` rebuilt) |
| `npm run test:integration` | **12 files, 64 passed** (new: `payments-flow`, `rate-limits`, `database-security`; image tests rewritten) |
| `npm run build` | Passed |
| `npm run test:e2e` | **71 passed in one full run (2.1 min)**, iPhone 15 + 360px (new: `next-step.spec.ts`, `feedback.spec.ts`, both projects) |

**Regression proof for D57:** with `ReceiptService`, `PaymentService`, `RateLimiter` and `HttpError` temporarily restored to v0.7.1, the new one-connection test failed with `Error: timeout exceeded when trying to connect`; with the S9 code it passes.

### S9.4a measurements (local, synthetic; production not yet measured)

`npx tsx scripts/measure-db.ts`: 10 people, 10 receipts × 8 lines, 9 transfers, 9 payment reports. Times are one local run each and vary by a few ms between runs; statement and connection counts are exact.

| Operation | SQL statements before → after | Max pool connections at once before → after | JSON bytes before → after |
| --- | --- | --- | --- |
| Open event (step 1, member) | 17 → 17 | 3 → 3 | 112,190 → 113,040 (+`next`/`group`) |
| Save claims (step 1)¹ | 57 → 57 | 3 → 3 | — |
| Open event (step 2, organizer) | 17 → 17 | 3 → 3 | 164,542 → 166,400 |
| Report a payment | 24 → 24 | **2 → 1** | — |
| Confirm a payment | 22 → 22 | 1 → 1 | — |

¹ The measured step also opens the event first (to read versions); Prisma loads its relations in parallel, which is where the 3 connections come from. The write itself no longer takes a second connection.

Polling from one open phone (`next start` build, 120 s visible, then one "return to the app"): **before 8 GETs + 2 on return; after 8 GETs + 1 on return.** On a Done event the new `feedback.spec.ts` sees **0** GETs in 60 s. Event payload size and query count per poll are unchanged: lighter polling (ETag/304, lazy Activity) is follow-up F2, pending production numbers.

Production read-only SQL (storage by image type, table sizes, scans, busiest statements, connections, RLS/grants) is in `runbooks.md`; **not run yet** (needs the owner's Supabase access).

### What the new tests check

- `next-step.spec.ts`: after "2 of 2 confirmed", Ana sees **Did you pay for anything else?** with exactly one primary button in view at 360×640, the share once, lines behind **See items**; then **You're done for now · Waiting for Mark to tap Everyone's here.**; Mark sees **Is everyone here?**; Everyone's here freezes the bill (**Bill frozen. Time to pay.**); **How should Ana pay you?** → details; **Pay Mark PHP 698.50** with the dot on Pay; a ₱400 partial (**Sent PHP 400.00 · Waiting for Mark**, **PHP 298.50 left**); Mark's card updates by itself to **Did PHP 400.00 from Ana arrive?**; **Yes, I got it**; **Mark got PHP 400.00 so far.**; **It didn't arrive** asks why in a sheet and leads to **Sort this out with Ana**.
- `feedback.spec.ts`: "Saving…" while a save is held, one request for a double tap, **Couldn't save. Try again.** beside the button with picks kept, retry succeeds; Reduce Motion shows a static "…" and no running animations; first-load skeleton text, **Try again** after 10 s and after a 500 (not "isn't a member"); failed manual refresh shows **Couldn't refresh** and the stale line; one GET on return; none once Done.
- Integration: confirmation-only payments with exact centavos (partial, dispute, record again, done gate); receipt photo upload → 410 with zero new `Asset`/`AssetBlob` rows; legacy photo readable by members, 404 for others, removable, purged at 30 days; RLS on every table; limits ON: one-connection pool works, 31st save → 429 "Try again in 1 minute", 21 wrong codes → 429 and **no** new `Actor`/`Session` rows, wrong recovery key creates nothing, `Retry-After` header.

Screenshots (local, ignored folder): `test-results/screens/s9-*.png`, `30-home-organizer.png`, `31-home-member.png`.

### Release

- GitHub CI run [44452776502](https://github.com/MrLister17/AteAnne/actions/runs/44452776502) on `1557289`: every step passed (reference, lint, typecheck, unit, integration, build, Playwright install, E2E).
- `main` fast-forwarded `720e6f7 → 1557289` with the owner's approval. Production `GET /api/health` at 03:48:24 UTC: `{"ok":true,"version":"1557289","receiptScan":"groq"}`, `Cache-Control: no-store`.
- Production smoke (Playwright, iPhone 15 emulation, organizer light + member dark, synthetic event **"S9 smoke (synthetic)"**):
  - receipt photo upload → **410 `receipt_photos_off`**
  - Ana's Claim: `Your share PHP 698.50`, `Everyone confirmed (2 of 2)`, Next card **Did you pay for anything else?**
  - after **I'm done adding receipts**: **You're done for now · Waiting for Mark to tap Everyone's here.**
  - Mark: **Is everyone here? · Nobody can join after this. · Everyone's here · Invite more people**; tapping it froze the bill (Step 2 of 3 · Pay); Mark's card **How should Ana pay you?**
  - Ana's Home: **Pay Mark PHP 698.50 · Ask Mark how to pay. · Pay Mark**
  - horizontal overflow 0 px; event API `Cache-Control: private, no-store, max-age=0`
  - synthetic event deleted (DELETE 200, then GET 404). No payment reports, transfers or scanner calls were made.
- Not verified: the Vercel deployment ID (this session's Vercel API credential was rejected as invalid; the release is identified by the health version), a real iPhone (press feel, Safari, Reduce Motion), relatives' usability, and production database numbers (SQL in `runbooks.md`, not yet run).

---

## Sprint S8 — People progressive disclosure (v0.7.1, 2026-11-19 Manila)

Branch: `feature/people-screen`, integrating latest `main` commit `42da456` (v0.7.0). User requested less information overload with visible, familiar destinations. The People change itself affects only UI/shared sheet behavior, tests, version and documentation; upstream v0.7.0 workflow changes are preserved; no schema or financial service changes.

| Command | Actual result |
| --- | --- |
| `npm run test:reference` | PASS, no fixture diff |
| `npm run lint` | Passed |
| `npm run typecheck` | Passed |
| `npm run test:unit` | **10 files,92 passed** |
| `npm run test:integration` | **9 files,49 passed**, PostgreSQL16 |
| `npm run build` | Passed |
| `npm run test:e2e` | **61 passed in one full run (2.3min)** |

New browser checks exercise the compact default roster, person/profile/settings/download/help/activity paths, role gates, Back/Close/Escape and focus restoration,44px targets, long names, late recovery responses, and light/dark screenshots on iPhone emulation and360px. Existing guest/recovery/equal-split and Home workflow tests pass with the newer3-step flow. No real phone or human usability study is claimed.

Initial pre-merge testing found a long unbroken name could overflow notices; both normal and quiet notices now wrap words. Older exact “No phone” selectors were updated for the compact status line; the new touch-size check allows0.01px for browser subpixel representation of a44px target. The corrected full combined run passed all61 cases. Before integration the earlier candidate’s87/47/57 results were superseded by this92/49/61 verification; upstream v0.7.0 was preserved.

GitHub source CI [44420961707](https://github.com/MrLister17/AteAnne/actions/runs/44420961707) passed on `7b1d8a5de36c5bc0cb38c10933ac22ab7bd065e1`. Main merge `b7d317f6ea66e3a9cd8e8c6df01020f49df9ceab` has exactly the same tested tree. No schema/server/domain changes were introduced by People relative to `42da456`.

**Production:** `dpl_BiDM3F9WgMac7WdX3uDextQiu7SE` READY at https://ateanne.vercel.app. Health HTTP200: `{"ok":true,"version":"b7d317f","receiptScan":"groq"}`, `Cache-Control:no-store`. Live Playwright smoke passed compact default (no exposed key/cancel/guest controls), person/profile detail and downloads/settings/help/activity sheets, with no horizontal overflow in a dark phone viewport. Screenshot: `/workspace/scratch/people-production-dark.png`. Synthetic event deleted; no payment reports, transfers or scanner calls created. Runtime scan returned the known pg concurrent-query deprecation warning on stderr; no application exception was returned.

Local review screenshots are under `test-results/screens/people-*.png` (copied outside the ignored test folder to `/workspace/scratch/people-previews/`). Real iPhone OS behavior, real relatives’ usability and next-day production cron close are unverified.

---


## v0.7.0 "Fewer waits" (2026-11-18, commit `50cec76`, merged into `main` on owner instruction)

Rules and UI changed (D49–D51): Add & claim in one step, payer's own receipt auto-confirms funding, "Everyone's here", automatic freeze with no approval round, corrections back to Add & claim with a manual re-freeze, paid events closed by the daily job a day after their last payment activity, tabs per step. No migration. Local Linux run: Node 22.23.5, PostgreSQL 16.15 (isolated `ateanne_test`), pre-installed Playwright Chromium. Synthetic data only.

| Command | Actual result |
| --- | --- |
| `npm run test:reference` | PASS (no fixture diff) |
| `npm run lint` | Passed, exit 0 |
| `npm run typecheck` | Passed |
| `npm run test:unit` | **10 files, 92 tests passed** |
| `npm run test:integration` | **9 files, 49 tests passed** on real PostgreSQL |
| `npm run build` | Passed, production build |
| `npm run test:e2e` | **51 passed** in one full run (59.3 s), 0 failed, 0 flaky |

What the new or rewritten tests prove:

**Unit**
- `AutoAdvance` freezes only when the roster is closed, everyone is done and the event isn't cancelled.
- It never re-freezes after a correction.
- It closes a paid event only 24 h after the last payment activity.
- `stepOf` maps the old phases into 3 steps.
- The new transitions are guarded.
- Reminders never ask anyone to approve.

**Integration**
- `workflow`:
  - The reference event (Mark +800, Juan +200, Paolo −1,000) gives **identical nets and transfers** with claims made while receipts are still being collected.
  - The payer's own receipt is auto-confirmed; one entered by someone else is not.
  - Only the organizer can lock.
  - The bill freezes on the last entry tick, with the app (null actor) recorded as the actor.
  - A correction waits for a manual re-freeze.
  - Full settlement is followed by the event closing a day later.
- `corrections`: a lock with everyone done freezes at once. Statements, payments, return transfers and the export are preserved across two correction rounds.
- `guests`: the last guest claim (made by a manager) freezes the bill; the audit has no `onBehalfOf`.
- `equal-receipt`: shares stay 33.34/33.33/33.33 after the freeze.
- New `auto-advance`:
  - A receipt edit makes claims stale and holds the freeze.
  - A cancelled event never freezes.
  - A reversal restarts the close clock.
  - `cleanup.run` reports `closedEvents: 1`.

**E2E**
- `hatian`, three phones, same amounts as before (+706 / −495 / −211):
  - claims happen before "Everyone's here"
  - the bill freezes on that tap
  - Pay has no Claim tab and no approval button
  - "Close it now" appears only when everyone is paid
- `corrections`: back to "Step 1 of 3 · Add & claim", then "Freeze the corrected bill", with payment history shown in Pay.
- `equal-receipt`: "You confirmed your share" replaces the Confirm button.
- `home`:
  - section order
  - only step-1 tabs
  - no estimate before everyone has answered
  - ≥44 px targets and no sideways scroll at both widths

The known `pg` concurrent-query deprecation warning appeared on stderr during integration and E2E; nothing failed because of it.

Not verified: real iPhone Safari; the live Vercel deployment and the production daily cron closing a real event (this container cannot reach the site); real groups using the new flow.

---

## v0.6.1 "Simpler Home" (2026-11-18, branch `claude/bold-mayer-xb2jcw`, fast-forwarded into `main` with owner approval)

UI-only change (D48): the start screen and the event Home tab were reordered and decluttered. No server, domain, route, migration or money code changed. Local Linux run: Node 22.23.5, PostgreSQL 16.15 (local cluster, isolated `ateanne_test` database), pre-installed Playwright Chromium. Synthetic data only.

| Command | Actual result |
| --- | --- |
| `npm run test:reference` | PASS (reconciliation, allocations, conservation, transfers, reports, rounding) |
| `npm run lint` | Passed, exit 0 |
| `npm run typecheck` | Passed (Prisma generate + `tsc --noEmit`) |
| `npm run test:unit` | **10 files, 87 tests passed** |
| `npm run test:integration` | **8 files, 47 tests passed** on real PostgreSQL |
| `npm run build` | Passed, production build |
| `npm run test:e2e` | **51 passed** in one full run (1.1 min): the 47 existing scenarios plus 4 new ones (`home.spec.ts` × iPhone 15 and 360px) |

What the new and changed browser tests prove:
- **`home.spec.ts` (new):**
  - Organizer Home reads *Your to-do* → *Next step* → *Invite people*.
  - The "I’ve entered every receipt I paid" tick is visible without scrolling, for the organizer and for a member.
  - *New code* / *Close joining* are hidden until *More join options* is tapped.
  - The auto-delete date sits at the bottom.
  - A member sees "Waiting on" and "Mark, the organizer, moves everyone on…", with no organizer buttons or join code.
  - Start screen, first visit: the walkthrough is inside *How it works* and the recovery-key link appears exactly once, on screen.
  - Start screen, returning: *Your events* is above *Start a hatian* and *How it works* is folded but opens with one tap.
  - Every Home and start-screen check also confirms no sideways scroll and that visible buttons, links and disclosure rows are at least 44px tall.
- **`corrections.spec.ts` (updated):** *Correct the bill* is hidden until *Something wrong with the bill?* is opened, and *Back to claims* is reached through *Need to fix something? Go back a step*. The full correction flow then passes as before.
- All other specs (`hatian`, `guests`, `reminders`, `equal-receipt`, `install`, `tutorial`, `layout`, `recovery`, `scan`) passed unchanged; button labels were kept on purpose.

Before/after screenshots were taken by driving both the previous build (`515a9d7`) and this one through identical synthetic steps on a local database.

The known `pg` concurrent-query deprecation warning appeared on stderr during integration and E2E runs; nothing failed because of it. The `package.json` version bump to 0.6.1 and the doc edits were made after this run; no application code changed after it.

Not verified: real iPhone Safari, and whether real relatives find the moved controls (*Go back a step*, *Correct the bill*, *More join options*) without help. That needs a person.

---

## Authorized production release (2026-11-18)

- Source commit: `8a24cc06cecad6031808b1a5440f7f1dacd69f34`, fast-forwarded into `main` after owner approval.
- GitHub CI: [44328507489](https://github.com/MrLister17/AteAnne/actions/runs/44328507489), **success** on all steps: reference, lint, types, unit, real PostgreSQL integration, production build, **47 E2E tests in one full run**.
- Vercel production deployment `dpl_DKFndt2NyoP1C3pmRzi73dhwRNQL`: **READY**, https://ateanne.vercel.app. Health HTTP 200: `{"ok":true,"version":"8a24cc0","receiptScan":"groq"}`; response `Cache-Control: no-store`.
- Supabase read-only verification: new column boolean/NOT NULL/default false; Prisma migration `20261118150000_equal_receipt_split` finished `2026-11-18T14:53:08.996817Z`, no rollback.
- Live synthetic API smoke: **PASS** for create/join, persisted equal policy and exact 51/50 centavo split, approval/freeze allocation-v2, reasoned correction keeping old statement, organizer replacement access preserving member identity, old browser denied and signed-out browser denied. Event deleted afterward. **No payment reports or real transfers created**; post-report/return-transfer accounting was verified by automated isolated tests.
- Smoke harness adjustments: Node client required the inherited network proxy; a signed-out browser correctly returns 401 (not the initially expected 404). Corrected harness then passed. These were test-harness issues, not production app changes.
- Post-smoke deployment runtime scan returned one known `pg` concurrent-query deprecation warning on stderr (Vercel labels stderr as error); no application exception was returned. All smoke requests had expected status codes. No claim of continuous monitoring, backup verification or real iPhone OS installation.

---

## Sprint S7 / v0.6.0 (2026-11-18, local `feature/pilot-improvements`)

Base checked: remote `main` commit `2a3a8db`. This section records the local implementation checks before the subsequently authorized release above. Local Linux runtime: Node 22.23.5, PostgreSQL 16.16 via Docker Compose, Playwright Chromium 153. Only synthetic development/test data; no production services or provider calls.

| Command | Actual result |
| --- | --- |
| `npm run test:reference` | Passed (Python reference fixtures; no fixture diff) |
| `npm run lint` | Passed, exit 0 |
| `npm run typecheck` | Passed, Prisma generation + TypeScript |
| `npm run test:unit` | **10 files, 87 tests passed** |
| `npm run test:integration` | **8 files, 47 tests passed** on real PostgreSQL |
| `npm run build` | Passed, production build |
| `npm run test:e2e` | **47 distinct scenarios verified**: full run 45 passed / 2 reminder assertion failures; corrected case-sensitive expected text and reran `tests/e2e/reminders.spec.ts`: **2/2 passed** |

Full story under test: mobile install guidance → create/join → receipt policy/own acceptance → server recomputation → review/freeze → payment report/receiver confirmation → correction/fresh approvals/return transfer, alongside organizer reissue → new browser recovery → stable identity/old browser revocation, and manual reminder preview/copy. Existing lifecycle/security tests are retained. New E2E flows ran both iPhone emulation and 360px Android width.

Independent review checked conservation and authority; fixed the big-text and header corrected balances and clarified settlement captions. An initial browser run found exact tab-name selectors did not allow the existing “needs your attention” accessible suffix; these were corrected. The subsequent full run passed correction/equal/recovery/install workflows on both widths; only a reminder test’s expected text capitalization failed, then both reminder reruns passed. The expanded repeated-correction/reversal integration scenario was rerun separately and passed after the full PostgreSQL suite. No application code changed after the successful final build. Snapshots now preserve the equal-receipt policy and allocation policy version. PostgreSQL tests emitted an existing `pg` concurrent-query deprecation warning; no test failed because of it.

Not verified here: actual iOS Safari Share sheet/installation or storage transfer, real relative usability/pilot, real bank transfers, new live scanner-provider requests, production migration/deployment during the initial local implementation (subsequently verified above). Safari cannot be programmatically installed with one website-triggered confirmation; native prompts are tested with synthetic browser events, and Safari guidance is tested in Chromium emulation.

---

## Cousins pilot fixes (2026-11-18, branch `cousins-feedback`)

This session's container could not install npm packages (network policy), so **nothing was run locally**. The full chain was run by GitHub Actions (`.github/workflows/ci.yml`, real PostgreSQL 16 service, Chromium) on the branch. Results below are copied from the job logs of run 44318660752 (commit `210c230`; run 44318003068 on `2fbfdfc` was identical):

| Command | Result |
| --- | --- |
| `npm run test:reference` | passed |
| `npm run lint` | exit 0 (the first push, `a9035b4`, failed lint: a ref read during render in `EventApp.tsx`; fixed in `2fbfdfc`) |
| `npm run typecheck` | exit 0 |
| `npm run test:unit` | **7 files, 70 tests passed** (new: `guest-policy`, `entry-math`) |
| `npm run test:integration` | **5 files, 41 tests passed** (new: `guests.test.ts`, 11 tests) |
| `npm run build` | Compiled successfully |
| `npm run test:e2e` | **31 passed** (new: `guests.spec.ts`; `hatian.spec.ts` updated for auto totals) |

What the new tests prove:
- **Guests:** only the organizer/admins add guests or act for them; nobody can act for a person with their own phone; a non-manager can't act at all; the view while acting is the guest's (no organizer data); a guest can be a receipt's payer and a manager confirms the funding; managers claim and approve for guests through Freeze; every acting audit entry names the real person with `onBehalfOf` the guest; an admin who paid Lola is refused when confirming it for her, another manager can; the event reaches "ready for Done"; a hand-over key works (pasted with a line break), can't be redeemed on a manager's own phone, and ends guest status.
- **Auto-compute (browser):** 2 × ₱75 fills the line total and the receipt total; a default 10% service charge on ₱1,030 gives ₱103; typing ₱1,130 shows "off by PHP 3.00", ₱1,133 shows "matches".
- **Recovery (browser):** a key pasted (with a line break) into the join-code box is recognised and redeemed on a second phone; Home shows "I have a recovery key".
- **Big-text screen (browser):** shows "Your share so far" PHP 60.00 and the item at iPhone 15 width with no sideways scroll.

**After merging to `main` (commit `99fa5ec`, run 44322635354):** everything passed except one older E2E step. It reloads Juan's phone right after Mark taps **Received**, and sometimes looks before the save finishes ("−PHP 495.00" instead of "−PHP 295.00"). That is a race in the test, not the app; the same code passed on the branch three times. The test now waits for Mark's "Confirmed received" before reloading. The Vercel production deployment of `99fa5ec` reported "Deployment has completed" (GitHub commit status).

**Not verified:** a real iPhone (CI uses Chromium with iPhone emulation), the person screen in dark mode or by eye (CI screenshots aren't kept as artifacts), the Paste button (clipboard permission), and the iPhone Home Screen notice (needs a real installed app). The production deploy and migration have not been run.

---

## Earlier run (2026-11-16)

**Run:** 2026-11-16 · Linux container · Node 22 · PostgreSQL (local, isolated `ateanne_test` database) · Chromium for Playwright.
The results below are copied from the actual run log of this session.

| Command | Result |
| --- | --- |
| `npm run lint` | exit 0, no warnings |
| `npm run typecheck` | exit 0 |
| `npm run test:unit` | **5 files, 63 tests passed** |
| `npm run test:integration` | **4 files, 30 tests passed** (real PostgreSQL) |
| `npm run build` | Compiled successfully |
| `npx playwright test --trace off` | **30 passed** (iPhone 15 emulation + 360px Android width) |

`npm run test:reference` was not re-run in this session (no change to money rules).

## Scan and feedback changes (2026-11-16, second session)

Checked by browser tests on both phone sizes, with the fake reader:
- The Receipts tab and the Add-receipt form show **Take photo** (opens the back camera) and **Upload photo**; both are at least 44px tall.
- A file that is not a photo leaves a message on screen ("That didn’t work", the reason, and Retake / Upload photo) instead of a toast that vanishes.
- Tapping **Save receipt** on an unfinished form shows "Not saved yet. Fill in …" above the open sheet and moves to the first missing field. Before this session that message was drawn underneath the sheet.
- The press effect for buttons is present in the stylesheet.
- After the button restyle (D33) the full chain was run again: lint and typecheck exit 0, 54 unit, 30 integration, build, **30 browser tests passed**. Dark and light screenshots of Home, Overview, Receipts and the receipt form were looked over by hand in iPhone 15 emulation; no automated visual comparison exists.
- **Production check from the owner's phone (2026-11-16):** `/api/health` on the live site returned version `a0e494b` (the latest at that time) and `receiptScan: off` with the hint that `GROQ_API_KEY` is not set in the production environment, and no similarly named setting was found. So the cause is the Vercel setting, not the code.

**Not verified:** the production site. This session could not reach the Vercel site or the Vercel API (blocked by the session's network settings), so the diagnosis came from the owner opening `/api/health` on their phone (see above). No live Groq call and no real phone photo was scanned in this session. The Cancel button, the 55-second time-out and the camera/HEIC behaviour on a real iPhone have no automated test.

## First real receipt (2026-11-16, third session)

The owner scanned a real restaurant receipt on the live site (7 items, 15% loyalty discount on the VAT-exclusive price, service charge, card payment; long receipt on a dark folder). Printed total PHP 4,046.70.

| Version | Result on that photo |
| --- | --- |
| Live site before this change | Items came to PHP 3,305.00 instead of 4,425.00; **off by PHP 1,048.88**, discount not converted |
| Same pipeline re-run here (`try-scan`, before changes) | Two item amounts wrong (680 → 580, 460 → 450), quantity 3 read as 1, no unit prices, store name wrong |
| After cropping to the paper + new instructions (raw reading) | All items, quantities and unit prices right except 460 read as 450; in two of three runs the service charge 285.45 was read as 265.45 |
| After the checking layer (2 consecutive live runs, ~2.0 s each) | **Every amount matches the printed receipt**: 7 items = 4,425.00, service 285.45, discount 592.63 → 663.75, **reconciled at PHP 4,046.70**. The banner lists the three corrections it made. Store name read as "GOHA" (printed "GOMA"). |

Caveats: this is **one** receipt, and the test image was the owner's screenshot of the photo (lower resolution than the camera original). The corrections rely on the receipt printing unit prices and a subtotal; receipts without them fall back to a plain "items don't add up" warning. More real receipts are still needed. The full chain was run after these changes: lint and typecheck exit 0, **63 unit** (9 new), **30 integration**, build, **30 browser tests** passed.

## Vercel deployment simulation

A fresh `git clone` with no `.env`: `npm ci` (no env vars) passed. `npm run vercel-build` with no variables exits with a clear "Missing environment variables" message. With only `DATABASE_URL`, `JOIN_CODE_HASH_KEY`, `CRON_SECRET`, `VERCEL_ENV=production` and `VERCEL_PROJECT_PRODUCTION_URL`, it applied all 3 migrations to an empty database and built successfully. `next start` on that build, with database image storage, passed these checks: health ok; create event; private `no-store` response; `Secure` session cookie; QR upload stored in `AssetBlob`; member reads image 200 and stranger 401; cleanup cron 401 without the secret and 200 with `CRON_SECRET`; forged cross-site POST 403. This simulation caught and fixed a `.gitignore` rule that had excluded `src/server/storage/` from git. No real Vercel deployment has been made.

## Live Groq receipt scans (2026-11-16)

Run with `npx tsx scripts/try-scan.ts <image>` against Groq's API with the owner's key (proxy-injected; the value was never visible to the build session). The test images were three **synthetic** receipts rendered with a slight tilt and blur.

- `GET /models` showed that `qwen/qwen3.6-27b` (the earlier default, from a third-party doc) is **not** offered; `qwen/qwen3.8-27b` is, and it accepts images. The default was changed to it.
- Groq `json_schema` mode with an image returned well-formed JSON with **garbage values** (`"line_total": "}, {"`). `json_object` mode returned correct values, so the reader uses JSON mode.
- Free-tier limit observed: **7,000 input tokens/minute** for this model (one 429 hit while probing). One scan ≈ 2,000–2,500 input tokens, so about 2–3 scans per minute app-wide. SDK retries were turned off so a 429 shows "busy" immediately instead of hanging.

| Receipt | Time | Result |
| --- | --- | --- |
| Restaurant: 4 items (qty/unit prices), 10% service, VATable/VAT lines, cash and change | 1.5 s | All items and quantities correct; service captured; VAT, cash and change ignored; **reconciled** at PHP 940.50 |
| Senior citizen: Less VAT exemption + 20% SC discount, SC ID and name printed, GCash line | 1.7 s | VAT exemption and SC discount captured as discounts; **name/ID not copied**; **reconciled** at PHP 714.29 |
| Loyalty 15% on the VAT-exclusive price (same totals as the pictured-receipt fixture), service, VISA line | 3.1 s | 6 items incl. "6 @ 45.00" and "4 @ 200.00"; printed 592.63 normalized to **663.75** with a warning; **reconciled** at PHP 4,046.70 (matches the fixture) |

## What the suites cover

**Unit (`tests/unit`)**: every value in `reference/AteAnne_Expected_Calculations.json`: rounding (incl. the beyond-`MAX_SAFE_INTEGER` case), rejection messages, pictured-receipt reconciliation, nine-person dinner (each person's shared/rice/solo/service/owed/net and the transfers), scoped discount, multiple receipts and netting, and the full report → reject → verify → reverse timeline. **2,000 generated allocation cases** check exact sums, zero-weight-gets-zero, determinism and no negatives. **500 generated receipts** with scoped discounts and service check reconciliation, nets summing to zero, and full settlement by the planned edges. Plus `Money` parsing/formatting/bounds, payment-ledger rules and phase transitions.

**Integration (`tests/integration`, real PostgreSQL)**:
- Workflow: the Mark / Juan / Paolo multi-receipt event through every phase. Creator ≠ payer; payer-only funding ack; guest cannot edit others' receipts; organizer correction is audited and makes the funding ack stale; stale receipt version returns 409; entry gate; roster lock blocks late joins; None vs unanswered; reference nets/edges; same-version approvals; reopen before any report (superseded snapshot); pending reservation; idempotent replay; over-report rejected; no reopen after a report; sender and owner cannot verify; reject → dispute blocks reports; non-counterparty cannot resolve; two-sided resolution; **parallel double-verify credits once**; reversal recipient-only and once; Done blocked while pending; reversal blocked after Done; history retained.
- Security: cross-event read/write denied; foreign member ID as payer rejected; code grants no owner authority; rotated code dies and lower-case codes are normalized; join code not stored in plain text; 20-person cap; **4 concurrent claims on 3 rice units → exactly one 409, 3 units saved**; claims are always the caller's own; stale claim version returns 409; zero-basis service flagged; recovery keeps member ID and payer role, old key single-use, no identity merge; image re-encode strips an embedded EXIF marker, SVG and 9 MB uploads rejected, cross-event image read denied, random storage key; QR visible only to the owner.

**E2E (`tests/e2e`, production build, isolated contexts)**:
- `hatian.spec.ts`: organizer and two guests on separate emulated iPhones. Create, share code by link, join, enter receipts (shared/by-piece/service, payer ≠ creator), payer confirmations, entry complete, lock, claims (Juan skips rice and gets nothing from drinks; Paolo blocked from over-claiming), review shows +706.00 / −495.00 / −211.00 and Juan's service basis text, everyone approves, freeze, organizer uploads a synthetic QR plus a cash note, Juan reports PHP 200 cash (balance unchanged while pending), Mark confirms (balance becomes −295.00), remaining payments incl. QR, Done disabled while pending, confirms, Done, reload shows settled. No horizontal scroll. Second test: a stranger's browser gets the "can't open" screen, the API returns 401 with no-store, and a forged cross-origin POST returns 403.
- `tutorial.spec.ts` (both projects): first visit shows the "First time here?" ask; "Show me how" opens the walkthrough; every one of the 12 steps renders with no horizontal scroll; the last step offers "Start a hatian"/"Got it"; the ask does not reappear after reload; the Tutorial button reopens it; Back and Escape work; "Maybe later" dismisses it for good.
- `layout.spec.ts` (both projects): no horizontal scroll, every input labelled, every visible button/link ≥44px tall at 360px on all entry pages; visible keyboard focus; reduced motion honoured; manifest (standalone, maskable icon), apple-touch-icon, viewport-fit=cover, service worker served.

## Not verified here (honest gaps)

- **Receipt scanning on real phone photos.** Live Groq scans were run only on three *synthetic* receipt images (see below), not on real photos of crumpled or faded receipts. Check a few real receipts after deploying. The Claude reader has not had a live call.

- Real iPhone Safari and Android Chrome devices (only Chromium emulation of iPhone viewport/UA/touch). WebKit-specific rendering and actual *Add to Home Screen* behaviour still need a manual check on a phone.
- Production HTTPS deployment, `Secure` cookies over TLS, and a deployed smoke test (**not deployed**).
- Session/recovery/join-code expiry by time travel (the code paths are reviewed but not clock-tested).
- Zero-debt event closing via the UI (the gate logic is covered; no dedicated E2E).
- Restore rehearsal used dev data without snapshots or images.
- Screen-reader walkthrough (labels and roles are tested automatically; no VoiceOver/TalkBack session).
- Any real-world payments, research or pilot outcomes: none have happened.

## Accessibility check (D74, 2026-12-13 Manila)

- Local Chromium, production build, isolated test database: the new accessibility spec passed in light and dark mode (4 tests). Its first run found one problem, roster rows whose names left out their visible text, now fixed.
- Full browser suite after the fix: 96 passed (94 before plus the new spec in two modes). Lint and types clean.
- axe-core checks what can be measured automatically. It doesn't replace trying the app with VoiceOver on a real iPhone.
