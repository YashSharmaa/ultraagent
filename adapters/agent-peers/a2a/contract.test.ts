import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { a2aPeersDefinition } from "./definition";
import { fakePeer } from "./tests/fake-peer";

const peer = fakePeer();
peer.profile = { ucp: { version: "2026-04-08", services: {} } };
const limits = { maxBytes: 64 * 1024, timeoutMs: 4000 };

describeAdapterContract("a2a", {
  definition: a2aPeersDefinition,
  env: {},
  expectedHost: peer.domain,
  pinnedEgress: true,
  respond: (request) =>
    request.method === "POST"
      ? peer.respond(request.url, {
          method: "POST",
          headers: request.headers,
          body: request.body,
        })
      : peer.respond(request.url, { headers: request.headers }),
  exercise: async (port, ctl) => {
    const found = await port.find({ domain: peer.domain, limits }, ctl);
    const profile = await port.profile({ domain: peer.domain, limits }, ctl);
    if (profile.domain !== peer.domain) {
      throw new Error("It did not read the commerce profile.");
    }
    const reply = await port.ask(
      {
        peer: found,
        messageId: "m-contract",
        text: "Is Thursday at 7 free for two?",
        bearer: "a.b.c",
        maxReplyChars: 2000,
        limits,
      },
      ctl
    );
    if (reply.text !== "Thursday at 7 is free.") {
      throw new Error("It did not read the answer.");
    }
  },
});
