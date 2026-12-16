import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { braveDefinition } from "./definition";

describeAdapterContract("brave", {
  definition: braveDefinition,
  env: { BRAVE_SEARCH_API_KEY: "contract-test-key" },
  expectedHost: "api.search.brave.com",
  market: "us",
  respond: () =>
    Response.json({
      grounding: {
        generic: [
          { url: "https://a.example/", title: "A", snippets: ["one", "two"] },
        ],
      },
    }),
  exercise: async (port, ctl) => {
    await port.search({ text: "weather", maxResults: 3 }, ctl);
  },
});
