import { route } from "@/server/http/route";

/** The organizer, as themselves, marks what's left of a transfer with someone deactivated as settled outside Hatian (D77). */
export const POST = route<{ eventId: string; edgeId: string }>(async (ctx) =>
  ctx.app.payments.markSettled(await ctx.actor(), ctx.params.eventId, ctx.params.edgeId, await ctx.json()),
);
