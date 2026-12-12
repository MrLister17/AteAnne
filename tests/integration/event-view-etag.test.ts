/**
 * Conditional GET for the event view (D73), through the real route handler.
 * Every open event screen asks for its view about every 15 s; when nothing
 * changed for that caller, the answer is a bodiless 304. Checked here:
 * - 200 with a strong ETag and private no-store caching,
 * - 304 with no body (same ETag and caching) when If-None-Match names it,
 * - a new tag and the full view after any change, whoever made it,
 * - never a shared tag across people, or between yourself and a guest you act for,
 * - errors are never conditional, and routes that didn't opt in send no ETag.
 */
import { beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { config } from "@/server/config";
import { container } from "@/server/container";
import { prisma } from "@/server/db";
import { SESSION_COOKIE } from "@/server/auth/SessionManager";
import { GET as getView } from "@/app/api/events/[eventId]/route";
import { GET as getMe } from "@/app/api/me/route";
import { pesos, resetDb } from "./helpers";

const origin = () => config().APP_ORIGIN;
const NO_STORE = "private, no-store, max-age=0";

async function signedIn(actorId?: string) {
  const app = container();
  const session = actorId ? await app.sessions.issue(actorId) : await app.sessions.issueForNewActor();
  return { actorId: session.actorId, cookie: `${SESSION_COOKIE}=${session.token}` };
}

function view(eventId: string, cookie: string | null, headers: Record<string, string> = {}) {
  const req = new NextRequest(`${origin()}/api/events/${eventId}`, { headers: { ...(cookie ? { cookie } : {}), ...headers } });
  return getView(req, { params: Promise.resolve({ eventId }) });
}

async function tagOf(eventId: string, cookie: string, headers: Record<string, string> = {}) {
  const res = await view(eventId, cookie, headers);
  expect(res.status).toBe(200);
  return res.headers.get("etag")!;
}

let eventId: string;
let mark: Awaited<ReturnType<typeof signedIn>> & { memberId: string };
let juan: Awaited<ReturnType<typeof signedIn>> & { memberId: string };
let lolaId: string;

beforeAll(async () => {
  await resetDb(prisma());
  const app = container();
  const owner = await signedIn();
  const created = await app.events.create(owner.actorId, { title: "Dinner", displayName: "Mark", intent: "PAID_EXPENSE" });
  eventId = created.eventId;
  mark = { ...owner, memberId: created.memberId };
  const guestOfHonour = await signedIn();
  const joined = await app.events.join(guestOfHonour.actorId, { code: created.joinCode, displayName: "Juan" }, "ip");
  juan = { ...guestOfHonour, memberId: joined.memberId };
  lolaId = (await app.events.addGuest(mark.actorId, eventId, { displayName: "Lola" })).memberId;
});

describe("conditional GET of the event view", () => {
  it("answers 200 with a strong ETag and private no-store caching, the same tag while nothing changes", async () => {
    const res = await view(eventId, mark.cookie);
    expect(res.status).toBe(200);
    const tag = res.headers.get("etag");
    expect(tag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
    expect(res.headers.get("content-type")).toContain("application/json");
    const body = await res.json();
    expect(body.event.id).toBe(eventId);
    expect(body.me.memberId).toBe(mark.memberId);
    expect(await tagOf(eventId, mark.cookie)).toBe(tag);
  });

  it("answers 304 with no body when If-None-Match names the current tag", async () => {
    const tag = await tagOf(eventId, mark.cookie);
    const res = await view(eventId, mark.cookie, { "if-none-match": tag });
    expect(res.status).toBe(304);
    expect(await res.text()).toBe("");
    expect(res.headers.get("etag")).toBe(tag);
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("content-type")).toBeNull();
    // A proxy may weaken the tag, and a list may carry older ones too.
    expect((await view(eventId, mark.cookie, { "if-none-match": `W/${tag}` })).status).toBe(304);
    expect((await view(eventId, mark.cookie, { "if-none-match": `"older", ${tag}` })).status).toBe(304);
  });

  it("answers in full when the tag sent isn't the current one", async () => {
    const tag = await tagOf(eventId, mark.cookie);
    const res = await view(eventId, mark.cookie, { "if-none-match": '"not-the-current-one"' });
    expect(res.status).toBe(200);
    expect(res.headers.get("etag")).toBe(tag);
    expect((await res.json()).event.id).toBe(eventId);
  });

  it("gives a new tag and the full view after a change, including one somebody else made", async () => {
    const app = container();
    const before = await tagOf(eventId, mark.cookie);
    await app.events.updateMe(mark.actorId, eventId, { displayName: "Mark R" });
    const renamed = await view(eventId, mark.cookie, { "if-none-match": before });
    expect(renamed.status).toBe(200);
    const afterRename = renamed.headers.get("etag")!;
    expect(afterRename).not.toBe(before);
    expect((await renamed.json()).me.displayName).toBe("Mark R");
    expect((await view(eventId, mark.cookie, { "if-none-match": afterRename })).status).toBe(304);

    // Juan adds a receipt: Mark's screen must see it on its next refresh.
    await app.receipts.create(juan.actorId, eventId, {
      label: "Halo-halo",
      payerMemberId: juan.memberId,
      payable: pesos(240),
      lines: [{ label: "Halo-halo", quantity: 2, amount: pesos(240), mode: "UNITS" }],
      adjustments: [],
    });
    const withReceipt = await view(eventId, mark.cookie, { "if-none-match": afterRename });
    expect(withReceipt.status).toBe(200);
    expect(withReceipt.headers.get("etag")).not.toBe(afterRename);
    const body = await withReceipt.json();
    expect(body.receipts.map((r: { label: string }) => r.label)).toContain("Halo-halo");
  });

  it("gives each person their own tag, and one person's tag never matches another person's view", async () => {
    const markTag = await tagOf(eventId, mark.cookie);
    const juanTag = await tagOf(eventId, juan.cookie);
    expect(markTag).not.toBe(juanTag);
    const crossed = await view(eventId, juan.cookie, { "if-none-match": markTag });
    expect(crossed.status).toBe(200);
    expect((await crossed.json()).me.memberId).toBe(juan.memberId);
    // The same person on a second device (another session) gets the same tag.
    const markPhone2 = await signedIn(mark.actorId);
    expect((await view(eventId, markPhone2.cookie, { "if-none-match": markTag })).status).toBe(304);
  });

  it("gives acting for a guest its own tag, separate from your own", async () => {
    const actAs = { "x-ateanne-act-as": lolaId };
    const own = await tagOf(eventId, mark.cookie);
    const asLola = await view(eventId, mark.cookie, actAs);
    expect(asLola.status).toBe(200);
    const lolaTag = asLola.headers.get("etag")!;
    expect(lolaTag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
    expect(lolaTag).not.toBe(own);
    const asLolaBody = await asLola.json();
    expect(asLolaBody.me.memberId).toBe(lolaId);
    expect(asLolaBody.actingFor.byMemberId).toBe(mark.memberId);

    // Your own tag while acting for the guest: the guest's full view, never a 304.
    const ownWhileActing = await view(eventId, mark.cookie, { ...actAs, "if-none-match": own });
    expect(ownWhileActing.status).toBe(200);
    expect((await ownWhileActing.json()).me.memberId).toBe(lolaId);
    // The guest's tag after you stop acting: your own full view, never a 304.
    const guestTagAsYourself = await view(eventId, mark.cookie, { "if-none-match": lolaTag });
    expect(guestTagAsYourself.status).toBe(200);
    expect((await guestTagAsYourself.json()).me.memberId).toBe(mark.memberId);
    // Still acting for the guest, nothing changed: 304.
    expect((await view(eventId, mark.cookie, { ...actAs, "if-none-match": lolaTag })).status).toBe(304);
    // Another manager acting for the same guest gets a different tag.
    await container().events.setAdmin(mark.actorId, eventId, juan.memberId, { isAdmin: true });
    const juanAsLola = await tagOf(eventId, juan.cookie, actAs);
    const lolaTagNow = await tagOf(eventId, mark.cookie, actAs);
    expect(juanAsLola).not.toBe(lolaTagNow);
  });

  it("never answers an error conditionally", async () => {
    const tag = await tagOf(eventId, mark.cookie);
    const outsider = await signedIn();
    const notMember = await view(eventId, outsider.cookie, { "if-none-match": tag });
    expect(notMember.status).toBe(404);
    expect(notMember.headers.get("etag")).toBeNull();
    const signedOut = await view(eventId, null, { "if-none-match": "*" });
    expect(signedOut.status).toBe(401);
    expect(signedOut.headers.get("etag")).toBeNull();
    // Acting for someone who has their own phone is refused, tag or not.
    const refused = await view(eventId, mark.cookie, { "x-ateanne-act-as": juan.memberId, "if-none-match": tag });
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(refused.headers.get("etag")).toBeNull();
  });

  it("leaves routes that didn't opt in alone", async () => {
    const req = new NextRequest(`${origin()}/api/me`, { headers: { cookie: mark.cookie, "if-none-match": "*" } });
    const res = await getMe(req, { params: Promise.resolve({}) });
    expect(res.status).toBe(200);
    expect(res.headers.get("etag")).toBeNull();
    expect(res.headers.get("cache-control")).toBe(NO_STORE);
  });
});
