import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

beforeEach(() => {
  vi.resetModules();
  vi.stubEnv("BETTER_AUTH_URL", "");
  vi.stubEnv("EVE_NEXT_PRODUCTION_ORIGIN", "");
  vi.stubEnv("PUBLIC_FILES_ORIGIN", "");
  vi.stubEnv("WEB_APP_ORIGIN", "");
  vi.stubEnv("LIVE_TUNNEL", "");
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@example.com/database");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("application origin", () => {
  it("is the origin of what it is told", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://assistant.example/path");

    const { applicationOrigin } = await import("@shared/environment/origin");

    expect(applicationOrigin()).toBe("https://assistant.example");
  });

  it("fails clearly when a production host has no URL", async () => {
    const { applicationOrigin } = await import("@shared/environment/origin");

    expect(() => applicationOrigin()).toThrow("Set BETTER_AUTH_URL");
  });
});

describe("where the agent is", () => {
  it("is its address on this deployment's own network, which the public address does not serve", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://assistant.example");
    vi.stubEnv("EVE_NEXT_PRODUCTION_ORIGIN", "http://agent:3100");

    const { agentOrigin } = await import("@shared/environment/origin");

    expect(agentOrigin()).toBe("http://agent:3100");
  });

  it("is the public address where the two are hosted together", async () => {
    vi.stubEnv("BETTER_AUTH_URL", "https://assistant.example");

    const { agentOrigin } = await import("@shared/environment/origin");

    expect(agentOrigin()).toBe("https://assistant.example");
  });
});

/** The module as a server started with these would read it. */
async function originsWith(values: Readonly<Record<string, string>>) {
  vi.resetModules();
  for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value);
  return import("@shared/environment/origin");
}

describe("an address a phone can open (decision LK1)", () => {
  it("is none for this machine, a private network or plain http", async () => {
    for (const address of [
      "http://localhost:3000",
      "https://localhost:3000",
      "https://127.0.0.1:4310",
      "https://192.168.1.20",
      "https://mac.local",
      "http://assistant.example",
    ]) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each one is a server started afresh, one at a time.
      const { publicOrigin } = await originsWith({ BETTER_AUTH_URL: address });
      expect({ address, origin: publicOrigin() }).toEqual({
        address,
        origin: undefined,
      });
    }
  });

  it("is the deployment's https address, a tunnel's included", async () => {
    expect(
      (
        await originsWith({ BETTER_AUTH_URL: "https://assistant.example" })
      ).publicOrigin()
    ).toBe("https://assistant.example");
    expect(
      (
        await originsWith({
          BETTER_AUTH_URL: "https://quiet-river-1234.trycloudflare.com",
        })
      ).publicOrigin()
    ).toBe("https://quiet-river-1234.trycloudflare.com");
  });

  it("serves the web app's pages only off a development tunnel, whose gate passes the agent's links alone", async () => {
    const tunnel = "https://quiet-river-1234.trycloudflare.com";
    const underTunnel = await originsWith({
      BETTER_AUTH_URL: tunnel,
      NODE_ENV: "development",
      LIVE_TUNNEL: "cloudflared",
    });
    expect(underTunnel.publicOrigin()).toBe(tunnel);
    expect(underTunnel.publicWebOrigin()).toBeUndefined();
    const deployed = await originsWith({
      BETTER_AUTH_URL: tunnel,
      NODE_ENV: "production",
      LIVE_TUNNEL: "cloudflared",
    });
    expect(deployed.publicWebOrigin()).toBe(tunnel);
  });
});

describe("the web app's pages and made files behind a development ingress (decision RH3)", () => {
  const named = "https://t.example.com";

  it("opens the web app's pages through the ingress once the web app runs beside the agent", async () => {
    const without = await originsWith({
      BETTER_AUTH_URL: named,
      NODE_ENV: "development",
      LIVE_TUNNEL: "cloudflared",
    });
    expect(without.publicWebOrigin()).toBeUndefined();
    const beside = await originsWith({
      BETTER_AUTH_URL: named,
      NODE_ENV: "development",
      LIVE_TUNNEL: "cloudflared",
      WEB_APP_ORIGIN: "http://127.0.0.1:4311",
    });
    expect(beside.publicOrigin()).toBe(named);
    expect(beside.publicWebOrigin()).toBe(named);
  });

  it("sends made things to their own host when one is set, and to none when it cannot open", async () => {
    const together = await originsWith({ BETTER_AUTH_URL: named });
    expect(together.publicFilesOrigin()).toBe(named);
    expect(together.filesOrigin()).toBe(named);
    const apart = await originsWith({
      BETTER_AUTH_URL: "https://app.example.com",
      PUBLIC_FILES_ORIGIN: "https://files.example.com/",
    });
    expect(apart.publicOrigin()).toBe("https://app.example.com");
    expect(apart.publicFilesOrigin()).toBe("https://files.example.com");
    expect(apart.filesOrigin()).toBe("https://files.example.com");
    const broken = await originsWith({
      BETTER_AUTH_URL: "https://app.example.com",
      PUBLIC_FILES_ORIGIN: "http://files.example.com",
    });
    expect(broken.publicFilesOrigin()).toBeUndefined();
    const local = await originsWith({
      BETTER_AUTH_URL: "http://localhost:3000",
      PUBLIC_FILES_ORIGIN: "",
    });
    expect(local.publicFilesOrigin()).toBeUndefined();
    expect(local.filesOrigin()).toBe("http://localhost:3000");
  });
});
