import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { dataHandlingSchema } from "@core/control-plane/types";
import type { JsonObject } from "@core/control-plane/types";
import { RequiredParamMissingError } from "@core/ports/common";
import { openaiDefinition } from "../definition";
import { guardedFetch } from "../wire";

const handling = dataHandlingSchema.parse(openaiDefinition.handling);

function guard() {
  const egress = vi.fn<typeof fetch>(() => Promise.resolve(new Response("{}")));
  return { egress, send: guardedFetch(handling, egress) };
}

const responses = "https://api.openai.com/v1/responses";

function post(body: JsonObject) {
  return { method: "POST", body: JSON.stringify(body) };
}

describe("the wire guard", () => {
  it("lets a compliant request through", async () => {
    const { egress, send } = guard();
    await send(responses, post({ model: "m", store: false }));
    expect(egress).toHaveBeenCalledOnce();
  });

  it.each([
    ["store omitted", {}],
    ["store true", { store: true }],
  ])("blocks %s before any network call", async (_name, body) => {
    const { egress, send } = guard();
    await expect(send(responses, post(body))).rejects.toBeInstanceOf(
      RequiredParamMissingError
    );
    expect(egress).not.toHaveBeenCalled();
  });

  it("blocks a reasoning summary", async () => {
    const { egress, send } = guard();
    await expect(
      send(
        responses,
        post({
          store: false,
          reasoning: { effort: "low", summary: "detailed" },
        })
      )
    ).rejects.toMatchObject({ code: "openai.reasoning_summary" });
    expect(egress).not.toHaveBeenCalled();
  });

  it.each(["safety_identifier", "user", "metadata"])(
    "blocks the identity field %s, on every endpoint",
    async (field) => {
      const { egress, send } = guard();
      await expect(
        send(responses, post({ store: false, [field]: "someone" }))
      ).rejects.toMatchObject({ code: "openai.identity_field" });
      await expect(
        send("https://api.openai.com/v1/decisions", post({ [field]: "x" }))
      ).rejects.toMatchObject({ code: "openai.identity_field" });
      expect(egress).not.toHaveBeenCalled();
    }
  );

  it("fails closed on an endpoint it does not know", async () => {
    const { egress, send } = guard();
    await expect(
      send("https://api.openai.com/v1/files", post({ store: false }))
    ).rejects.toMatchObject({ code: "openai.unexpected_path" });
    expect(egress).not.toHaveBeenCalled();
  });

  it("fails closed on a body it cannot read", async () => {
    const { egress, send } = guard();
    await expect(
      send(responses, { method: "POST", body: "not json" })
    ).rejects.toMatchObject({ code: "openai.unreadable_request" });
    await expect(send(responses, { method: "POST" })).rejects.toMatchObject({
      code: "openai.unreadable_request",
    });
    expect(egress).not.toHaveBeenCalled();
  });

  it("does not require store on Decisions, which rejects it", async () => {
    const { egress, send } = guard();
    await send("https://api.openai.com/v1/decisions", post({ model: "m" }));
    expect(egress).toHaveBeenCalledOnce();
  });
});

/** What reached the network, as text, from the one call the guard let through. */
function sentBody(egress: ReturnType<typeof guard>["egress"]) {
  const [call] = egress.mock.calls;
  return z.string().parse(call?.[1]?.body);
}

describe("what the guard checked is what goes (decisions ORA11, LA1)", () => {
  it("sends an ordinary body byte for byte, as the SDK wrote it", async () => {
    const { egress, send } = guard();
    const body = JSON.stringify({
      model: "m",
      store: false,
      input: [{ role: "user", content: "hi" }],
    });
    await send(responses, { method: "POST", body });
    expect(sentBody(egress)).toBe(body);
  });

  it("sends a key given twice once, as it was checked, so the vendor cannot read the other", async () => {
    const { egress, send } = guard();
    // A parser that keeps the first of two would read `store: true` and keep the call.
    await send(responses, {
      method: "POST",
      body: '{"model":"m","store":true,"user":"someone","store":false,"user":null}',
    });
    const sent = sentBody(egress);
    expect(sent.match(/"store"/gu)).toHaveLength(1);
    expect(sent.match(/"user"/gu)).toHaveLength(1);
    expect(sent).not.toContain("someone");
    expect(JSON.parse(sent)).toEqual({ model: "m", store: false, user: null });
  });

  it("still refuses a key given twice whose last word is the one refused", async () => {
    const { egress, send } = guard();
    await expect(
      send(responses, {
        method: "POST",
        body: '{"model":"m","store":false,"store":true}',
      })
    ).rejects.toBeInstanceOf(RequiredParamMissingError);
    expect(egress).not.toHaveBeenCalled();
  });

  it.each([
    [
      "at the top",
      '{"model":"m","store":false,"__proto__":{"user":"someone","store":true}}',
    ],
    [
      "inside reasoning",
      '{"model":"m","store":false,"reasoning":{"effort":"low","__proto__":{"summary":"detailed"}}}',
    ],
    [
      "inside a message",
      '{"model":"m","store":false,"input":[{"role":"user","__proto__":{"content":"x"}}]}',
    ],
  ])(
    "refuses a field named __proto__ %s, which the check could not read",
    async (_where, body) => {
      const { egress, send } = guard();
      await expect(
        send(responses, { method: "POST", body })
      ).rejects.toMatchObject({ code: "openai.unreadable_request" });
      expect(egress).not.toHaveBeenCalled();
    }
  );

  it("refuses one on Decisions too", async () => {
    const { egress, send } = guard();
    await expect(
      send("https://api.openai.com/v1/decisions", {
        method: "POST",
        body: '{"model":"m","__proto__":{"user":"someone"}}',
      })
    ).rejects.toMatchObject({ code: "openai.unreadable_request" });
    expect(egress).not.toHaveBeenCalled();
  });
});
