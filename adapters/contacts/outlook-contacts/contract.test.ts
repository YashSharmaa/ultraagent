import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { outlookContactsDefinition } from "./definition";

const access = {
  accessToken: "graph-contract",
  provider: "microsoft" as const,
};
const ctl = { market: "us", signal: new AbortController().signal };

const contact = {
  id: "AAMkC1",
  displayName: "Ana Ruiz",
  emailAddresses: [{ name: "Ana", address: "ana@example.com" }],
  companyName: "Ruiz Advisory",
  mobilePhone: "+1 202 555 0101",
};

describeAdapterContract("outlook-contacts", {
  definition: outlookContactsDefinition,
  env: {
    MICROSOFT_OAUTH_CLIENT_ID: "contract-client",
    MICROSOFT_OAUTH_CLIENT_SECRET: "contract-secret",
  },
  expectedHost: "graph.microsoft.com",
  market: "us",
  respond: () => Response.json({ value: [contact] }),
  exercise: async (port, contractCtl) => {
    await port.search({ access, text: "ana", pageSize: 5 }, contractCtl);
    await port.list?.({ access, pageSize: 100 }, contractCtl);
  },
});

describe("outlook-contacts on the wire (OWN68)", () => {
  it("lists every contact a page at a time, by names, addresses and company, and no number", async () => {
    const asked: string[] = [];
    const port = outlookContactsDefinition.create({
      env: {
        MICROSOFT_OAUTH_CLIENT_ID: "client",
        MICROSOFT_OAUTH_CLIENT_SECRET: "secret",
      },
      now: () => 1_000,
      routeFor: () => ({ model: "none" }),
      fetch: (input) => {
        const url = input instanceof Request ? input.url : input.toString();
        asked.push(url);
        return Promise.resolve(
          Response.json(
            asked.length === 1
              ? {
                  value: [contact],
                  "@odata.nextLink":
                    "https://graph.microsoft.com/v1.0/me/contacts?$skip=1",
                }
              : { value: [] }
          )
        );
      },
    });
    const first = await port.list?.({ access, pageSize: 1000 }, ctl);
    expect(first?.contacts).toEqual([
      {
        id: "AAMkC1",
        name: "Ana Ruiz",
        emails: ["ana@example.com"],
        organization: "Ruiz Advisory",
      },
    ]);
    expect(JSON.stringify(first)).not.toContain("555");
    expect(new URL(asked[0] ?? "").searchParams.get("$select")).toBe(
      "id,displayName,emailAddresses,companyName"
    );
    await port.list?.({ access, pageSize: 1000, pageToken: first?.next }, ctl);
    expect(asked[1]).toBe(
      "https://graph.microsoft.com/v1.0/me/contacts?$skip=1"
    );
    // A next page anywhere but Graph's own contacts listing is never asked for.
    await port.list?.(
      { access, pageSize: 1000, pageToken: "https://elsewhere.example/x" },
      ctl
    );
    expect(new URL(asked[2] ?? "").host).toBe("graph.microsoft.com");
  });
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
    const port = outlookContactsDefinition.create({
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
