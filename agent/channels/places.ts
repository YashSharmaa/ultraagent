/**
 * The web's People and Invites (the founder, 2026-11-26; decisions WD5 to WD7), beside the web
 * account (`agent/channels/account.ts`) and in its session: a browser is someone only through a
 * confirmed session of a person still through the door (`webPersonOf`). Served by the agent's
 * server, because only this side may reach a chat and the composition.
 *
 * - `GET /account/people`: requests waiting for them (a person's, whose card reached them; an AI
 *   agent's, by its verified address alone), their trusted people, their link to connect, and agent
 *   to agent with its state.
 * - `POST /account/people/answer`: Accept or Not now on a person's request, through the card's own
 *   taps (`answerFromWeb`); Decline on an agent's, as the chat's decline does (`answerRequest`).
 * - `POST /account/people/link`: a new link to connect, the old one stopping at once.
 * - `POST /account/people/agents`: Pause (their agent address off, at once) or Turn on (a new one).
 * - `GET /account/invites`: a founder's invite link and its count, or why there is none (WD6).
 * - `POST /account/invites/link`: a founder's new invite link, the old one stopping at once (WD18).
 *
 * Every form posts to our own origin and is refused from anywhere else (FCO6), each is counted per
 * address, and nothing here logs a number, a code, a link or anything a form sent.
 */
import { defineChannel, GET, POST } from "eve/channels";
import { openDoor } from "@compose/door";
import { productionComposition } from "@compose/production";
import { placesCopy } from "@config/copy";
import { agentProtocols, webPlaces } from "@config/settings";
import { taskIdPattern } from "@core/agent-protocols/a2a";
import { peerLabelOf } from "@core/agent-protocols/telegram-bots";
import { featureOnIn, ownEntry } from "@core/control-plane/decide";
import { errorTagOf } from "@core/telemetry/sanitize";
import { db } from "@db";
import {
  answerRequest,
  handleOf,
  requestsOf,
  turnHandleOff,
  turnHandleOn,
} from "@db/services/agent-peers";
import { linksOf } from "@db/services/circles";
import { atNameOf } from "@db/services/people";
import {
  ensurePersonalLink,
  renewPersonalLink,
} from "@db/services/personal-links";
import { takeRequestSlot } from "@db/services/request-windows";
import { publicWebOrigin } from "@shared/environment/origin";
import { sourceOf } from "@shared/identity/request-source";
import { invitesViewOf, renewInviteLink } from "@agent/lib/account/invites";
import { invitesScreen, peopleScreen } from "@agent/lib/account/places";
import type { PersonRequest } from "@agent/lib/account/places";
import {
  formOf,
  fromOurPage,
  refused,
  seeOther,
} from "@agent/lib/account/requests";
import { webPersonOf } from "@agent/lib/account/web";
import type { WebPerson } from "@agent/lib/account/web";
import { answerFromWeb, requestsFor } from "@agent/lib/circles/people";
import { logFailure } from "@agent/lib/messaging/trace";

const people = "peopleMessaging";
const agents = "a2aInbound";

/** A signed-in person, or the sign-in screen in their way. */
async function signedIn(request: Request) {
  return (await webPersonOf(request.headers)) ?? seeOther("/account/signin");
}

async function allowed(request: Request) {
  return takeRequestSlot(db, {
    ...webPlaces.limits.form,
    door: "account_places",
    source: sourceOf(request, "account_places"),
    now: Date.now(),
  }).catch(() => false);
}

const busy = () =>
  new Response(null, { status: 429, headers: { "cache-control": "no-store" } });

/** The switches as they stand for this person's market now. Unknown is off. */
async function switchesOf(person: WebPerson) {
  const { plane } = await productionComposition.source.effective();
  return {
    plane,
    people: featureOnIn(plane, person.market, people),
    agents: featureOnIn(plane, person.market, agents),
  };
}

/**
 * Their link to connect as something to send: the bot's link with the code as its start, where the
 * chat app's door makes one and the app is on in their market, with the code beside it for someone
 * who chats with us on an app with no start links (WD16); else the code itself, to send.
 */
async function connectOfferOf(
  person: WebPerson,
  plane: Awaited<ReturnType<typeof switchesOf>>["plane"],
  code: string
) {
  const telegramOn =
    ownEntry(plane.markets, person.market)?.channels.telegram?.enabled === true;
  const door = telegramOn
    ? await openDoor(productionComposition, "telegram").catch(() => undefined)
    : undefined;
  const reach = await door
    ?.reachLink?.({ market: "door", signal: AbortSignal.timeout(3000) })
    .catch(() => undefined);
  if (reach?.startsWith("https://") === true) {
    const link = new URL(reach);
    link.searchParams.set("start", code);
    return { kind: "link", value: link.toString(), code } as const;
  }
  return { kind: "code", value: code } as const;
}

const noteOf = (done: string | null) => {
  const lines = placesCopy.people.done;
  switch (done) {
    case "accepted":
      return lines.accepted;
    case "not_now":
      return lines.notNow;
    case "declined":
      return lines.declined;
    case "gone":
      return lines.gone;
    case "link":
      return lines.linkNew;
    case "paused":
      return lines.paused;
    case "on":
      return lines.on;
    default:
      return undefined;
  }
};

