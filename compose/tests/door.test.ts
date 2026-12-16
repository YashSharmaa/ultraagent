import { describe, expect, it, vi } from "vitest";
import { openDoor } from "@compose/door";
import { egressFetch } from "@compose/egress";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import { readEverySignoff } from "@tests/helpers/compliance";
import type { InboundWebhook } from "@core/ports/channel";
import { keepAttestationDaysAsWritten } from "@tests/helpers/made-up-attestations";

// Its moments are fixed in 2026 and handed to the policy, so the rows keep their own days.
keepAttestationDaysAsWritten();

const now = Date.parse("2026-11-10T12:00:00Z");

function composition(options: {
  readonly production: boolean;
  readonly env?: Readonly<Record<string, string>>;
  readonly overrides?: Readonly<Record<string, string | boolean>>;
}) {
  return createComposition({
    file: controlPlane,
    registry: adapterRegistry,
    production: options.production,
    now: () => now,
    readSignoffs: readEverySignoff,
    readEnv: (name) =>
      name === "CONTROL_PLANE_OVERRIDES" && options.overrides
        ? JSON.stringify(options.overrides)
        : options.env?.[name],
  });
}

const devEnv = { SIMULATOR_WEBHOOK_SECRET: "secret", OPENAI_API_KEY: "key" };

describe("the channel door", () => {
  it("is open for the simulator outside production", async () => {
    const door = await openDoor(
      composition({ production: false, env: devEnv }),
      "simulator"
    );
    expect(door?.adapter).toBe("simulator");
  });

  it("is shut in production, even with every variable set", async () => {
    expect(
      await openDoor(
        composition({ production: true, env: devEnv }),
        "simulator"
      )
    ).toBeUndefined();
  });

  it("is shut when its secret is missing, rather than open and unverified", async () => {
    expect(
      await openDoor(composition({ production: false }), "simulator")
    ).toBeUndefined();
  });

  it("is shut by a global kill switch", async () => {
    expect(
      await openDoor(
        composition({
          production: false,
          env: devEnv,
          overrides: { "adapters.simulator.enabled": false },
        }),
        "simulator"
      )
    ).toBeUndefined();
  });

  it("says nothing once a kill arrives, on any way out of it", async () => {
    const rows: { path: string; value: boolean }[] = [];
    const composed = createComposition({
      file: controlPlane,
      registry: adapterRegistry,
      production: false,
      now: () => now,
      readEnv: (name) => new Map(Object.entries(devEnv)).get(name),
      readDbOverrides: () => Promise.resolve(rows),
      refreshMs: 0,
    });
    const door = await openDoor(composed, "simulator");
    expect(door?.adapter).toBe("simulator");
    if (!door) return;
    rows.push({ path: "adapters.simulator.enabled", value: false });
    // A running process picks a stored kill up behind the scenes, within seconds.
    await vi.waitFor(async () => {
      const { plane } = await composed.world();
      expect(plane.adapters.simulator?.enabled).toBe(false);
    });
    const conversation = { channel: "simulator" as const, conversationId: "c" };
    const ctl = { market: "dev", signal: new AbortController().signal };
    expect(
      await door.tell(conversation, "x", { idempotencyKey: "k" }, ctl)
    ).toEqual([{ mode: "blocked", reason: "market" }]);
    expect(await door.decline(conversation, "x", "k", ctl)).toEqual([
      { mode: "blocked", reason: "market" },
    ]);
    expect(await door.ask(conversation, "x", [], "k", ctl)).toEqual({
      mode: "blocked",
      reason: "market",
    });
  });

  it("stays shut for a channel with no built adapter", async () => {
    expect(
      await openDoor(
        composition({ production: false, env: devEnv }),
        "telegram"
      )
    ).toBeUndefined();
  });

  it("does not need a live market, because a closed one must still be able to say no", async () => {
    const door = await openDoor(
      composition({
        production: false,
        env: devEnv,
        overrides: { "markets.dev.status": "off" },
      }),
      "simulator"
    );
    expect(door?.adapter).toBe("simulator");
  });

  it("hands the webhook to the adapter unread", async () => {
    const door = await openDoor(
      composition({ production: false, env: devEnv }),
      "simulator"
    );
    const forged: InboundWebhook = {
      method: "POST",
      url: "http://127.0.0.1/webhooks/simulator",
      headers: {},
      body: new TextEncoder().encode("{}"),
    };
    expect(
      await door?.receive(forged, {
        market: "door",
        signal: new AbortController().signal,
      })
    ).toEqual({ outcome: "rejected", status: 401 });
  });
});

