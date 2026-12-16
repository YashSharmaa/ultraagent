/**
 * Messages in the people-messaging lane (plan 1.3, 1.5, 1.6): a plain line after the undo, a
 * Telegram swipe reply and a Linq reply in the window, each read by Jev as written to the sender, a
 * question for one's own agent that is never relayed, a group made, joined, messaged and replied
 * in, and "forget what I sent" with its count. Made-up people only.
 */
import { cardReaches, toldAccepted } from "./links.ts";
import { call, say } from "./world.ts";
import type { PeopleWorld } from "./world.ts";
import { openedRows } from "../../sealed-reads.ts";

export async function messageScenarios(world: PeopleWorld) {
  const { yash, dhruv, asha } = world;

  await world.scenario(
    "a plain line goes after the undo, framed, under its own key",
    async () => {
      world.script.push(
        call(/^people-say$/u, {
          to: "dhruv",
          words: "I'm running 10 minutes late",
        }),
        say("ok")
      );
      await world.write(yash, "tell @dhruv I'm running 10 minutes late");
      await world.hears(yash, /Sending in 20 s/u);
      await world.sleep(world.undoMs + 2_000);
      // The countdown ends as the outcome itself, the turn's one message (PX16).
      await world.hearsAsEdit(yash, /Sent to dhruv/u);
      const line = await world.hears(dhruv, /running 10 minutes late/u);
      world.check(line.startsWith("↪ Yash:\n"), `the frame: ${line}`);
      world.check(
        world.sql(
          "select count(*) from conversation_messages where idempotency_key like 'proactive:px:%'"
        ) !== "0",
        "the receiver's copy is under a px key"
      );
    }
  );

  await world.scenario(
    "a Telegram swipe reply, read as written to Yash, goes back after the undo",
    async () => {
      world.replyChance = 0.97;
      const repliedTo = Number(
        world.sql(
          `select m.provider_message_id from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${String(dhruv.id)}' and m.idempotency_key like 'proactive:px:%' order by m.id desc limit 1`
        )
      );
      world.check(repliedTo > 0, "the line Dhruv swipes on");
      await world.write(dhruv, "no worries", {
        reply_to_message: {
          message_id: repliedTo,
          date: 1_793_800_000,
          chat: { id: dhruv.id, type: "private" },
          from: { id: 1, is_bot: true, first_name: "Bot" },
          text: "↪ Yash:\nI'm running 10 minutes late",
        },
      });
      await world.sleep(world.undoMs + 2_000);
      await world.hears(yash, /↪ dhruv:\nno worries/u);
    }
  );

  await world.scenario(
    "a question for his own agent is never relayed, and uses the line as data",
    async () => {
      world.replyChance = 0.05;
      const from = world.said(yash).length;
      world.script.push(say("He means he'll be about 10 minutes late."));
      await world.write(dhruv, "what does he mean by 10?");
      await world.hears(dhruv, /about 10 minutes late/u);
      await world.hearsNothing(yash, /what does he mean/u, from, world.undoMs);
      const seen = world.modelSaw.at(-1) ?? "";
      world.check(
        !/You said: ↪/u.test(seen) &&
          !/on your own[^\n]*\n[^\n]*running/u.test(seen),
        "the line reached his model as Yash's words, not ours"
      );
    }
  );

  await world.scenario(
    "a reading under the reply line, though over the old one, is never relayed (QWD2)",
    async () => {
      // people.reply.readAt is 0.92 since QWD2: a reading of 0.9, which 0.85 relayed, now goes
      // to his own turn.
      world.replyChance = 0.9;
      const from = world.said(yash).length;
      world.script.push(say("Want me to tell Yash you're at the cafe?"));
      await world.write(dhruv, "tell him I'm already at the cafe");
      await world.hears(dhruv, /Want me to tell Yash/u);
      await world.hearsNothing(
        yash,
        /already at the cafe/u,
        from,
        world.undoMs
      );
    }
  );

  await world.scenario(
    "a Linq reply in the window, read as written to Yash, goes back",
    async () => {
      // Asha asks Yash, on iMessage; Yash taps Accept on Telegram.
      world.script.push(call(/^people-request$/u, { to: "@yash" }), say("ok"));
      await world.write(asha, "add @yash");
      await world.hears(asha, /I've asked/u);
      await cardReaches(world, yash, /wants to connect/u);
      await world.tap(yash, /accept/iu);
      await toldAccepted(world, asha);
      world.script.push(
        call(/^people-say$/u, { to: "asha", words: "running late" }),
        say("ok")
      );
      await world.write(yash, "tell asha running late");
      await world.sleep(world.undoMs + 2_000);
      await world.hears(asha, /running late/u);
      world.replyChance = 0.97;
      await world.write(asha, "no worries");
      await world.sleep(world.undoMs + 2_000);
      await world.hears(yash, /↪ Asha:\nno worries/u);
    }
  );

  await world.scenario(
    "a group: made, joined with one tap, messaged, and a reply goes to its sender alone",
    async () => {
      world.script.push(
        call(/^people-group$/u, {
          action: "make",
          group: "team",
          members: ["@dhruv"],
        }),
        say("ok")
      );
      await world.write(yash, "make a group called team with @dhruv");
      await world.hears(yash, /Made team/u);
      await cardReaches(world, dhruv, /added you to team/u);
      await world.tap(dhruv, /join/iu);
      await world.hears(dhruv, /You're in team/u);
      world.script.push(
        call(/^people-say$/u, { to: "team", words: "standup is at 10" }),
        say("ok")
      );
      await world.write(yash, "tell team standup is at 10");
      await world.sleep(world.undoMs + 2_000);
      await world.hearsAsEdit(yash, /Sent to team/u);
      await world.hears(dhruv, /↪ Yash to team:\nstandup is at 10/u);
      world.replyChance = 0.97;
      await world.write(dhruv, "see you there");
      await world.sleep(world.undoMs + 2_000);
      await world.hears(yash, /↪ dhruv \(team\):\nsee you there/u);
    }
  );

  await world.scenario(
    "forget what I sent: the receiver's copies go, and the answer counts them",
    async () => {
      const sent = Number(
        world.sql(
          `select count(*) from circle_messages m join conversations c on c.id = m.receiver_conversation_id where c.provider_conversation_id = '${String(dhruv.id)}' and m.sent_at is not null and m.sender_user_id = (select user_id from channel_identities where external_id = '${String(yash.id)}')`
        )
      );
      world.check(sent > 0, "something to take back");
      world.script.push(
        call(/^people-forget$/u, { person: "dhruv", what: "sent" }),
        say("done")
      );
      await world.write(yash, "forget what I sent dhruv");
      await world.hears(
        yash,
        new RegExp(`I took back ${String(sent)} from dhruv's chat`, "u")
      );
      // Sealed at rest (DAR10): read as stored and opened, since SQL can match nothing there.
      world.check(
        openedRows(
          world.sql(
            `select to_jsonb(m.body) from conversation_messages m join conversations c on c.id = m.conversation_id where c.provider_conversation_id = '${String(dhruv.id)}' and m.idempotency_key like 'proactive:px:%'`
          )
        ).filter((body) => body.startsWith("↪ Yash")).length === 0,
        "none of Yash's lines is left in Dhruv's chat"
      );
      world.check(
        world.sentTo(dhruv, "deleteMessages").length +
          world.sentTo(dhruv, "deleteMessage").length >
          0,
        "Telegram was asked to unsend them"
      );
    }
  );

  // Kept for later scenarios: Dhruv and Asha connected too, for the injection.
  await world.scenario("Dhruv and Asha connect", async () => {
    world.script.push(call(/^people-request$/u, { to: "@dhruv" }), say("ok"));
    await world.write(asha, "add @dhruv");
    await cardReaches(world, dhruv, /wants to connect/u);
    await world.tap(dhruv, /accept/iu);
    await toldAccepted(world, asha);
  });
}