async function showPeople(request: Request) {
  const person = await signedIn(request);
  if (person instanceof Response) return person;
  const now = Date.now();
  const on = await switchesOf(person);
  const [circle, fromAgents, links, handle, own] = await Promise.all([
    on.people
      ? requestsFor(person.userId, now).catch((cause: unknown) => {
          logFailure("people page", cause);
          return [];
        })
      : [],
    on.agents
      ? requestsOf(db, {
          userId: person.userId,
          now: new Date(now),
          limit: 20,
          waitingOnly: true,
        }).catch(() => [])
      : [],
    linksOf(db, person.userId).catch(() => []),
    on.agents
      ? handleOf(db, person.userId, new Date(now)).catch(() => undefined)
      : undefined,
    // Their own people handle, which a first request may have given them in passing (PX18).
    on.people
      ? atNameOf(db, person.userId).then(
          (held) => (held === undefined ? "" : `@${held.name}`),
          () => undefined
        )
      : undefined,
  ]);
  const requests: PersonRequest[] = [
    ...circle.map((each) => ({
      kind: "person" as const,
      id: each.id,
      from: each.from,
    })),
    ...fromAgents.map((each) => ({
      kind: "agent" as const,
      id: each.taskId,
      host: peerLabelOf(each.peerOrigin),
    })),
  ];
  const connect = on.people
    ? await connectOfferOf(
        person,
        on.plane,
        await ensurePersonalLink(db, {
          kind: "connect",
          userId: person.userId,
          now: new Date(now),
          days: webPlaces.connectLinkDays,
        })
      )
    : ({ kind: "off" } as const);
  return peopleScreen({
    requests,
    trusted: links.map((link) => link.called),
    connect,
    agents: on.agents ? (handle === undefined ? "off" : "on") : "not_here",
    note: noteOf(new URL(request.url).searchParams.get("done")),
    handle: own,
  });
}

/** A person's request by its short id, or an agent's by its task id; anything else is nothing. */
const shortIdPattern = /^[a-f0-9]{12}$/u;

async function answer(request: Request) {
  if (!fromOurPage(request)) return refused();
  const person = await signedIn(request);
  if (person instanceof Response) return person;
  if (!(await allowed(request))) return busy();
  const form = await formOf(request);
  const kind = form?.get("kind");
  const id = form?.get("id") ?? "";
  const yes = form?.get("answer") === "yes";
  const on = await switchesOf(person);
  const now = Date.now();
  if (kind === "person" && on.people && shortIdPattern.test(id)) {
    const done = await answerFromWeb({
      userId: person.userId,
      id,
      answer: yes ? "yes" : "no",
      now,
    });
    return seeOther(`/account/people?done=${done}`);
  }
  // An agent's request is only declined here: an answer has words, which are written in the chat,
  // where the person says yes to them exactly.
  if (kind === "agent" && on.agents && !yes && taskIdPattern.test(id)) {
    const done = await answerRequest(db, {
      userId: person.userId,
      taskId: id,
      reply: undefined,
      now: new Date(now),
    });
    return seeOther(
      `/account/people?done=${done === undefined || done === "answered" ? "gone" : "declined"}`
    );
  }
  return seeOther("/account/people");
}

async function newLink(request: Request) {
  if (!fromOurPage(request)) return refused();
  const person = await signedIn(request);
  if (person instanceof Response) return person;
  if (!(await allowed(request))) return busy();
  if (!(await switchesOf(person)).people) return seeOther("/account/people");
  await renewPersonalLink(db, {
    kind: "connect",
    userId: person.userId,
    now: new Date(),
    days: webPlaces.connectLinkDays,
  });
  return seeOther("/account/people?done=link");
}

/** Pause takes their agent address away at once; Turn on makes a new one, as the chat does. */
async function switchAgents(request: Request) {
  if (!fromOurPage(request)) return refused();
  const person = await signedIn(request);
  if (person instanceof Response) return person;
  if (!(await allowed(request))) return busy();
  if (!(await switchesOf(person)).agents) return seeOther("/account/people");
  const to = (await formOf(request))?.get("to");
  if (to === "off") {
    await turnHandleOff(db, person.userId);
  } else if (to === "on") {
    await turnHandleOn(db, {
      userId: person.userId,
      now: new Date(),
      days: agentProtocols.a2a.handleDays,
    });
  } else {
    return seeOther("/account/people");
  }
  return seeOther(`/account/people?done=${to === "off" ? "paused" : "on"}`);
}

async function showInvites(request: Request) {
  const person = await signedIn(request);
  if (person instanceof Response) return person;
  // The link goes wherever they send it, so only on the sign-up page's public address (LK6).
  return invitesScreen(
    await invitesViewOf(person, publicWebOrigin()),
    new URL(request.url).searchParams.get("done") === "link"
      ? placesCopy.invites.linkNew
      : undefined
  );
}

/** A founder's new invite link, the old one stopping at once (WD18); nothing for anyone else. */
async function newInviteLink(request: Request) {
  if (!fromOurPage(request)) return refused();
  const person = await signedIn(request);
  if (person instanceof Response) return person;
  if (!(await allowed(request))) return busy();
  if (!(await renewInviteLink(person))) return seeOther("/account/invites");
  return seeOther("/account/invites?done=link");
}

/** Each route, and the same quiet failure for any of them: nothing it held is logged. */
function guarded(name: string, run: (request: Request) => Promise<Response>) {
  return async (request: Request) => {
    try {
      return await run(request);
    } catch (cause) {
      console.error(`[places] ${name}: ${errorTagOf(cause)}`);
      return new Response(null, {
        status: 503,
        headers: { "cache-control": "no-store", "content-type": "text/plain" },
      });
    }
  };
}

export default defineChannel({
  routes: [
    GET("/account/people", guarded("people", showPeople)),
    POST("/account/people/answer", guarded("answer", answer)),
    POST("/account/people/link", guarded("link", newLink)),
    POST("/account/people/agents", guarded("agents", switchAgents)),
    GET("/account/invites", guarded("invites", showInvites)),
    POST("/account/invites/link", guarded("invite link", newInviteLink)),
  ],
});
