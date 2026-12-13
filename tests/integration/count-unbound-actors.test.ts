import { readFileSync } from "node:fs";
import { Client } from "pg";
import { expect, it } from "vitest";
import { postgresOptions } from "@/server/PostgresOptions";

const query = readFileSync(new URL("../../scripts/count-unbound-actors.sql", import.meta.url), "utf8");

it("the F5 runbook returns only counts, splitting unbound actors by Quick Split retry state", async () => {
  const db = new Client(postgresOptions(process.env.TEST_DATABASE_URL!));
  await db.connect();
  try {
    // Use the migrated column types in connection-local tables, independent of other tests' rows.
    await db.query(`
      create temp table "Actor" as select id from public."Actor" with no data;
      create temp table "Member" as select "actorId", active from public."Member" with no data;
      create temp table "Session" as select "actorId", "expiresAt", "revokedAt" from public."Session" with no data;
      create temp table "QuickSplitSave" as select "actorId" from public."QuickSplitSave" with no data;
      set time zone 'Asia/Manila';
    `);
    await db.query("begin read only");
    const counts = async () => (await db.query(query)).rows;
    expect(await counts()).toEqual([{ unbound_actors: "0", with_quick_split_state: "0", without_quick_split_state: "0" }]);

    // Temporary tables accept fixtures in a read-only transaction. The clock stays fixed at BEGIN.
    await db.query(`
      insert into "Actor" values ('bound'), ('inactive'), ('mixed'), ('new'), ('expired'), ('revoked'), ('at-cutoff');
      insert into "Member" values ('bound', true), ('inactive', false), (null, true);
      insert into "Session"
        select actor, cutoff + lifetime, case when revoked then cutoff end
        from (select date_trunc('milliseconds', current_timestamp at time zone 'UTC') as cutoff) clock,
          (values ('mixed', interval '-1 hour', false), ('mixed', interval '1 minute', false),
                  ('expired', interval '-1 millisecond', false), ('revoked', interval '1 hour', true),
                  ('at-cutoff', interval '0', false)) as sessions(actor, lifetime, revoked);
      insert into "QuickSplitSave" values ('expired'), ('expired'), ('bound'), ('mixed');
    `);
    expect(await counts()).toEqual([{ unbound_actors: "4", with_quick_split_state: "1", without_quick_split_state: "3" }]);
    await db.query("rollback");
  } finally {
    await db.end();
  }
});
