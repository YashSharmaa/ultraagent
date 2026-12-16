import { describe, expect, it } from "vitest";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { FakeGranolaMcp } from "@tests/helpers/fake-granola-mcp";
import { PortError } from "@core/ports/common";
import { granolaMcpDefinition } from "./definition";
import {
  discoverGranolaAuth,
  exchangeGranolaCode,
  granolaAuthorizeUrl,
  registerGranolaClient,
} from "./oauth";

const token = ["granola", "mcp", "fake", "token", "0001"].join("-");
const access = { accessToken: token };
const ctl = { market: "us", signal: new AbortController().signal };

const pilot = {
  id: "mtg-fake-0001",
  title: "Initech pilot review",
  date: "2026-11-14T10:00:00Z",
  attendees: [
    { name: "Ana Gomez", email: "ana@seedfund.example" },
    { name: null, email: "cto@initech.example" },
  ],
  summary:
    "### Summary\n- Initech will extend the pilot\n\n### Next steps\n- Ana: share the security pack\n- Book the exec sponsor call",
  transcript: "TRANSCRIPT-SENTINEL off the record they hate the price",
};

/** A resource whose metadata names a lookalike of Granola's host. */
const lookalike: typeof fetch = (input) => {
  const url = new URL(input instanceof Request ? input.url : String(input));
  return Promise.resolve(
    url.pathname.endsWith("oauth-protected-resource")
      ? Response.json({
          authorization_servers: ["https://granola.ai.evil.example"],
        })
      : Response.json({})
  );
};

function fetchOn(fake: FakeGranolaMcp): typeof fetch {
  return (input, init) => fake.handle(new Request(input, init));
}

function portOn(fake: FakeGranolaMcp) {
  return granolaMcpDefinition.create({
    env: {},
    now: () => 1_000,
    routeFor: () => ({ model: "none" }),
    fetch: fetchOn(fake),
  });
}

describeAdapterContract("granola-mcp", {
  definition: granolaMcpDefinition,
  env: {},
  expectedHost: "mcp.granola.ai",
  market: "us",
  respond: (() => {
    const fake = new FakeGranolaMcp(token, [pilot]);
    return (wire) =>
      fake.handle(
        new Request(wire.url, {
          method: wire.method,
          headers: wire.headers,
          body: wire.body,
        })
      );
  })(),
  exercise: async (port, contractCtl) => {
    await port.list(
      { access, since: "2026-11-01", maxResults: 5 },
      contractCtl
    );
    await port.read({ access, noteId: pilot.id }, contractCtl);
  },
});

describe("granola over MCP", () => {
  it("opens a session and calls only the read tools, never the transcript", async () => {
    const fake = new FakeGranolaMcp(token, [pilot]);
    const port = portOn(fake);
    const listed = await port.list(
      { access, since: "2026-11-01", maxResults: 5 },
      ctl
    );
    expect(listed.map((note) => note.id)).toEqual([pilot.id]);
    fake.eventStream = true;
    const read = await port.read({ access, noteId: pilot.id }, ctl);
    expect(read.note.attendees).toEqual(["Ana Gomez"]);
    expect(read.actionItems).toEqual([
      "Ana: share the security pack",
      "Book the exec sponsor call",
    ]);
    expect(JSON.stringify(read)).not.toContain("TRANSCRIPT-SENTINEL");
    expect(fake.tools).toEqual(["list_meetings", "get_meetings"]);
  });

  it("says a refused token needs signing in again", async () => {
    await expect(
      portOn(new FakeGranolaMcp("another-token-entirely")).list(
        { access, since: "2026-11-01", maxResults: 5 },
        ctl
      )
    ).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.unauthorized"
    );
  });

  it("signs in by discovery and dynamic registration: a public client, PKCE S256, the server as resource", async () => {
    const fake = new FakeGranolaMcp(token);
    const fetcher = fetchOn(fake);
    const server = await discoverGranolaAuth(fetcher, ctl);
    const redirectUri = "https://agent.example/connect/granola-mcp/callback";
    const clientId = await registerGranolaClient(
      fetcher,
      server,
      redirectUri,
      "Made-up product meeting notes",
      ctl
    );
    expect(fake.registered).toEqual([
      expect.objectContaining({
        client_name: "Made-up product meeting notes",
        redirect_uris: [redirectUri],
        token_endpoint_auth_method: "none",
      }),
    ]);
    const link = new URL(
      granolaAuthorizeUrl({
        server,
        clientId,
        redirectUri,
        state: "state-fake",
        codeChallenge: "challenge-fake",
      })
    );
    expect(link.host).toBe("mcp-auth.granola.ai");
    expect(link.searchParams.get("code_challenge_method")).toBe("S256");
    expect(link.searchParams.get("resource")).toBe(
      "https://mcp.granola.ai/mcp"
    );
    const tokens = await exchangeGranolaCode(
      fetcher,
      {
        server,
        clientId,
        redirectUri,
        code: "code-fake",
        codeVerifier: "verifier-fake",
      },
      ctl
    );
    expect(tokens.access_token).toBe(token);
  });

  it("refuses an authorization server that is not Granola's own host", async () => {
    await expect(discoverGranolaAuth(lookalike, ctl)).rejects.toSatisfy(
      (error) =>
        error instanceof PortError && error.code === "connector.unsupported"
    );
  });
});
