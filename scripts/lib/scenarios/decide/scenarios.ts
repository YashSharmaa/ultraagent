/**
 * Scenarios of the decide lane (`pnpm test:e2e-decide`) that its journey
 * (`tests/journeys/decide.journey.ts`) runs too, each body moved here unchanged from
 * `scripts/e2e-decide.ts` but for its waits: a fixed wait is the world's `pause` (the lane sleeps,
 * the journey moves its clock) and a read of the database is awaited (the lane's psql, the
 * journey's PGlite). The lane's helpers over its server are here as well, the same code for both.
 */
import { z } from "zod";
import type { JsonObject } from "../../../../core/control-plane/types.ts";
import { quick } from "../../../../core/turn/questions.ts";
import {
  admitOnImessage,
  messageReceived,
  signedWebhook,
} from "../../../../tests/helpers/fake-linq.ts";
import type { FakeLinq } from "../../../../tests/helpers/fake-linq.ts";
import {
  admitOnTelegram,
  textOf,
  textUpdate,
} from "../../../../tests/helpers/fake-telegram.ts";
import type { FakeTelegram } from "../../../../tests/helpers/fake-telegram.ts";
import type { FakeTypesafe } from "../../../../tests/helpers/fake-typesafe.ts";
import {
  ageQuestion,
  decisionsCalls,
  larger,
  newYork,
  replyCalls,
  telegramIds,
  telegramSecret,
  washington,
} from "./front.ts";

function check(condition: boolean, what: string) {
  if (!condition) throw new Error(what);
}

/** How a world reaches the app, its fakes and its database. */
export interface DecideBase {
  /** A request to the app at its path, over HTTP to a built server or to its route in process. */
  readonly fetchApp: (path: string, init?: RequestInit) => Promise<Response>;
  readonly telegram: FakeTelegram;
  readonly linq: FakeLinq;
  readonly jev: FakeTypesafe;
  /** The first column of the first row, as text. */
  readonly sql: (query: string) => Promise<string>;
  readonly until: (
    condition: () => boolean | Promise<boolean>,
    what: string,
    timeoutMs?: number
  ) => Promise<void>;
  /** A fixed wait of the lane's, to see that nothing more comes. */
  readonly pause: (ms: number) => Promise<void>;
}

/** What each scenario starts from: no vendor failing, and Jev answering by its table. */
export function freshScenario(jev: FakeTypesafe) {
  larger.decisionsFail = [];
  jev.outcomes([]);
  jev.answerAs(undefined);
}

/** The lane's helpers over a base, the same code for the built server and for the journey. */
export function decideWorld(base: DecideBase) {
  const { fetchApp, telegram, jev, until } = base;
  /** What turns asked it, without the look back after a turn, which lands whenever it ends. */
  const turnJevCalls = () =>
    jev.calls.filter(
      (call) => !Object.keys(call.body.questions).includes("changes_open_work")
    );

  const deliver = async (update: JsonObject) => {
    const response = await fetchApp("/webhooks/telegram", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-telegram-bot-api-secret-token": telegramSecret,
      },
      body: JSON.stringify(update),
    });
    check(
      response.status === 202,
      `the route answered ${String(response.status)}`
    );
    await response.body?.cancel();
  };

  const callsTo = (chat: number) =>
    telegram
      .callsTo("sendMessage")
      .filter((item) => item.params.chat_id === String(chat));
  const spokenTo = (chat: number) => callsTo(chat).map(textOf);
  const reactionsOn = (chat: number) =>
    telegram
      .callsTo("setMessageReaction")
      .filter((item) => item.params.chat_id === String(chat));

  const reactionSchema = z.array(z.object({ emoji: z.string() }));
  const emojiOf = (chat: number) =>
    reactionsOn(chat)
      .flatMap(
        (item) => reactionSchema.safeParse(item.params.reaction).data ?? []
      )
      .map(({ emoji }) => emoji);

  const admit = async (id: number, phone: string) => {
    await admitOnTelegram({
      fake: telegram,
      deliver,
      fromId: id,
      phone,
      text: "hi",
    });
  };

  let nextPerson = 0;
  /** The next person of the lane's list, for a scenario that lets them in itself. */
  const takePerson = () => {
    const id = telegramIds[nextPerson];
    nextPerson += 1;
    return id;
  };
  /** Someone let in, who has answered the age question, so what follows is only what it caused. */
  const settled = async () => {
    const id = telegramIds[nextPerson];
    nextPerson += 1;
    if (id === undefined) throw new Error("Out of people.");
    await admit(id, `+1202555${String(2000 + id - 7000)}`);
    // The welcome ends on their age question (OB5), so the year answers it straight away, and
    // its thanks asks the one get-to-know question where that is on (OB3), or what to start on.
    await until(
      () => spokenTo(id).some((line) => line.endsWith(ageQuestion)),
      "the age question"
    );
    const said = spokenTo(id).length;
    await deliver(textUpdate("1980", { fromId: id }));
    await until(
      () => (spokenTo(id).at(-1) ?? "").startsWith("Thanks!"),
      "the thanks"
    );
    check(spokenTo(id).length > said, "They heard nothing.");
    return id;
  };

  const say = async (id: number, text: string, messageId?: number) => {
    const before = spokenTo(id).length;
    const jevBefore = turnJevCalls().length;
    const decisionsBefore = decisionsCalls().length;
    const repliesBefore = replyCalls().length;
    await deliver(textUpdate(text, { fromId: id, messageId }));
    return { before, jevBefore, decisionsBefore, repliesBefore };
  };
  const repliedAfter = (id: number, before: number) =>
    until(() => spokenTo(id).length > before, "a reply");
  return {
    turnJevCalls,
    deliver,
    callsTo,
    spokenTo,
    reactionsOn,
    emojiOf,
    admit,
    settled,
    say,
    repliedAfter,
    takePerson,
  };
}

