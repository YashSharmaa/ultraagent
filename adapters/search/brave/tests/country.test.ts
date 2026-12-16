/**
 * The market's country goes to Brave where Brave takes it (acceptance round 2, step S2; scenario
 * 53, whose "right now" came from another country's page). A code Brave does not list is left off,
 * as every search went before, so it never fails a search.
 */
import { describe, expect, it } from "vitest";
import type { AdapterDeps } from "@core/ports/common";
import { createBravePort } from "../port";

function portAsked() {
  const asked: URL[] = [];
  const fetchAsked: typeof fetch = async (input, init) => {
    asked.push(new URL(new Request(input, init).url));
    return Response.json({
      grounding: {
        generic: [{ url: "https://a.example/", title: "A", snippets: ["a"] }],
      },
    });
  };
  const deps: AdapterDeps = {
    env: { BRAVE_SEARCH_API_KEY: "country-test-key" },
    fetch: fetchAsked,
    now: () => 0,
    routeFor: () => ({ model: "unused" }),
  };
  return { port: createBravePort(deps), asked };
}

const ctl = { market: "in", signal: new AbortController().signal };

describe("the country a Brave search is asked for", () => {
  it("sends the market's country where Brave takes it", async () => {
    const { port, asked } = portAsked();
    await port.search({ text: "weather in delhi now", country: "IN" }, ctl);
    await port.search({ text: "weather in sydney now", country: "au" }, ctl);
    expect(asked.map((url) => url.searchParams.get("country"))).toEqual([
      "IN",
      "AU",
    ]);
  });

  it("leaves off a country Brave does not list, and none at all", async () => {
    const { port, asked } = portAsked();
    await port.search({ text: "weather in monrovia", country: "LR" }, ctl);
    await port.search({ text: "weather in monrovia" }, ctl);
    expect(asked.map((url) => url.searchParams.has("country"))).toEqual([
      false,
      false,
    ]);
  });
});
