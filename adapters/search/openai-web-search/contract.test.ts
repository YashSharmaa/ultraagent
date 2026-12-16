import { describe, expect, it } from "vitest";
import { seedPrompts } from "@tests/helpers/prompts";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { openaiWebSearchDefinition } from "./definition";

describeAdapterContract("openai-web-search", {
  definition: openaiWebSearchDefinition,
  env: { OPENAI_API_KEY: "contract-test-key" },
  expectedHost: "api.openai.com",
  market: "us",
  routeFor: () => ({ model: "test-search-model" }),
  respond: () =>
    Response.json({
      output: [
        {
          type: "message",
          content: [
            {
              type: "output_text",
              text: "the answer",
              annotations: [
                { type: "url_citation", url: "https://a.example/", title: "A" },
              ],
            },
          ],
        },
      ],
    }),
  exercise: async (port, ctl) => {
    await port.search({ text: "weather" }, ctl);
  },
});

const answering = (annotations: readonly object[]) =>
  openaiWebSearchDefinition.create({
    env: { OPENAI_API_KEY: "contract-test-key" },
    fetch: () =>
      Promise.resolve(
        Response.json({
          output: [
            { type: "web_search_call" },
            {
              type: "message",
              content: [
                { type: "output_text", text: "hazy, 18 to 30 C", annotations },
              ],
            },
          ],
        })
      ),
    routeFor: () => ({ model: "test-search-model" }),
    now: () => 0,
    // The deployed seeds' words (registry batch 6, PRG190), as a server with no rows hands them.
    prompts: () => Promise.resolve(seedPrompts),
  });

describe("what the hosted search hands back", () => {
  const asked = { market: "us", signal: new AbortController().signal };

  it("keeps an answer from a live feed, which cites nothing", async () => {
    const found = await answering([]).search({ text: "weather" }, asked);
    expect(found.hits).toEqual([]);
    expect(found.answer).toBe("hazy, 18 to 30 C");
  });

  it("puts a cited answer on its first source, and only there", async () => {
    const found = await answering([
      { type: "url_citation", url: "https://a.example/", title: "A" },
    ]).search({ text: "weather" }, asked);
    expect(found.hits.map(({ snippet }) => snippet)).toEqual([
      "hazy, 18 to 30 C",
    ]);
    expect(found.answer).toBeUndefined();
  });
});
