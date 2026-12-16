import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { twilioVerifyDefinition } from "./definition";

describeAdapterContract("twilio-verify", {
  definition: twilioVerifyDefinition,
  env: {
    TWILIO_ACCOUNT_SID: "AC11111111111111111111111111111111",
    TWILIO_AUTH_TOKEN: "test-token",
    TWILIO_VERIFY_SERVICE_SID: "VA11111111111111111111111111111111",
  },
  expectedHost: "verify.twilio.com",
  respond: () =>
    Response.json({ sid: `VE${"a".repeat(32)}`, status: "pending" }),
  async exercise(port, ctl) {
    await port.sendCode({ to: "+61412345678", code: "123456" }, ctl);
  },
});
