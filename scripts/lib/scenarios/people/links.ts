/**
 * Links in the people-messaging lane (plan 1.1, 1.2, 1.6): a handle at the door with no model, a
 * request by handle that the receiver answers with one tap, "who am I connected to" at the door,
 * and mute and block. Made-up people only. The request card goes from the minute sweep (A9), so
 * each request is followed by one.
 */
import { textOf } from "../../../../tests/helpers/fake-telegram.ts";
import { call, say } from "./world.ts";
import type { PeopleWorld, Person, TelegramPerson } from "./world.ts";

/**
 * The asker is told "... accepted": at once, or, where they wrote in the last few minutes, held
 * for them by the bot's own rule never to talk over someone (`interruptGapMs`), and sent by the
 * sweep once they pause. Either is the line owed; neither is a lost one.
 */
/**
 * A card from the minute sweep. A card is a person's request (PXI18): an open turn of the
 * receiver's holds it a minute at most (`busyHoldMs`), so the sweep runs again until it comes.
 */
export async function cardReaches(
  world: PeopleWorld,
  to: Person,
  card: RegExp
) {
  const deadline = Date.now() + 90_000;
  /* oxlint-disable eslint/no-await-in-loop -- A sweep, a wait, then another sweep. */
  for (;;) {
    await world.sweep();
    try {
      return await world.hears(to, card, 10_000);
    } catch (error) {
      if (Date.now() > deadline) throw error;
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
}

export async function toldAccepted(world: PeopleWorld, asker: Person) {
  const chat = asker.kind === "telegram" ? String(asker.id) : asker.chatId;
  try {
    await world.hears(asker, /accepted/u, 5_000);
  } catch {
    world.check(
      world.sql(
        `select count(*) from circle_pending where key like 'pa:%' and text like '%accepted%' and user_id = (select user_id from conversations where provider_conversation_id = '${chat}' limit 1)`
      ) === "1",
      "the accepted line is said or held for the asker"
    );
  }
}

/** The nothing-useful line a turn ends on when its work reached nobody (`empty_after_work`). */
const nothingUseful = /came back with nothing useful/u;

/**
 * What one message of theirs got back, from `from` on, once a new line matching `line` has come and
 * the turn has had time to settle: exactly one message of ours, and never the nothing-useful line
 * (PX15, the founder's 4 December chat). `besides` are lines that come on their own clock (an
 * accepted line from the other person's tap), not this turn's.
 */
async function oneMessageFor(
  world: PeopleWorld,
  person: Person,
  from: number,
  line: RegExp,
  besides?: RegExp
) {
  const deadline = Date.now() + 40_000;
  /* oxlint-disable eslint/no-await-in-loop -- A poll checks, then waits, then checks again. */
  while (
    !world
      .said(person)
      .slice(from)
      .some((said) => line.test(said)) &&
    Date.now() < deadline
  ) {
    await world.sleep(100);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  await world.sleep(4_000);
  const said = world
    .said(person)
    .slice(from)
    .filter((each) => besides === undefined || !besides.test(each));
  world.check(
    said.some((each) => line.test(each)),
    `the turn's answer came (${String(line)})`
  );
  world.check(
    !said.some((each) => nothingUseful.test(each)),
    `never "came back with nothing useful" (${said.join(" | ")})`
  );
  world.check(
    said.length === 1,
    `one message of ours for their one (${said.join(" | ")})`
  );
}

/**
 * "add @dhruv", the card, and their Accept: the link every later scenario stands on. The scripted
 * model stays silent after the tool, as the real one does when told its words went (PX15).
 */
export async function connect(
  world: PeopleWorld,
  from: TelegramPerson,
  to: TelegramPerson,
  handle: string
) {
  world.script.push(call(/^people-request$/u, { to: `@${handle}` }), say(""));
  await world.write(from, `add @${handle}`);
  await world.hears(from, /I've asked/u);
  await cardReaches(world, to, /wants to connect/u);
  await world.tap(to, /accept/iu);
  await world.hears(to, /You're connected with/u);
  await toldAccepted(world, from);
}

export async function linkScenarios(world: PeopleWorld) {
  const { yash, dhruv } = world;

  await world.scenario(
    "a handle is taken at the door, with no model",
    async () => {
      const before = world.modelSaw.length;
      await world.write(yash, "my handle is yash");
      await world.hears(yash, /You're @?yash now/u);
      await world.write(dhruv, "my handle is dhruv");
      await world.hears(dhruv, /You're @?dhruv now/u);
      world.check(world.modelSaw.length === before, "no model was asked");
      world.check(
        world.sql("select count(*) from at_names where freed_at is null") ===
          "2",
        "two live handles"
      );
    }
  );

  await world.scenario(
    "a request by handle, one tap to accept, and both told",
    async () => {
      const from = world.said(yash).length;
      await connect(world, yash, dhruv, "dhruv");
      // The live journey (PX15): "add @dhruv" ends in one message, the tool's own, with the model
      // silent, and the accepted line comes on Dhruv's tap.
      await oneMessageFor(world, yash, from, /I've asked/u, /accepted/u);
      world.check(
        world.sql(
          "select count(*) from circle_scopes where scope = 'messages' and viewer_yes_at is not null"
        ) === "2",
        "a live messages scope each way"
      );
    }
  );

  await world.scenario(
    "tell dhruv ..., with the model silent, ends in one message: the countdown says what went (PX15, PX16)",
    async () => {
      const from = world.said(yash).length;
      const edits = world.sentTo(yash, "editMessageText").length;
      world.script.push(
        call(/^people-say$/u, {
          to: "dhruv",
          words: "share the doc again",
        }),
        say("")
      );
      await world.write(yash, "Tell Dhruv to share the doc again");
      await world.hears(dhruv, /share the doc again/u, world.undoMs + 15_000);
      await world.sleep(4_000);
      const said = world.said(yash).slice(from);
      world.check(
        !said.some((each) => nothingUseful.test(each)),
        `never "came back with nothing useful" (${said.join(" | ")})`
      );
      world.check(
        said.length === 1,
        `one message of ours for their one (${said.join(" | ")})`
      );
      const edited = world
        .sentTo(yash, "editMessageText")
        .slice(edits)
        .map((each) => textOf(each));
      world.check(
        edited.some((text) => /Sent to dhruv/iu.test(text)),
        `the countdown ends as "Sent to dhruv." (${edited.join(" | ")})`
      );
      world.check(
        !edited.some((text) => /^Sent\.$/u.test(text)),
        'never the countdown\'s bare "Sent." beside it'
      );
    }
  );

  await world.scenario(
    "a request to a name nobody holds, then the fresh ask once it is held, reaches its holder (PX17)",
    async () => {
      const { asha } = world;
      let from = world.said(yash).length;
      world.script.push(call(/^people-request$/u, { to: "@asha.px" }), say(""));
      await world.write(yash, "add @asha.px");
      await oneMessageFor(world, yash, from, /I've asked/u);
      // Nobody holds it: the sweep owes nobody a card.
      const ashaFrom = world.said(asha).length;
      await world.sweep();
      await world.hearsNothing(asha, /wants to connect/u, ashaFrom, 3_000);
      world.check(
        world.sql(
          "select count(*) from circle_requests where name_key = 'asha.px' and to_user_id is null"
        ) === "1",
        "kept by name, with nobody to reach"
      );
      await world.write(asha, "my handle is asha.px");
      await world.hears(asha, /You're @?asha\.px now/u);
      from = world.said(yash).length;
      world.script.push(call(/^people-request$/u, { to: "@asha.px" }), say(""));
      await world.write(yash, "add @asha.px");
      await oneMessageFor(world, yash, from, /I've asked/u);
      await cardReaches(world, asha, /wants to connect/u);
      world.check(
        world.sql(
          "select count(*) from circle_requests where name_key = 'asha.px' and to_user_id is null and state = 'void'"
        ) === "1",
        "the nameless one set aside, never delivered"
      );
    }
  );

  await world.scenario(
    "a handle typed as shown, with no @, reaches its holder; a plain name still does not (PX23)",
    async () => {
      const { asha } = world;
      // Asha holds "asha.px" since the scenario above; Telegram would show it bare, and Dhruv types
      // it so. The model calls it as typed.
      let from = world.said(dhruv).length;
      world.script.push(call(/^people-request$/u, { to: "asha.px" }), say(""));
      await world.write(dhruv, "add asha.px");
      await oneMessageFor(world, dhruv, from, /I've asked/u);
      world.check(
        !world
          .said(dhruv)
          .slice(from)
          .some((line) => /can't find asha\.px/u.test(line)),
        'never "I can\'t find asha.px among your people"'
      );
      await cardReaches(world, asha, /dhruv.*wants to connect/iu);
      world.check(
        world.sql(
          "select count(*) from circle_requests where name_key = 'asha.px' and to_user_id is not null and from_user_id = (select user_id from conversations where provider_conversation_id = '" +
            String(dhruv.id) +
            "' limit 1)"
        ) === "1",
        "asked by the handle, to its holder"
      );
      // A plain first name, with an "@" only the model put there, is still no handle (PX17).
      from = world.said(dhruv).length;
      world.script.push(call(/^people-request$/u, { to: "@asha" }), say(""));
      await world.write(dhruv, "add asha");
      await oneMessageFor(
        world,
        dhruv,
        from,
        /can't find asha among your people/u
      );
    }
  );

  await world.scenario("who am I connected to, at the door", async () => {
    const before = world.modelSaw.length;
    await world.write(yash, "who am I connected to");
    await world.hears(yash, /Connected: dhruv/u);
    world.check(world.modelSaw.length === before, "no model was asked");
  });

  await world.scenario(
    "mute: Dhruv's lines to Yash come in without a sound",
    async () => {
      world.script.push(
        call(/^people-change$/u, { person: "dhruv", action: "mute" }),
        say("done")
      );
      await world.write(yash, "mute dhruv");
      await world.hears(yash, /Muted dhruv/u);
      world.script.push(
        call(/^people-say$/u, { to: "yash", words: "quiet one" }),
        say("ok")
      );
      await world.write(dhruv, "tell yash quiet one");
      await world.sleep(world.undoMs + 2_000);
      await world.hears(yash, /quiet one/u);
      const line = world
        .sentTo(yash)
        .findLast((sent) => JSON.stringify(sent.params).includes("quiet one"));
      world.check(line?.notified === false, "it went silently");
      world.script.push(
        call(/^people-change$/u, { person: "dhruv", action: "unmute" }),
        say("done")
      );
      await world.write(yash, "unmute dhruv");
      await world.hears(yash, /dhruv is unmuted/u);
    }
  );
}

/** Block last: it ends the link the other scenarios use. */
export async function blockScenario(world: PeopleWorld) {
  const { yash, dhruv } = world;
  await world.scenario(
    "block: the link goes, and Yash's next line reaches nobody",
    async () => {
      world.script.push(
        call(/^people-change$/u, { person: "yash", action: "block" }),
        say("done")
      );
      await world.write(dhruv, "block yash");
      await world.hears(dhruv, /Blocked\./u);
      const from = world.said(dhruv).length;
      world.script.push(
        call(/^people-say$/u, { to: "dhruv", words: "are you there?" }),
        say("ok")
      );
      await world.write(yash, "tell dhruv are you there?");
      // The uniform answer (PX13): nothing in it says a block happened.
      await world.hears(yash, /not connected to dhruv/u);
      await world.hearsNothing(dhruv, /are you there/u, from, world.undoMs);
    }
  );
}
