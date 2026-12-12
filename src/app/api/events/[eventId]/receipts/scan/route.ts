import { route } from "@/server/http/route";
import { HttpError } from "@/server/http/HttpError";
import { MAX_UPLOAD_BYTES } from "@/server/services/AssetService";
import { RATE_RULES } from "@/server/security/RateLimiter";

/** Vision calls can take a while; give the function room (seconds). */
export const maxDuration = 60;

/** Multipart: file. Returns a receipt DRAFT (nothing is saved). */
export const POST = route<{ eventId: string }>(async (ctx) => {
  const actorId = await ctx.caller();
  await ctx.app.limiter.hit(RATE_RULES.scansPerIp, ctx.ipHash);
  // Read with a hard cap: a missing or understated Content-Length can't push a huge body into memory.
  const form = await ctx.formData(MAX_UPLOAD_BYTES + 64 * 1024);
  const file = form.get("file");
  if (!(file instanceof Blob)) throw new HttpError(400, "file_required", "Take or choose a photo of the receipt");
  if (file.size > MAX_UPLOAD_BYTES) throw new HttpError(413, "file_too_large", "Images must be 8 MB or smaller");
  const hint = form.get("currency");
  return ctx.app.scans.scan(actorId, ctx.params.eventId, Buffer.from(await file.arrayBuffer()), typeof hint === "string" ? hint : null);
});
