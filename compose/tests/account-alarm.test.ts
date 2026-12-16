/**
 * The vendor account alarm's wiring (decisions BAL1 to BAL6, RAP1 to RAP3): the wire's two signals
 * (a refusal with the kind it names and its host, a paid call answered with when it was sent), the
 * kind a failed call names, and which vendor account an adapter is by the host it called and what
 * the running plane uses it for. The mail itself, claimed in real SQL, is
 * `tests/compose/account-alarm-mail.test.ts`. Nothing leaves the process.
 */
import { describe, expect, it } from "vitest";
import controlPlane from "@config/control-plane";
import { adapterRegistry } from "@compose/registry";
import { vendorAccountOf, vendorPortsOn } from "@compose/account-alarm";
import { watchedFetch } from "@compose/watch";
import { PortError } from "@core/ports/common";
import { accountFailureOfCause, LlmUnavailableError } from "@core/ports/llm";

const key = `sk-${"x".repeat(24)}`;
const personWords = "remind me to call mum at 8";

function wired(
  answer: (url: string, method: string) => Response,
  routeOnly?: (url: URL) => boolean,
  forbiddenIsTheKey?: boolean
) {
  const refused: [string, string, string][] = [];
  const answered: [number, string][] = [];
  let clock = 1000;
  const fetch = watchedFetch({
    fetch: (target, init) =>
      Promise.resolve(
        answer(
          target instanceof Request ? target.url : String(target),
          init?.method ?? "GET"
        )
      ),
    adapter: "openai",
    telemetry: () => undefined,
    onAccountRefused: (market, kind, host) => {
      refused.push([market, kind, host]);
    },
    onAccountAnswered: (sentAt, host) => {
      answered.push([sentAt, host]);
    },
    now: () => (clock += 1),
    routeOnly,
    forbiddenIsTheKey,
  });
  return { fetch, refused, answered };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

async function drained() {
  for (let turn = 0; turn < 20; turn += 1) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each turn lets the next query finish.
    await settle();
  }
}
describe("the wire's account signals", () => {
  // The cold check of RAP1: a 403 is most often about the target (a person who blocked the bot), so
  // it names a refusal only where the adapter's own mapper reads it as our key's (RAP11).
  it.each([
    [false, []],
    [true, [["deployment", "refused", "other.example"]]],
  ])(
    "names each refusal's kind and host: a 402 is credit, a 401 a refusal that says neither, a 403 one only where the adapter reads it so (%s)",
    async (forbiddenIsTheKey, forbidden) => {
      const { fetch, refused } = wired(
        (url) =>
          new Response(
            JSON.stringify({ error: { message: `${key} ${personWords}` } }),
            {
              status: url.endsWith("/402")
                ? 402
                : url.endsWith("/401")
                  ? 401
                  : url.endsWith("/403")
                    ? 403
                    : 429,
            }
          ),
        undefined,
        forbiddenIsTheKey
      );
      await fetch("https://vendor.example/402", { method: "POST" });
      await fetch("https://vendor.example/401", { method: "POST" });
      await fetch("https://other.example/403", { method: "POST" });
      await fetch("https://vendor.example/429", { method: "POST" });
      await drained();
      expect(refused).toEqual([
        ["deployment", "out_of_credit", "vendor.example"],
        ["deployment", "refused", "vendor.example"],
        ...forbidden,
      ]);
    }
  );

  // The cold check of RAP1: a 429 with no length was read whole before its size was checked.
  it("reads no more of a 429's copy than an error object takes, whatever its length says", async () => {
    const chunk = 1024;
    let pulled = 0;
    const large = () =>
      new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            // Four megabytes, so a reader with no cap reads it all and this fails, not the worker.
            if (pulled >= 4096 * chunk) {
              controller.close();
              return;
            }
            pulled += chunk;
            // A quota code past the cap is never read, so it names nothing.
            controller.enqueue(
              new TextEncoder().encode(
                pulled > 64 * chunk
                  ? '"insufficient_quota"'.padEnd(chunk, " ")
                  : " ".repeat(chunk)
              )
            );
          },
        },
        { highWaterMark: 0 }
      );
    const { fetch, refused } = wired(
      () => new Response(large(), { status: 429 })
    );
    const answer = await fetch("https://api.vendor.example/large", {
      method: "POST",
    });
    expect(answer.headers.get("content-length")).toBeNull();
    await drained();
    expect(refused).toEqual([]);
    // The copy stops at the cap: the caller's own body is untouched, and read only if it wants.
    expect(pulled).toBeLessThanOrEqual(16_384 + 2 * chunk);
    await answer.body?.cancel();
  });

  // Cold review D1: the guard, the reader, speech, pictures and search answer a spent quota with a
  // 429 and their own code, and nothing was raised for it.
  it("reads a 429 as spent credit only by the vendor's own quota code, and hands the body on whole", async () => {
    const quota = JSON.stringify({
      error: {
        message: `You exceeded your current quota. ${personWords}`,
        type: "insufficient_quota",
        code: "insufficient_quota",
      },
    });
    const { fetch, refused } = wired((url) =>
      url.endsWith("/quota")
        ? new Response(quota, { status: 429 })
        : url.endsWith("/billing")
          ? Response.json(
              { error: { code: "billing_hard_limit_reached" } },
              { status: 429 }
            )
          : url.endsWith("/words")
            ? // The words alone say nothing: only a code from the closed list does.
              Response.json(
                { error: { message: "insufficient_quota", code: "rate" } },
                { status: 429 }
              )
            : Response.json(
                { error: { code: "rate_limit_exceeded" } },
                { status: 429 }
              )
    );
    const answer = await fetch("https://api.vendor.example/quota", {
      method: "POST",
    });
    expect(await answer.text()).toBe(quota);
    await fetch("https://api.vendor.example/billing", { method: "POST" });
    await fetch("https://api.vendor.example/words", { method: "POST" });
    await fetch("https://api.vendor.example/rate", { method: "POST" });
    await drained();
    expect(refused).toEqual([
      ["deployment", "out_of_credit", "api.vendor.example"],
      ["deployment", "out_of_credit", "api.vendor.example"],
    ]);
  });

  it("names no refusal on a route whose refusals are its own, a 429 included", async () => {
    const { fetch, refused } = wired(
      () =>
        Response.json(
          { error: { code: "insufficient_quota" } },
          { status: 429 }
        ),
      (url) => url.pathname.startsWith("/own")
    );
    await fetch("https://vendor.example/own/thing", { method: "POST" });
    await drained();
    expect(refused).toEqual([]);
  });

  it("counts a POST answered 2xx as a paid call taken, with when it was sent, and never a GET", async () => {
    const { fetch, answered } = wired(
      () => new Response("{}", { status: 200 })
    );
    await fetch("https://vendor.example/v1/models");
    await fetch("https://vendor.example/v1/responses", { method: "POST" });
    await fetch(
      new Request("https://vendor.example/v1/responses", { method: "POST" })
    );
    expect(answered).toEqual([
      [1002, "vendor.example"],
      [1003, "vendor.example"],
    ]);
  });

  it("never counts an answer on a route whose refusals are its own", async () => {
    const { fetch, answered } = wired(
      () => new Response("{}", { status: 200 }),
      (url) => url.pathname.startsWith("/own")
    );
    await fetch("https://vendor.example/own/thing", { method: "POST" });
    expect(answered).toEqual([]);
  });
});

