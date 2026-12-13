# Runbooks

> **Vercel:** see [deploy-vercel.md](deploy-vercel.md). The steps below are for self-hosting with Docker.

## Production prerequisites

- A Node 22 host (container or VM), **persistent PostgreSQL**, **HTTPS** and a **persistent private volume** for uploads mounted at `PRIVATE_UPLOAD_DIR`. An ephemeral or serverless filesystem would lose receipt photos and QRs. Check current pricing and limits before provisioning; no free tier is assumed.
- Separate dev, test and production databases and upload directories.
- Environment: `DATABASE_URL`, `APP_ORIGIN` (exact https origin), `JOIN_CODE_HASH_KEY` (stable, ≥32 random bytes, kept secret; changing it invalidates outstanding join codes), `PRIVATE_UPLOAD_DIR`, `CLEANUP_TOKEN`, `NODE_ENV=production`. Do not set `RATE_LIMIT_DISABLED`.

## Release

1. `scripts/backup.sh` (database + uploads + manifest).
2. CI must be green: reference, lint, typecheck, unit, integration, build, E2E.
3. Build the image: `docker build -t ateanne:<git-sha> .`
4. Migrate (a controlled step, run once): `docker run --rm --env-file prod.env ateanne:<sha> npx prisma migrate deploy`
5. Start: `docker run -d --env-file prod.env -v ateanne-uploads:/data/uploads -p 3000:3000 ateanne:<sha>` behind an HTTPS reverse proxy that forwards `X-Forwarded-For`.
6. Smoke test over HTTPS: `/api/health` returns ok. Response headers show `Cache-Control: private, no-store` on `/api/*` and a `Secure; HttpOnly; SameSite=Lax` cookie. Create a SYNTHETIC event, then on a second phone join, claim, review, freeze, report, confirm and Done. Check that a payment QR loads only for its owner and people who owe them. Then delete the synthetic event.
7. Record the URL, commit and result in `docs/handoff.md`.

Never run `npm run db:seed` against production (it refuses unless `ALLOW_PRODUCTION_SEED=1`).

## Scheduled cleanup

Daily: `curl -X POST -H "Authorization: Bearer $CLEANUP_TOKEN" https://<host>/api/maintenance/cleanup`, or `npm run data:cleanup` from a job with DB and volume access. It deletes expired sessions, stale rate buckets, abandoned uploads (24 h), and every event (finished or not) older than `EVENT_RETENTION_DAYS` (default 30) together with its images. This is the owner's retention decision (docs/decisions.md D24).

## Backup

`scripts/backup.sh [dir]` writes `db.dump` (pg_dump custom format), `uploads.tgz`, `asset-keys.txt`, `MANIFEST.sha256` and `manifest.json` (commit, asset count). Encrypt before moving off-host (e.g. `age -r <recipient>`). Initial targets, not guarantees: daily, 7-day retention, recovery point ≤24 h, recovery within one working day.

## Restore (rehearse before trusting)

1. Create an **empty isolated** database and directory.
2. `RESTORE_DATABASE_URL=… RESTORE_UPLOAD_DIR=… scripts/restore.sh backups/ateanne-<stamp>`. This verifies checksums, restores, extracts files, then runs `scripts/verify-restore.ts`, which checks that every snapshot's nets and funding-minus-cost sum to zero and that every asset file exists.
3. Point a staging instance at the restored data and smoke-test it. Then switch production configuration.
4. **Never recompute or rewrite frozen snapshots** during a restore. Re-apply any deletions approved after the backup was taken.

Rehearsed locally on 2026-11-15 against dev data (checksums OK, restore OK, verify OK). That data had no snapshots or images, so rehearse again with a settled synthetic event before production.

## Rollback

**v0.6.0 accounting boundary:** after a post-report correction has been created, do not roll application code back to v0.5.0. Its settlement logic does not carry prior confirmed payments across corrected statements and may ask for already-paid money again. The additive schema is compatible, but that old accounting behavior is not. Use a compatible forward fix or maintenance mode while investigating; preserve all statement/payment history.

Roll the **application** back to the previous schema-compatible image (`ateanne:<previous-sha>`). Prefer additive migrations so the previous release still runs. Do not assume a down-migration can undo real financial history. If data is damaged, restore into an isolated DB and reconcile; do not overwrite payment history.

## Storage

Watch volume usage (QR images and pre-v0.8.0 receipt photos are ≤ ~1 MB after re-encode, limited to 8 MB input and 20 MP; new receipt photos are not stored, D54). To move to object storage, implement `PrivateStorage` for a **private** bucket with server-side reads, and never expose public URLs.

## Incidents

Money or access bug during the pilot: freeze new events (take the app offline or set a maintenance banner), back up, investigate from `AuditEvent` and the payment tables, and tell affected groups exactly what happened. Never edit payment rows by hand to "fix" balances.

## Database checks (read-only, Supabase SQL editor) — S9.4a

Run these in production when asked for "before/after" numbers. They only read. Record the results exactly as returned in `docs/test-report.md`; never estimate.

```sql
-- Storage by image type (receipt photos vs payment QR)
select a.kind, count(*) files, pg_size_pretty(sum(octet_length(b.bytes))) stored
from "Asset" a left join "AssetBlob" b on b.key = a."storageKey" group by a.kind;
-- Biggest tables
select relname, pg_size_pretty(pg_total_relation_size(relid)) size, n_live_tup rows
from pg_stat_user_tables order by pg_total_relation_size(relid) desc limit 10;
-- Sequential vs index scans (is ReceiptAck scanned in full?)
select relname, seq_scan, seq_tup_read, idx_scan from pg_stat_user_tables
order by seq_tup_read desc limit 10;
-- Busiest statements (if pg_stat_statements is enabled)
select calls, round(total_exec_time) total_ms, round(mean_exec_time::numeric, 2) mean_ms, left(query, 100)
from pg_stat_statements order by calls desc limit 15;
-- Connections (run during a 3-phone test)
select usename, application_name, state, count(*) from pg_stat_activity
where datname = current_database() group by 1, 2, 3;
-- RLS and Data API grants
select c.relname, c.relrowsecurity,
  has_table_privilege('anon', c.oid, 'select') anon_read,
  has_table_privilege('authenticated', c.oid, 'select') auth_read
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r' order by 1;
```

Locally, `npx tsx scripts/measure-db.ts` builds a synthetic 10-person event on the **test** database (it refuses anything else), prints SQL statements, time, pool connections and JSON size for the hot operations, and purges the event afterwards.

### F5 browser identity count

For the [S9 measurement](sprint-s9-plan.md), the owner can run [count-unbound-actors.sql](../scripts/count-unbound-actors.sql) on its own in the SQL editor. Record only the three counts and the time of the check. A browser identity counts once when no member points to it and it has no live session. An inactive member still counts as a binding. The two subtotals show how many of these identities have Quick Split retry state and how many have none.

This snapshot cannot establish whether someone ever joined a group. Recovery can move a membership to another browser, and a new identity can briefly exist before its first session. Keep cleanup separate until the owner reviews the counts and retention implications.
