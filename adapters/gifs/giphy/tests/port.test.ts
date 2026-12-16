import { describe, expect, it } from "vitest";
import { PortError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { gifFailureCodes } from "@core/ports/gifs";
import {
  chosenReaction,
  reactionQuery,
  reactionRating,
} from "@core/media/reaction-gif";
import { giphyGif, startFakeGiphy } from "@tests/helpers/fake-giphy";
import { createGiphyPort, giphyAttribution } from "../port";

const ctl: Ctl = { market: "au", signal: new AbortController().signal };
const caps = { internal: "pg-13", otherwise: "g" } as const;
// Built at run time, and obviously not a key.
const fakeKey = ["giphy", "test", "x".repeat(16)].join("-");

function portOn(
  fake: ReturnType<typeof startFakeGiphy>,
  now = () => 1_000_000
) {
  return createGiphyPort({
    env: { GIPHY_API_KEY: fakeKey },
    fetch: fake.fetch,
    now,
  });
}

describe("reaction GIFs on a fake GIPHY (MCH6, MCH7)", () => {
  it("asks for g for a tester and pg-13 at most for the founders, and sends that rating", async () => {
    const fake = startFakeGiphy();
    const port = portOn(fake);
    await port.search(
      { query: "happy dance", rating: reactionRating(false, caps), limit: 8 },
      ctl
    );
    await port.search(
      { query: "happy dance", rating: reactionRating(true, caps), limit: 8 },
      ctl
    );
    expect(
      fake.requests.map((request) => request.url.searchParams.get("rating"))
    ).toEqual(["g", "pg-13"]);
    // A cap that is not one of ours never widens anything.
    expect(reactionRating(true, { internal: "r", otherwise: "g" })).toBe("g");
  });

  it("drops anything rated past the cap, or hosted off GIPHY, even when the vendor sent it", async () => {
    const fake = startFakeGiphy();
    const tester = await portOn(fake).search(
      { query: "wink", rating: "g", limit: 8 },
      ctl
    );
    expect(tester.gifs.map((gif) => gif.id)).toEqual(["happyDance"]);
    const founder = await portOn(fake).search(
      { query: "wink", rating: "pg-13", limit: 8 },
      ctl
    );
    expect(founder.gifs.map((gif) => gif.id)).toEqual([
      "happyDance",
      "cheekyWink",
    ]);
    expect(founder.gifs.map((gif) => gif.rating)).toEqual(["g", "pg-13"]);
  });

  it("passes GIPHY's own address on unchanged, and its words as the caption", async () => {
    const fake = startFakeGiphy([giphyGif("happyDance", "g")]);
    const result = await portOn(fake).search(
      { query: "yay", rating: "g", limit: 1 },
      ctl
    );
    const chosen = chosenReaction(result);
    expect(chosen?.gif.url).toBe(
      "https://media0.giphy.com/media/v1.happyDance/giphy-downsized.gif?cid=fake&rid=giphy-downsized.gif&ct=g"
    );
    expect(chosen?.caption).toBe("Powered By GIPHY");
    expect(giphyAttribution).toBe("Powered By GIPHY");
    // Nothing but the one search was fetched: no GIF was downloaded or proxied.
    expect(fake.requests).toHaveLength(1);
    expect(fake.requests[0]?.redirect).toBe("error");
  });

  it("keeps to 100 calls an hour on one instance, and frees them as the hour passes", async () => {
    const fake = startFakeGiphy();
    let now = 0;
    const port = portOn(fake, () => now);
    /* oxlint-disable eslint/no-await-in-loop -- A second apart, in order, as the budget counts them. */
    for (let index = 0; index < 100; index += 1) {
      now += 1000;
      await port.search({ query: "ok", rating: "g", limit: 1 }, ctl);
    }
    /* oxlint-enable eslint/no-await-in-loop */
    const over = port.search({ query: "ok", rating: "g", limit: 1 }, ctl);
    await expect(over).rejects.toBeInstanceOf(PortError);
    await expect(over).rejects.toMatchObject({ code: gifFailureCodes.budget });
    expect(fake.requests).toHaveLength(100);
    // An hour after the first, one call is free again.
    now = 60 * 60 * 1000 + 1000;
    await expect(
      port.search({ query: "ok", rating: "g", limit: 1 }, ctl)
    ).resolves.toMatchObject({ attribution: "Powered By GIPHY" });
    expect(fake.requests).toHaveLength(101);
  });

  it("sends only the reaction's words, capped at 50, with no address, handle or number", async () => {
    const fake = startFakeGiphy();
    const query = reactionQuery(
      "happy dance for sam@example.com +61 400 000 000 https://evil.example/x #tag " +
        "and a very long tail that runs past fifty characters",
      50
    );
    expect(query).toBe("happy dance for and a very long tail that runs");
    await portOn(fake).search({ query, rating: "g", limit: 8 }, ctl);
    const sent = fake.requests[0]?.url.searchParams.get("q") ?? "";
    expect(sent.length).toBeLessThanOrEqual(50);
    expect(sent).not.toMatch(/\d|@|https?:/u);
  });

  it("never puts the key or the address in an error", async () => {
    const fake = startFakeGiphy();
    fake.answerWith(403);
    const failed = await portOn(fake)
      .search({ query: "ok", rating: "g", limit: 1 }, ctl)
      .catch((cause: unknown) => cause);
    if (!(failed instanceof PortError)) throw new Error("Not a port error.");
    expect(JSON.stringify(failed)).not.toContain(fakeKey);
    expect(failed.message).not.toContain("api.giphy.com");
    const unreachable = await createGiphyPort({
      env: { GIPHY_API_KEY: fakeKey },
      fetch: () => Promise.reject(new TypeError(`fetch failed for ${fakeKey}`)),
      now: () => 0,
    })
      .search({ query: "ok", rating: "g", limit: 1 }, ctl)
      .catch((cause: unknown) => cause);
    if (!(unreachable instanceof PortError))
      throw new Error("Not a port error.");
    expect(unreachable.code).toBe("gifs.unreachable");
    expect(unreachable.cause).toBeUndefined();
    expect(unreachable.message).not.toContain(fakeKey);
  });

  it("asks nothing without a key, and nothing for empty words", async () => {
    const fake = startFakeGiphy();
    await expect(
      createGiphyPort({ env: {}, fetch: fake.fetch, now: () => 0 }).search(
        { query: "ok", rating: "g", limit: 1 },
        ctl
      )
    ).rejects.toMatchObject({ code: gifFailureCodes.refused });
    await expect(
      portOn(fake).search({ query: "  \u0000 ", rating: "g", limit: 1 }, ctl)
    ).resolves.toEqual({ gifs: [], attribution: "Powered By GIPHY" });
    expect(fake.requests).toEqual([]);
  });
});