describe("the kind a failed call names", () => {
  it("reads credit and key from the adapter's reason, and nothing from any other failure", () => {
    expect(accountFailureOfCause(new LlmUnavailableError("billing"))).toBe(
      "out_of_credit"
    );
    expect(accountFailureOfCause(new LlmUnavailableError("auth"))).toBe(
      "key_refused"
    );
    expect(
      accountFailureOfCause(new LlmUnavailableError("rate_limited"))
    ).toBeUndefined();
    expect(
      accountFailureOfCause(new PortError("llm.billing", "Out."))
    ).toBeUndefined();
    expect(accountFailureOfCause(new Error("billing"))).toBeUndefined();
  });
});

describe("which vendor account, and what it serves", () => {
  it("is the deployment's own key alone", () => {
    expect(vendorAccountOf("openai")).toBe("openai");
    expect(vendorAccountOf("openai-guard")).toBe("openai");
    for (const adapter of [
      "openai-ocr",
      "openai-transcribe",
      "openai-image",
      "openai-web-search",
    ]) {
      expect(vendorAccountOf(adapter, "api.openai.com")).toBe("openai");
    }
    expect(vendorAccountOf("brave")).toBe("brave");
    // A person's own token, and our own code, are no account of ours.
    expect(vendorAccountOf("google-mail")).toBeUndefined();
    expect(vendorAccountOf("own-reader")).toBeUndefined();
    expect(vendorAccountOf("nobody-listed")).toBeUndefined();
  });

  // Cold review D2: memory search's reranks spend OpenRouter's key, and were read as OpenAI's, so
  // one answered "back" for OpenAI while it was still out.
  it("is the vendor whose key a call spends, by the host it went to", () => {
    expect(vendorAccountOf("openai-openrouter-memory", "api.openai.com")).toBe(
      "openai"
    );
    expect(vendorAccountOf("openai-openrouter-memory", "openrouter.ai")).toBe(
      "openrouter"
    );
    expect(vendorAccountOf("openai-openrouter-memory")).toBe("openai");
  });

  it("names the model calls and the content screen for the model vendor on the running file", () => {
    const ports = vendorPortsOn(controlPlane, adapterRegistry, "openai");
    expect(ports).toContain("llm");
    expect(ports).toContain("content-screen");
    expect(vendorPortsOn(undefined, adapterRegistry, "openai")).toEqual([]);
  });
});
