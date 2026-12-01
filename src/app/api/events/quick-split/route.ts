import { route } from "@/server/http/route";
import { RATE_RULES } from "@/server/security/RateLimiter";

export const POST = route(async (ctx) => {
  const actorId = await ctx.actor();
  await ctx.app.limiter.hit(RATE_RULES.createPerIp, ctx.ipHash);
  return ctx.app.receipts.createQuickEvent(ctx.app.events, actorId, await ctx.json());
});
