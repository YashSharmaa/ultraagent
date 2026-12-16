import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { contactsGoogleDefinition } from "./definition";

describeAdapterContract("google-contacts", {
  definition: contactsGoogleDefinition,
  env: {
    GOOGLE_OAUTH_CLIENT_ID: "contract-client",
    GOOGLE_OAUTH_CLIENT_SECRET: "contract-secret",
  },
  expectedHost: "people.googleapis.com",
  market: "us",
  respond: () =>
    Response.json({
      results: [
        {
          person: {
            names: [{ displayName: "Ana Ruiz" }],
            emailAddresses: [{ value: "ana@example.com" }],
            phoneNumbers: [{ value: "+1 202 555 0101" }],
          },
        },
      ],
    }),
  exercise: async (port, ctl) => {
    await port.search(
      { access: { accessToken: "ya29.contract" }, text: "ana", pageSize: 5 },
      ctl
    );
  },
});

/** An answer that sends its first bytes and then breaks off, as a dropped connection does (RLY62). */
function brokenAnswer() {
  let sent = false;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent) {
          controller.error(new TypeError("terminated"));
          return;
        }
        sent = true;
        controller.enqueue(new TextEncoder().encode('{"ok":true,"da'));
      },
    }),
    { headers: { "content-type": "application/json" } }
  );
}

describe("contacts, an answer that breaks off (RLY62)", () => {
  it("is no read, said in the port's own code", async () => {
    const port = contactsGoogleDefinition.create({
      env: {},
      now: () => 1_000,
      routeFor: () => ({ model: "none" }),
      fetch: () => Promise.resolve(brokenAnswer()),
    });
    await expect(
      port.search(
        { access: { accessToken: "t" }, text: "ana", pageSize: 5 },
        { market: "us", signal: new AbortController().signal }
      )
    ).rejects.toMatchObject({ code: "connector.unreadable" });
  });
});