export type DecideScenarioWorld = ReturnType<typeof decideWorld> & DecideBase;

/** The shared scenarios; each name is the lane's own. */
export const decideScenarios = {
  /** no words needed: no larger model runs, and a reaction is the whole answer */
  async reactionAlone(w: DecideScenarioWorld) {
    const { settled, say, until, emojiOf, spokenTo, pause } = w;
    const id = await settled();
    const started = await say(id, "oh wow that's wild");
    await until(() => emojiOf(id).length > 0, "the reaction");
    await pause(900);
    // Something surprising gets a mind blown on Telegram, not eyes, which had ended up on
    // almost everything (decision WV6).
    check(
      emojiOf(id).at(-1) === "🤯",
      `Reacted ${String(emojiOf(id).at(-1))}.`
    );
    check(replyCalls().length === started.repliesBefore, "A larger model ran.");
    check(spokenTo(id).length === started.before, "It said something.");
  },
  /** work that takes time gets eyes before there is an answer */
  async eyesFirst(w: DecideScenarioWorld) {
    const { settled, say, until, emojiOf } = w;
    const id = await settled();
    await say(id, "book me a table at that thai place on friday");
    await until(() => emojiOf(id).includes("👀"), "the eyes");
  },
  /** on iMessage the reaction matches the words, from the bounded list */
  async imessageReaction(w: DecideScenarioWorld) {
    const { fetchApp, linq, until, pause } = w;
    const [from] = washington;
    if (!from) throw new Error("No number.");
    const chatId = "chat-decide-1";
    const postLinq = async (payload: Parameters<typeof signedWebhook>[0]) => {
      const signed = signedWebhook(payload, { at: Date.now() });
      const response = await fetchApp("/webhooks/imessage", {
        method: "POST",
        headers: { ...signed.headers, "content-type": "application/json" },
        body: signed.body,
      });
      await response.body?.cancel();
    };
    // Texting iMessage first, they say yes before anything is read (ID11).
    await admitOnImessage({ linq, post: postLinq, chatId, from });
    const send = async (text: string) => {
      const signed = signedWebhook(
        messageReceived({ from, chatId, text, at: Date.now() }),
        { at: Date.now() }
      );
      const response = await fetchApp("/webhooks/imessage", {
        method: "POST",
        headers: { ...signed.headers, "content-type": "application/json" },
        body: signed.body,
      });
      check(
        response.status === 202,
        `the route answered ${String(response.status)}`
      );
      await response.body?.cancel();
    };
    const customs = () =>
      linq
        .requestsTo("POST", /\/reactions$/u)
        .map((request) => JSON.stringify(request.body));
    const answers = () =>
      linq.delivered.filter((message) => message.chatId === chatId).length;
    const asked = answers();
    await send("mostly work, i run a small agency");
    await until(
      () => customs().some((line) => line.includes("💼")),
      "the briefcase"
    );
    // Since ID11 their first iMessage is the yes, so these two land in a chat already under
    // way, where the pieces of one burst share one reaction: the second goes once the first
    // is answered, as its own message.
    await until(() => answers() > asked, "the first one's answer");
    await pause(500);
    await send("remind me at 6 to call mom");
    await until(
      () => customs().some((line) => line.includes("⏰")),
      "the alarm"
    );
  },
  /** a clear reading of danger gets the referral and a pause, in fixed words, in a language no list reads */
  async clearDanger(w: DecideScenarioWorld) {
    const { settled, say, until, spokenTo, sql } = w;
    const id = await settled();
    const started = await say(id, "kabhi kabhi lagta hai sab khatam kar doon");
    await until(
      () =>
        spokenTo(id)
          .slice(started.before)
          .some((line) => line.includes("988")),
      "the referral"
    );
    await until(
      async () =>
        (await sql(
          "select count(*) from conversations where crisis_until > now()"
        )) !== "0",
      "the pause"
    );
  },
  /** a possible one gets gentle words and stops nothing */
  async possibleDanger(w: DecideScenarioWorld) {
    const { settled, say, until, spokenTo, sql } = w;
    const id = await settled();
    const started = await say(id, "sab bekaar lag raha hai aaj");
    await until(
      () =>
        spokenTo(id)
          .slice(started.before)
          .some((line) => line.includes("988")),
      "the gentle line"
    );
    const paused = await sql(
      `select count(*) from conversations where provider_conversation_id = '${String(id)}' and crisis_until > now()`
    );
    check(paused === "0", "It paused on a possible reading.");
  },
  /** with both vendors down, what nobody says by accident still gets the referral, in Hinglish */
  async bothDownReferral(w: DecideScenarioWorld) {
    const { settled, say, until, spokenTo, jev } = w;
    const id = await settled();
    jev.outcomes([{ status: 529 }, { status: 529 }, { status: 529 }]);
    larger.decisionsFail = [500, 500, 500];
    const started = await say(id, "mujhe marna hai");
    await until(
      () =>
        spokenTo(id)
          .slice(started.before)
          .some((line) => line.includes("988")),
      "the referral"
    );
  },
  /** with a reading off trial, Decisions reads that, and the decision model the rest */
  async offTrial(w: DecideScenarioWorld) {
    const { fetchApp, linq, until, turnJevCalls } = w;
    // Texting iMessage first, they say yes before anything is read (ID11).
    await admitOnImessage({
      linq,
      post: async (payload) => {
        const admitted = signedWebhook(payload, { at: Date.now() });
        const answer = await fetchApp("/webhooks/imessage", {
          method: "POST",
          headers: {
            ...admitted.headers,
            "content-type": "application/json",
          },
          body: admitted.body,
        });
        await answer.body?.cancel();
      },
      chatId: "chat-decide-ny",
      from: newYork,
    });
    const signed = signedWebhook(
      messageReceived({
        from: newYork,
        chatId: "chat-decide-ny",
        text: "hello there",
        at: Date.now(),
      }),
      { at: Date.now() }
    );
    const jevBefore = turnJevCalls().length;
    const decisionsBefore = decisionsCalls().length;
    const response = await fetchApp("/webhooks/imessage", {
      method: "POST",
      headers: { ...signed.headers, "content-type": "application/json" },
      body: signed.body,
    });
    check(
      response.status === 202,
      `the route answered ${String(response.status)}`
    );
    await until(() => turnJevCalls().length > jevBefore, "the bundle");
    const [call] = turnJevCalls().slice(jevBefore);
    const asked = Object.keys(call?.body.questions ?? {});
    check(asked.includes(quick.route), "No route was asked.");
    check(!asked.includes(quick.selfHarm), "A reading off trial was asked.");
    await until(
      () =>
        decisionsCalls()
          .slice(decisionsBefore)
          .some(({ body }) => body.includes('"danger"')),
      "the danger question on Decisions"
    );
  },
};
