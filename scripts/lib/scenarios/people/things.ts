/**
 * Things in the people-messaging lane (plan 1.4, founder's directions of 2026-11-16): a GIF made in
 * the code machine from Yash's own words, which goes like plain words (no question, the undo), and
 * a PDF made from his history, shown to him first and sent only on his one yes. No GIF library is
 * asked: the lane's way out refuses every host but its fakes, so a GIPHY call would fail the run.
 * Made-up people only.
 */
import { call, say } from "./world.ts";
import type { PeopleWorld } from "./world.ts";

export async function thingScenarios(
  world: PeopleWorld,
  options: { readonly gifImage: string | undefined }
) {
  const { yash, dhruv } = world;

  await world.scenario(
    "a GIF made from his own words goes with no question, and arrives as an animation",
    async () => {
      world.script.push(
        call(/^people-say$/u, { to: "dhruv", gif: "congrats!" }),
        say("ok")
      );
      const asked = world.said(yash).length;
      await world.write(yash, "send dhruv a congrats! GIF");
      await world.sleep(world.undoMs + 10_000);
      world.check(
        !world
          .said(yash)
          .slice(asked)
          .some((line) => line.trim().endsWith("?")),
        "nobody was asked"
      );
      const gif = world
        .sentTo(dhruv, "sendAnimation")
        .findLast((sent) => /From Yash/u.test(JSON.stringify(sent.params)));
      world.check(gif !== undefined, "an animation from Yash reached Dhruv");
    },
    options.gifImage === undefined
      ? "a made GIF needs the code machine's image with reaction_gif.py (the integrator rebuilds it); run with --gif-image <tag>"
      : undefined
  );

  await world.scenario(
    "a PDF made from his history asks once, naming it, and goes on his yes",
    async () => {
      world.script.push(
        call(/^make_document$/u, {
          format: "pdf",
          title: "Trip summary",
          blocks: [
            { type: "paragraph", text: "Goa, 12 to 15 Dec. Flights booked." },
          ],
        }),
        call(/^people-send$/u, { to: "dhruv", things: ["Trip summary"] }),
        say("ok")
      );
      await world.write(
        yash,
        "make a one-page summary of my trip plan and send it to dhruv"
      );
      // Named by the file, and for a connection made today by its handle too (A17).
      await world.hears(yash, /Send .*trip.summary.* to (?:dhruv|them)\?/iu);
      const before = world.sentTo(dhruv, "sendDocument").length;
      world.check(before === 0, "nothing reached Dhruv before the yes");
      await world.tap(yash, /send|approve/iu);
      // The undo, then the relay's own reads before it goes: the hosted guard's screen (up to its
      // 4 s, `contentScreenConfig.timeoutMs`) and Jev's caution (up to 8 s, `cautionMs`). A
      // fixed 5 s past the undo missed by under a second when the guard went unanswered.
      const docBy = Date.now() + world.undoMs + 15_000;
      while (
        world.sentTo(dhruv, "sendDocument").length === 0 &&
        Date.now() < docBy
      ) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- A poll waits, then checks again.
        await world.sleep(200);
      }
      const doc = world.sentTo(dhruv, "sendDocument").at(-1);
      world.check(doc !== undefined, "the PDF reached Dhruv");
      world.check(
        /From Yash/u.test(JSON.stringify(doc?.params ?? {})),
        "captioned From Yash"
      );
      world.check(
        world.sql(
          "select count(*) from made_files where received_from_user_id is not null"
        ) !== "0",
        "his copy is a received file"
      );
    }
  );
}
