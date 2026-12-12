import { describe, expect, it } from "vitest";
import { DEFAULT_POOL_MAX, postgresOptions } from "@/server/PostgresOptions";

const url = "postgresql://app:fake@pooler.example:6543/postgres";

describe("connection pool settings", () => {
  it("keeps the small default behind a pooler and accepts a sane override", () => {
    expect(postgresOptions(url, "", undefined).max).toBe(DEFAULT_POOL_MAX);
    expect(postgresOptions(url, "", "8").max).toBe(8);
    for (const bad of ["", "0", "-1", "2.5", "21", "lots"]) expect(postgresOptions(url, "", bad).max).toBe(DEFAULT_POOL_MAX);
  });

  it("closes idle connections and recycles old ones", () => {
    const o = postgresOptions(url, "", undefined);
    expect(o.idleTimeoutMillis).toBe(10_000);
    expect(o.maxLifetimeSeconds).toBe(300);
    expect(o.connectionTimeoutMillis).toBe(15_000);
  });
});