describe("the simulator through the gate", () => {
  const ctl = { market: "dev", signal: new AbortController().signal };
  const conversation = { channel: "simulator" as const, conversationId: "c" };

  it("refuses every send on the dev market in production", async () => {
    const stack = composition({ production: true, env: devEnv }).stackFor(
      "dev"
    );
    await expect(
      stack.channel.say(
        conversation,
        [{ text: "x" }],
        { idempotencyKey: "k" },
        ctl
      )
    ).rejects.toMatchObject({ code: "chain.empty" });
    await expect(
      stack.llm.runtimeModel({ route: "reply" }, ctl)
    ).rejects.toMatchObject({ code: "chain.empty" });
  });

  it("cannot be reached from any real market", async () => {
    const stack = composition({ production: false, env: devEnv }).stackFor(
      "us"
    );
    await expect(
      stack.channel.say(
        conversation,
        [{ text: "x" }],
        { idempotencyKey: "k" },
        { market: "us", signal: new AbortController().signal }
      )
    ).rejects.toMatchObject({ code: "chain.empty" });
  });

  it("will not read a webhook through a market's own stack", async () => {
    const stack = composition({ production: false, env: devEnv }).stackFor(
      "dev"
    );
    await expect(
      stack.channel.receiveWebhook(
        {
          method: "POST",
          url: "http://127.0.0.1/",
          headers: {},
          body: new Uint8Array(),
        },
        ctl
      )
    ).rejects.toMatchObject({ code: "channel.webhook_not_market_scoped" });
  });
});

describe("the beta allowlist", () => {
  const ctl = { market: "us", signal: new AbortController().signal };

  it("holds for a subject, and work a turn already admitted is not stopped by it", async () => {
    const built = composition({
      production: true,
      env: { OPENAI_API_KEY: "key" },
      overrides: { "markets.us.status": "beta" },
    });
    await expect(
      built.stackFor("us").llm.runtimeModel({ route: "reply" }, ctl)
    ).rejects.toMatchObject({ code: "chain.empty" });
    // The reply route's own reasoning, `low` since step x4 (SXS4-1, SXR2I-4).
    await expect(
      built
        .stackFor("us", { asDeployment: true })
        .llm.runtimeModel({ route: "reply" }, ctl)
    ).resolves.toMatchObject({ reasoning: "low" });
  });

  it("does not open a closed market for deployment work", async () => {
    const built = composition({
      production: true,
      env: { OPENAI_API_KEY: "key" },
    });
    await expect(
      built
        .stackFor("eu", { asDeployment: true })
        .llm.runtimeModel(
          { route: "reply" },
          { market: "eu", signal: new AbortController().signal }
        )
    ).rejects.toMatchObject({ code: "chain.empty" });
  });
});

describe("the trace proxy", () => {
  const send = vi.fn<typeof fetch>(() => Promise.resolve(new Response()));

  it("cannot be turned on in production", async () => {
    send.mockClear();
    const egress = egressFetch({
      production: true,
      traceProxy: "http://127.0.0.1:9",
      fetch: send,
    });
    await egress("https://vendor.example/v1/x");
    expect(send.mock.calls[0]?.[0]).toBe("https://vendor.example/v1/x");
  });

  it("sends vendor traffic through it in development", async () => {
    send.mockClear();
    const egress = egressFetch({
      production: false,
      traceProxy: "http://127.0.0.1:9/",
      fetch: send,
    });
    await egress("https://vendor.example/v1/x?y=1");
    expect(send.mock.calls[0]?.[0]).toBe(
      "http://127.0.0.1:9/vendor.example/v1/x?y=1"
    );
  });

  it("leaves local traffic alone", async () => {
    send.mockClear();
    const egress = egressFetch({
      production: false,
      traceProxy: "http://127.0.0.1:9",
      fetch: send,
    });
    await egress("http://127.0.0.1:7777/cb");
    expect(send.mock.calls[0]?.[0]).toBe("http://127.0.0.1:7777/cb");
  });
});
