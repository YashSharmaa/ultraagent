import { describe, expect, it } from "vitest";
import { realWorkProviderOf, realWorkRunWaitsOn } from "../real-work";

describe("a real CRM run on a founder's own account (WK11, IV10)", () => {
  it("is no real run unless one is asked for", () => {
    expect(realWorkProviderOf(["--push"])).toBeUndefined();
    expect(realWorkRunWaitsOn(["--port-base", "56700"], {})).toBeUndefined();
  });

  it("says each thing it waits on, by name, and never a value", () => {
    const secret = "attio-secret-that-must-not-be-printed";
    const asked = realWorkRunWaitsOn(["--real-attio"], {
      ATTIO_OAUTH_CLIENT_ID: "attio-client",
      ATTIO_OAUTH_CLIENT_SECRET: secret,
    });
    expect(asked?.provider).toBe("attio");
    const said = asked?.waiting.join("\n") ?? "";
    expect(said).toContain("https://t.<domain>/connect/attio/callback");
    expect(said).toContain("--founder-present");
    expect(said).not.toContain("ATTIO_OAUTH_CLIENT_SECRET is not set");
    expect(said).not.toContain(secret);
    expect(said).not.toContain("attio-client");
  });

  it("names a missing client, and a quick tunnel is no address to register", () => {
    const asked = realWorkRunWaitsOn(
      [
        "--real-hubspot",
        "--public-origin",
        "https://calm-river.trycloudflare.com",
        "--founder-present",
      ],
      {}
    );
    const said = asked?.waiting.join("\n") ?? "";
    expect(said).toContain("HUBSPOT_OAUTH_CLIENT_ID is not set");
    expect(said).toContain("HUBSPOT_OAUTH_CLIENT_SECRET is not set");
    expect(said).toContain("/connect/hubspot/callback");
    expect(said).not.toContain("--founder-present, said by the founder");
  });

  it("waits on the founders' own account even when everything else is there", () => {
    const asked = realWorkRunWaitsOn(
      [
        "--real-attio",
        "--public-origin",
        "https://t.example.com",
        "--founder-present",
      ],
      { ATTIO_OAUTH_CLIENT_ID: "a", ATTIO_OAUTH_CLIENT_SECRET: "b" }
    );
    expect(asked?.waiting).toEqual([
      "waiting on the founders: an Attio workspace of their own (free up to 3 seats)",
    ]);
  });
});
