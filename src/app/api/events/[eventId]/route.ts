import { route } from "@/server/http/route";

type P = { eventId: string };

/**
 * The event as the caller sees it (or as the guest they act for). Every open
 * event screen asks for this about every 15 s, so it answers conditionally
 * (D73): the same caller's unchanged view is a bodiless 304.
 */
export const GET = route<P>(async (ctx) => ctx.app.queries.view(await ctx.caller(), ctx.params.eventId), { etag: true });

export const DELETE = route<P>(async (ctx) => {
  const { confirmTitle } = await ctx.json<{ confirmTitle?: string }>();
  const keys = await ctx.app.events.deleteEvent(await ctx.actor(), ctx.params.eventId, String(confirmTitle ?? ""));
  for (const k of keys) await ctx.app.storage.delete(k).catch(() => undefined);
  return { ok: true };
});
