import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { simulatorDefinition } from "./definition";

const callback = "http://127.0.0.1:9/callback";

describeAdapterContract("simulator", {
  definition: simulatorDefinition,
  env: { SIMULATOR_WEBHOOK_SECRET: "contract-test-secret" },
  expectedHost: "127.0.0.1:9",
  market: "dev",
  respond: () => new Response(null, { status: 204 }),
  exercise: async (port, ctl) => {
    const conversation = {
      channel: "simulator" as const,
      conversationId: "thread",
      deliveryHint: callback,
    };
    const on = { conversation, messageId: "m1" };
    await port.say(
      conversation,
      [{ text: "hello" }],
      { idempotencyKey: "k" },
      ctl
    );
    await port.acknowledge(conversation, on, "like", ctl);
    await port.showWorking(conversation, "typing", ctl);
    await port.stopWorking(conversation, ctl);
    await port.markSeen(conversation, on, ctl);
  },
  linkPreview: {
    say: (port, ctl, bubbles, linkPreview) =>
      port
        .say(
          {
            channel: "simulator" as const,
            conversationId: "thread",
            deliveryHint: callback,
          },
          bubbles,
          { idempotencyKey: "lp", linkPreview },
          ctl
        )
        .then(() => undefined),
  },
});
