import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { giphyGif } from "@tests/helpers/fake-giphy";
import { giphyDefinition } from "./definition";

describeAdapterContract("giphy", {
  definition: giphyDefinition,
  // Built at run time, and obviously not a key.
  env: { GIPHY_API_KEY: ["giphy", "contract", "x".repeat(12)].join("-") },
  expectedHost: "api.giphy.com",
  respond: () =>
    Response.json({
      data: [giphyGif("happyDance", "g")],
      pagination: { total_count: 1, count: 1, offset: 0 },
      meta: { status: 200, msg: "OK", response_id: "fake" },
    }),
  exercise: async (port, ctl) => {
    await port.search({ query: "happy dance", rating: "g", limit: 8 }, ctl);
  },
});
