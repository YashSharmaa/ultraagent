import { describe, expect, it } from "vitest";
import type { AdapterDeps } from "@core/ports/common";
import { twilioVerifyDefinition } from "../definition";

const env = {
  TWILIO_ACCOUNT_SID: "AC11111111111111111111111111111111",
  TWILIO_AUTH_TOKEN: "test-token",
  TWILIO_VERIFY_SERVICE_SID: "VA22222222222222222222222222222222",
};
const ctl = { market: "au", signal: new AbortController().signal };
const verification = `VE${"b".repeat(32)}`;

function portAnswering(answer: () => Response) {
  const seen: { url: string; body: string; auth: string }[] = [];
  const deps: AdapterDeps = {
    env,
    now: Date.now,
    routeFor: () => ({ model: "unused" }),
    // Read as the wire would carry it: the request the adapter made, its address, form and key.
    fetch: async (input, init) => {
      const request = new Request(input, init);
      seen.push({
        url: request.url,
        body: await request.text(),
        auth: request.headers.get("authorization") ?? "",
      });
      return answer();
    },
  };
  return { port: twilioVerifyDefinition.create(deps), seen };
}

describe("Twilio Verify", () => {
  // The cold check's Locale finding: the trust page says the number and the code go, nothing else,
  // and Verify picks the text's language by the number's country, so no language of the page goes.
  it("sends our own six digits by text to the service's verifications, the number and the code alone", async () => {
    const { port, seen } = portAnswering(() =>
      Response.json({ sid: verification, status: "pending" })
    );
    expect(
      await port.sendCode({ to: "+61412345678", code: "042917" }, ctl)
    ).toEqual({ kind: "sent", reference: verification });
    expect(seen[0]?.url).toBe(
      "https://verify.twilio.com/v2/Services/VA22222222222222222222222222222222/Verifications"
    );
    const form = new URLSearchParams(seen[0]?.body);
    expect(Object.fromEntries(form)).toEqual({
      To: "+61412345678",
      Channel: "sms",
      CustomCode: "042917",
    });
    expect(seen[0]?.auth).toBe(
      `Basic ${Buffer.from(`${env.TWILIO_ACCOUNT_SID}:${env.TWILIO_AUTH_TOKEN}`).toString("base64")}`
    );
  });

  // The cold check's first finding, from Verify's own page: "Mark the verification as canceled to
  // start a new verification session with a different code before the previous code expires (10
  // minutes) ... if you're using custom verification codes." Without it, a new code to the same
  // number texts the old digits while our server waits for the new ones.
  it("lets go of the code it sent this number before, then sends the new one", async () => {
    const replaced = `VE${"c".repeat(32)}`;
    const { port, seen } = portAnswering(() =>
      Response.json({ sid: verification, status: "pending" })
    );
    expect(
      await port.sendCode(
        { to: "+61412345678", code: "042917", replaces: replaced },
        ctl
      )
    ).toEqual({ kind: "sent", reference: verification });
    expect(seen.map((request) => request.url)).toEqual([
      `https://verify.twilio.com/v2/Services/VA22222222222222222222222222222222/Verifications/${replaced}`,
      "https://verify.twilio.com/v2/Services/VA22222222222222222222222222222222/Verifications",
    ]);
    expect(seen[0]?.body).toBe("Status=canceled");
    expect(new URLSearchParams(seen[1]?.body).get("CustomCode")).toBe("042917");
  });

  it("still sends where letting go fails, and cancels nothing for a reference it did not give", async () => {
    const answers = [
      Response.json({ code: 20_404, status: 404 }, { status: 404 }),
      Response.json({ sid: verification, status: "pending" }),
    ];
    const gone = portAnswering(
      () => answers.shift() ?? new Response(null, { status: 500 })
    );
    expect(
      await gone.port.sendCode(
        {
          to: "+61412345678",
          code: "042917",
          replaces: `VE${"c".repeat(32)}`,
        },
        ctl
      )
    ).toEqual({ kind: "sent", reference: verification });
    expect(gone.seen).toHaveLength(2);
    const made = portAnswering(() =>
      Response.json({ sid: verification, status: "pending" })
    );
    await made.port.sendCode(
      { to: "+61412345678", code: "042917", replaces: "VE../x" },
      ctl
    );
    expect(made.seen.map((request) => request.url)).toEqual([
      "https://verify.twilio.com/v2/Services/VA22222222222222222222222222222222/Verifications",
    ]);
  });

  // Should Verify hand back the code still pending instead of a new one, the text carries the old
  // digits: that is a refusal, so the page goes on by the chat's own proof (SMS4) and nobody is
  // left typing a code our server will never take.
  it("says refused where Verify answers with the verification it was told to let go", async () => {
    const { port } = portAnswering(() =>
      Response.json({ sid: verification, status: "pending" })
    );
    expect(
      await port.sendCode(
        { to: "+61412345678", code: "042917", replaces: verification },
        ctl
      )
    ).toEqual({ kind: "refused", reason: "vendor" });
  });

  it("says the service is not set up for our code on 60204, and a number it will not text on 60205", async () => {
    const setup = portAnswering(() =>
      Response.json({ code: 60_204, status: 400 }, { status: 400 })
    );
    expect(
      await setup.port.sendCode({ to: "+61412345678", code: "123456" }, ctl)
    ).toEqual({ kind: "refused", reason: "setup" });
    const landline = portAnswering(() =>
      Response.json({ code: 60_205, status: 400 }, { status: 400 })
    );
    expect(
      await landline.port.sendCode({ to: "+61299990000", code: "123456" }, ctl)
    ).toEqual({ kind: "refused", reason: "number" });
  });

  it("throws on a refused key and on a busy vendor, so the gate counts the failure", async () => {
    const refused = portAnswering(() => new Response(null, { status: 401 }));
    await expect(
      refused.port.sendCode({ to: "+61412345678", code: "123456" }, ctl)
    ).rejects.toMatchObject({ code: "sms_code.key_refused" });
    const busy = portAnswering(() => new Response(null, { status: 503 }));
    await expect(
      busy.port.sendCode({ to: "+61412345678", code: "123456" }, ctl)
    ).rejects.toMatchObject({ code: "sms_code.status", retryable: true });
  });

  it("sends nothing for a number that is not E.164", async () => {
    const { port, seen } = portAnswering(() => Response.json({}));
    expect(
      await port.sendCode({ to: "0412345678", code: "123456" }, ctl)
    ).toEqual({ kind: "refused", reason: "number" });
    expect(seen).toEqual([]);
  });

  it("tells Verify a code was typed back right, and nothing for a reference it did not give", async () => {
    const { port, seen } = portAnswering(
      () => new Response(null, { status: 200 })
    );
    await port.codeConfirmed?.(
      { to: "+61412345678", reference: verification },
      ctl
    );
    await port.codeConfirmed?.(
      { to: "+61412345678", reference: "VE../x" },
      ctl
    );
    expect(seen.map((request) => request.url)).toEqual([
      `https://verify.twilio.com/v2/Services/VA22222222222222222222222222222222/Verifications/${verification}`,
    ]);
    expect(seen[0]?.body).toBe("Status=approved");
  });

  it("is unavailable with no key, and names the three it needs", () => {
    expect(twilioVerifyDefinition.availability({})).toMatchObject({
      available: false,
      missingEnv: [
        "TWILIO_ACCOUNT_SID",
        "TWILIO_AUTH_TOKEN",
        "TWILIO_VERIFY_SERVICE_SID",
      ],
    });
  });
});
