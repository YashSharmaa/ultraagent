/**
 * Markets in the people-messaging lane (plan 3.1, PX11, D6): Priya is in India and Yash in the
 * United States, and `peopleCrossMarket` is off, so a request between them gets the uniform answer
 * and nothing ever reaches her. Made-up people only.
 */
import { call, say } from "./world.ts";
import type { PeopleWorld } from "./world.ts";

export async function marketScenarios(world: PeopleWorld) {
  const { yash, priya } = world;
  await world.scenario(
    "cross-market with the switch off: the same answer, and nothing reaches her",
    async () => {
      await world.write(priya, "my handle is priya");
      await world.hears(priya, /You're @?priya now/u);
      const from = world.said(priya).length;
      world.script.push(call(/^people-request$/u, { to: "@priya" }), say("ok"));
      await world.write(yash, "add @priya");
      await world.hears(yash, /I've asked @?priya/u);
      await world.sweep();
      world.script.push(
        call(/^people-say$/u, { to: "@priya", words: "hi priya" }),
        say("ok")
      );
      await world.write(yash, "tell @priya hi priya");
      await world.hears(yash, /hasn't accepted yet/u);
      await world.hearsNothing(priya, /Yash|hi priya/u, from, 5_000);
    }
  );
}
