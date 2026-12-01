import { UnauthenticatedError } from "@/server/http/HttpError";
import { route } from "@/server/http/route";
import { RATE_RULES } from "@/server/security/RateLimiter";

export const POST = route(async (ctx) => {
  try {
    await ctx.actor();
  } catch (error) {
    if (!(error instanceof UnauthenticatedError)) throw error;
    await ctx.app.limiter.hit(RATE_RULES.quickSessionsPerIp, ctx.ipHash);
    await ctx.actorOrCreate();
  }
  return { ok: true };
});
