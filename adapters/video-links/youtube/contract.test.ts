import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { answerYoutube } from "@tests/helpers/fake-youtube";
import { youtubeVideoLinkDefinition } from "./definition";

const videos = [
  {
    id: "abcdefghijk",
    title: "How the night train runs",
    author: "Rail Notes",
    lengthSeconds: 95,
    description: "0:00 Boarding\n0:40 The sleeper car\n1:20 Arriving",
    captions: [{ at: 0, text: "Welcome aboard." }],
  },
];

describeAdapterContract("youtube", {
  definition: youtubeVideoLinkDefinition,
  env: {},
  expectedHost: "www.youtube.com",
  respond: (request) =>
    answerYoutube(videos, request.url) ?? new Response(null, { status: 404 }),
  exercise: async (port, ctl) => {
    const read = await port.read(
      {
        url: "https://youtu.be/abcdefghijk",
        maxVideoBytes: 0,
        maxTranscriptChars: 4000,
      },
      ctl
    );
    if (read.title !== "How the night train runs") {
      throw new Error("It did not read the title.");
    }
  },
});
