import { beforeAll, describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { GET as getEvent } from "@/app/api/events/[eventId]/route";
import { GET as getActivity } from "@/app/api/events/[eventId]/activity/route";
import { SESSION_COOKIE } from "@/server/auth/SessionManager";
import { config } from "@/server/config";
import { container } from "@/server/container";
import { prisma } from "@/server/db";
import { ACT_AS_HEADER } from "@/server/http/route";
import { eventWith, newActor, resetDb } from "./helpers";

const app = container();
const db = prisma();
beforeAll(() => resetDb(db));

async function read(eventId: string, actor?: string, asMemberId?: string, route = getActivity, etag?: string) {
  const headers = new Headers();
  if (actor) headers.set("cookie", `${SESSION_COOKIE}=${(await app.sessions.issue(actor)).token}`);
  if (asMemberId) headers.set(ACT_AS_HEADER, asMemberId);
  if (etag) headers.set("if-none-match", etag);
  const path = `/api/events/${eventId}${route === getActivity ? "/activity" : ""}`;
  return route(new NextRequest(config().APP_ORIGIN + path, { headers }), { params: Promise.resolve({ eventId }) });
}

describe("People → Activity", () => {
  it("keeps the list out of the event poll and returns only the latest 40 actions, with minimal attribution", async () => {
    const { owner, eventId, people } = await eventWith(app, ["Ana", "Luis"]);
    const start = Date.now() + 1000;
    await db.auditEvent.createMany({ data: Array.from({ length: 42 }, (_, i) => ({
      id: `action-${i}`, eventId, actorMemberId: people.Ana.memberId, type: "member.access_reissued",
      detail: { memberId: people.Luis.memberId, internal: "never display" }, createdAt: new Date(start + i),
    })) });
    const summary = await read(eventId, owner, undefined, getEvent);
    expect(summary.status).toBe(200);
    expect((await summary.json()).audit).toEqual([]);
    const history = await read(eventId, people.Luis.actorId);
    expect(history.status).toBe(200);
    expect(history.headers.get("cache-control")).toContain("no-store");
    const tag = history.headers.get("etag")!;
    const unchanged = await read(eventId, people.Luis.actorId, undefined, getActivity, tag);
    expect(unchanged.status).toBe(304);
    expect(await unchanged.text()).toBe("");
    expect((await read(eventId, owner, undefined, getActivity, tag)).status).toBe(200);
    const entries = await history.json();
    expect(entries).toHaveLength(40);
    expect(entries[0]).toEqual({
      id: "action-41", type: "member.access_reissued", actorMemberId: people.Ana.memberId,
      forMemberId: people.Luis.memberId, onBehalfOf: null, createdAt: new Date(start + 41).toISOString(),
    });
    expect(entries[39].id).toBe("action-2");
  });

  it("checks the session, active membership, event scope and guest policy on every read", async () => {
    const { owner, eventId, people } = await eventWith(app, ["Lia", "Ren"]);
    const guest = await app.events.addGuest(owner, eventId, { displayName: "Kai" });
    const other = await eventWith(app, ["Tina"]);
    const asGuest = { actorId: owner, asMemberId: guest.memberId };
    await app.events.updateMe(asGuest, eventId, { displayName: "Kay" });
    const response = await read(eventId, owner, guest.memberId);
    expect(response.status).toBe(200);
    expect(await response.json()).toContainEqual(expect.objectContaining({
      type: "member.renamed", actorMemberId: people.Lia.memberId, onBehalfOf: guest.memberId,
    }));
    expect((await read(eventId)).status).toBe(401);
    expect((await read(eventId, await newActor(app))).status).toBe(404);
    expect((await read(eventId, other.owner)).status).toBe(404);
    expect((await read(eventId, owner, other.people.Tina.memberId)).status).toBe(404);
    expect((await read(eventId, people.Ren.actorId, guest.memberId)).status).toBe(403);
    expect((await read(eventId, owner, people.Ren.memberId)).status).toBe(403);
    const previous = await read(eventId, people.Ren.actorId);
    await db.member.update({ where: { id: people.Ren.memberId }, data: { active: false } });
    expect((await read(eventId, people.Ren.actorId, undefined, getActivity, previous.headers.get("etag")!)).status).toBe(404);
  });
});
