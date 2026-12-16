import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { resendMailDefinition } from "./definition";
import { fakeResend, ourDomain } from "./tests/fake-resend";

const fake = fakeResend([
  {
    id: "em_1",
    from: "Yash <yash@example.com>",
    to: [`yash.abcdefghjk@${ourDomain}`],
    subject: "Fwd: order",
    text: "Order 42",
  },
]);

describeAdapterContract("resend", {
  definition: resendMailDefinition,
  env: {
    RESEND_API_KEY: "re_test_key",
    RESEND_WEBHOOK_SECRET: "whsec_dGVzdA==",
    AGENT_MAIL_DOMAIN: ourDomain,
  },
  expectedHost: "api.resend.com",
  market: "us",
  respond: async (request) =>
    fake.fetch(request.url, {
      method: request.method,
      headers: request.headers,
      body: request.method === "GET" ? undefined : request.body,
    }),
  exercise: async (port, ctl) => {
    await port.fetchInbound("em_1", ctl);
    await port.send(
      {
        from: {
          address: `yash.abcdefghjk@${ourDomain}`,
          name: "Yash's assistant",
        },
        to: ["host@example.com"],
        subject: "Arriving late",
        text: "We'll arrive after 9.\n\n--\nSent by Yash's assistant.",
        idempotencyKey: "approved-call-1",
      },
      ctl
    );
  },
});
