import type { PoolConfig } from "pg";

/**
 * Connections per server instance. Each Vercel instance (or `next start`
 * process) has its own pool, so the database sees up to instances × this
 * many clients; keep it small behind a transaction pooler (Supabase 6543),
 * which multiplexes them onto its own fixed pool. DATABASE_POOL_MAX (1–20)
 * raises it for a single long-running server or a plan with more room.
 */
export const DEFAULT_POOL_MAX = 3;

function poolMax(raw: string | undefined): number {
  const n = Number((raw ?? "").trim());
  return Number.isInteger(n) && n >= 1 && n <= 20 ? n : DEFAULT_POOL_MAX;
}

/** Keep provider certificate verification enabled when Node needs an extra CA. */
export function postgresOptions(url: string, certificate = process.env.DATABASE_SSL_CA, maxSetting = process.env.DATABASE_POOL_MAX): PoolConfig {
  const options: PoolConfig = {
    connectionString: url,
    max: poolMax(maxSetting),
    /** Also how long a request waits for a free pooled connection before failing as busy. */
    connectionTimeoutMillis: 15_000,
    /** Close idle connections so a quiet instance doesn't hold pooler slots. */
    idleTimeoutMillis: 10_000,
    /** Replace each connection every few minutes, so a pooler or database failover heals without a redeploy. */
    maxLifetimeSeconds: 300,
  };
  if (!certificate?.trim()) return options;

  // node-postgres replaces `ssl` if SSL query parameters are present. Strip
  // those parameters only when the deployment explicitly supplies its CA.
  const connection = new URL(url);
  for (const key of ["sslmode", "sslrootcert", "sslcert", "sslkey", "uselibpqcompat"]) connection.searchParams.delete(key);
  options.connectionString = connection.toString();
  options.ssl = { ca: certificate.replace(/\\n/g, "\n"), rejectUnauthorized: true };
  return options;
}
