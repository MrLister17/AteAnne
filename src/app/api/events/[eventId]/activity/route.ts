import { route } from "@/server/http/route";

export const GET = route<{ eventId: string }>(
  async (ctx) => ctx.app.queries.activity(await ctx.caller(), ctx.params.eventId),
  { etag: true },
);
