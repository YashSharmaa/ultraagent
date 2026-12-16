import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { openGraphVideoLinkDefinition } from "./definition";

describeAdapterContract("open-graph-video", {
  definition: openGraphVideoLinkDefinition,
  env: {},
  expectedHost: "www.instagram.com",
  respond: () =>
    new Response(
      '<html><head><meta property="og:title" content="A beach at dusk"><meta property="og:description" content="Goa, last week"></head></html>',
      { status: 200, headers: { "content-type": "text/html" } }
    ),
  exercise: async (port, ctl) => {
    const read = await port.read(
      {
        url: "https://www.instagram.com/reel/AbCdEfGh123/",
        maxVideoBytes: 0,
        maxTranscriptChars: 1000,
      },
      ctl
    );
    if (read.title !== "A beach at dusk") {
      throw new Error("It did not read the title.");
    }
  },
});
