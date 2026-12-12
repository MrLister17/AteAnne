import { route } from "@/server/http/route";

/** End someone's access but keep their money (D76). The real organizer or admin only, never while acting for a guest. */
export const POST = route<{ eventId: string; memberId: string }>(async (ctx) =>
  ctx.app.events.deactivateMember(await ctx.actor(), ctx.params.eventId, ctx.params.memberId, await ctx.json()),
);
