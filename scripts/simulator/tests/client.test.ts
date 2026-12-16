import { afterEach, describe, expect, it } from "vitest";
import { SimulatorClient } from "../client";

const clients: SimulatorClient[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
});

async function started(options: { readonly callbackHost?: string }) {
  const client = new SimulatorClient({
    baseUrl: "http://127.0.0.1:9",
    secret: "made-up-secret",
    ...options,
  });
  clients.push(client);
  await client.start();
  return client;
}

describe("the simulator client's callback", () => {
  it("is this machine's loopback when nothing else is named", async () => {
    const client = await started({});
    expect(client.callbackUrl).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/callback$/u
    );
    expect(client.callbackUrl).toBe(client.localCallbackUrl);
  });

  it("names a stack's harness to the server and still listens on loopback (HS6)", async () => {
    const client = await started({ callbackHost: "harness:63103" });
    expect(client.callbackUrl).toBe("http://harness:63103/callback");
    expect(client.localCallbackUrl).toMatch(
      /^http:\/\/127\.0\.0\.1:\d+\/callback$/u
    );
    // A relay hands the server's call to the local address, and the client sees it as its own.
    const response = await fetch(client.localCallbackUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "bubble",
        text: "made up",
        conversationId: "c1",
      }),
    });
    expect(response.status).toBe(204);
    expect(client.events).toMatchObject([
      { type: "bubble", text: "made up", conversationId: "c1" },
    ]);
  });
});
