import { route } from "@/server/http/route";
import { RATE_RULES } from "@/server/security/RateLimiter";

export const POST = route(async (ctx) => {
  // Counted atomically before anything else, so parallel guesses can't race past the failure limit.
  await ctx.app.limiter.hit(RATE_RULES.recoveryAttemptsPerIp, ctx.ipHash);
  const body = await ctx.json();
  // The browser identity is created only once the IP check passes and the key exists (D57).
  return ctx.app.recovery.redeem(() => ctx.actorOrCreate(), body as never, ctx.ipHash);
});
