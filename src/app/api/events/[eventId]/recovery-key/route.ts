import { z } from "zod";
import { route } from "@/server/http/route";

const replacement = z.object({ expectedVersion: z.string().regex(/^[a-f0-9]{64}$/).optional() }).strict();

export const POST = route<{ eventId: string }>(async (ctx) => {
  const actor = await ctx.actor();
  const { expectedVersion } = replacement.parse(ctx.req.body ? await ctx.json() : {});
  return ctx.app.recovery.rotate(actor, ctx.params.eventId, expectedVersion);
});
