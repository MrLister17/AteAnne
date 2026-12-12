import { describe, expect, it, vi } from "vitest";
import type { Db } from "@/server/db";
import { BaseService, TX_LIMITS } from "@/server/services/BaseService";
import { BusyError, sqlState, transientKind } from "@/server/services/TransientDbError";
import { RateService } from "@/server/fx/RateService";
import type { RateProvider } from "@/server/fx/RateProvider";
import { ConflictError } from "@/domain/errors";

/** Shapes Prisma 7 with @prisma/adapter-pg actually throws (checked against a real database in reliability-concurrency). */
const deadlock = Object.assign(new Error("Transaction failed due to a write conflict or a deadlock"), { code: "P2034" });
const lockTimeout = Object.assign(new Error("Raw query failed. Code: `55P03`"), { code: "P2010", meta: { driverAdapterError: { cause: { kind: "postgres", code: "55P03" } } } });

class Probe extends BaseService {
  run<T>(fn: () => Promise<T>) {
    return this.transaction(async () => fn());
  }
}

/** A fake client whose $transaction runs the callback with a tx that accepts the SET LOCAL query. */
function fakeDb() {
  const tx = { $queryRawUnsafe: vi.fn(async () => []) };
  const db = { $transaction: vi.fn(async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx)) };
  return { db: db as unknown as Db, tx, calls: db.$transaction };
}

describe("transient database errors", () => {
  it("classifies deadlocks as conflicts and lock or pool waits as busy", () => {
    expect(transientKind(deadlock)).toBe("conflict");
    expect(transientKind(lockTimeout)).toBe("busy");
    expect(sqlState(lockTimeout)).toBe("55P03");
    expect(transientKind({ code: "P2028", message: "Transaction API error: Unable to start a transaction in the given time" })).toBe("busy");
    expect(transientKind(new Error("timeout exceeded when trying to connect"))).toBe("busy");
    expect(transientKind({ code: "P2002" })).toBeNull();
    expect(transientKind(new ConflictError("stale_claims", "x"))).toBeNull();
  });
});

describe("BaseService.transaction", () => {
  it("sets per-transaction lock and statement limits", async () => {
    const { db, tx } = fakeDb();
    await new Probe(db).run(async () => "ok");
    expect(tx.$queryRawUnsafe).toHaveBeenCalledWith(expect.stringContaining(`set_config('lock_timeout', '${TX_LIMITS.lockTimeoutMs}ms', true)`));
  });

  it("runs the whole transaction again after a deadlock and returns its result", async () => {
    const { db, calls } = fakeDb();
    let n = 0;
    const result = await new Probe(db).run(async () => {
      if (++n === 1) throw deadlock;
      return "saved";
    });
    expect(result).toBe("saved");
    expect(calls).toHaveBeenCalledTimes(2);
  });

  it("gives up with a 503 busy error when deadlocks keep happening", async () => {
    const { db, calls } = fakeDb();
    const error = await new Probe(db).run(async () => Promise.reject(deadlock)).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BusyError);
    expect(error).toMatchObject({ status: 503, code: "busy" });
    expect(calls).toHaveBeenCalledTimes(TX_LIMITS.attempts);
  });

  it("does not retry a lock timeout (that would only add load) and does not touch domain errors", async () => {
    const { db, calls } = fakeDb();
    await expect(new Probe(db).run(async () => Promise.reject(lockTimeout))).rejects.toBeInstanceOf(BusyError);
    expect(calls).toHaveBeenCalledTimes(1);
    const conflict = new ConflictError("over_claim", "Only 1 left");
    await expect(new Probe(db).run(async () => Promise.reject(conflict))).rejects.toBe(conflict);
  });
});

describe("RateService under load and outages", () => {
  const day = "2026-12-01";
  function setup(row: { fetchedAt: Date } | null, fetchDay: RateProvider["fetchDay"]) {
    const now = new Date("2026-12-12T03:00:00Z");
    const db = {
      exchangeRate: {
        findMany: vi.fn(async () => (row ? [{ source: "ecb", day: new Date(`${day}T00:00:00Z`), effectiveDate: new Date("2026-11-28T00:00:00Z"), perEur: {}, fetchedAt: row.fetchedAt }] : [])),
        upsert: vi.fn(async () => ({})),
      },
    };
    const provider = { source: "ecb" as const, fetchDay: vi.fn(fetchDay) };
    return { service: new RateService(db as unknown as Db, provider, () => now), provider, db };
  }

  it("concurrent requests for the same day share one fetch", async () => {
    let finish!: () => void;
    const gate = new Promise<void>((r) => (finish = r));
    const { service, provider, db } = setup(null, async () => {
      await gate;
      return { effectiveDate: day, perEur: { PHP: "60" } };
    });
    const all = Promise.all(Array.from({ length: 10 }, () => service.ensureDays([day])));
    await new Promise((r) => setTimeout(r, 10));
    finish();
    // Every caller hears that the day was refreshed (so it re-reads), but the source was asked once.
    expect(await all).toEqual(Array(10).fill(1));
    expect(provider.fetchDay).toHaveBeenCalledTimes(1);
    expect(db.exchangeRate.upsert).toHaveBeenCalledTimes(1);
  });

  it("after a failed refresh, requests keep the cached answer quietly; the daily job still asks", async () => {
    const stale = { fetchedAt: new Date("2026-12-01T10:00:00Z") }; // provisional: fetched before that day's publication, effective date earlier
    const { service, provider } = setup(stale, async () => Promise.reject(new Error("source down")));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await service.ensureDays([day]);
    await service.ensureDays([day]);
    await service.ensureDays([day]);
    expect(provider.fetchDay).toHaveBeenCalledTimes(1);
    await service.ensureDays([day], { force: true });
    expect(provider.fetchDay).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it("with nothing cached at all, every request still tries (there is no answer to fall back on)", async () => {
    const { service, provider } = setup(null, async () => Promise.reject(new Error("source down")));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await service.ensureDays([day]);
    await service.ensureDays([day]);
    expect(provider.fetchDay).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
