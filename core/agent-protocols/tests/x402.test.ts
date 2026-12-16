/**
 * x402 and A2A's x402 extension as plumbing (P6; AGP11 as changed, AGB-p6-p7-5), on a fake
 * resource server and a fake wallet on a test network: a resource that asks is never paid without
 * a yes bound to exactly its payee and amount, never on a main network or over the cap, never with
 * no wallet, and once paid its settlement is read; the A2A extension's metadata reads and answers
 * the same objects.
 */
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  a2aPaymentAnswer,
  a2aX402,
  chooseRequirement,
  payX402,
  readA2aPaymentAsk,
  readA2aReceipts,
  readPaymentRequired,
  x402Headers,
} from "@core/agent-protocols/x402";
import type {
  X402Policy,
  X402Required,
  X402Requirement,
  X402Settlement,
  X402Wallet,
} from "@core/agent-protocols/x402";

/** As `agentProtocols.x402` in `config/settings.ts` has it (its own test holds the two together). */
const policy: X402Policy = {
  testNetworks: ["eip155:84532", "eip155:43113"],
  schemes: ["exact"],
  maxAtomicUnits: 1_000_000,
  maxTimeoutSeconds: 300,
  maxRequiredBytes: 16 * 1024,
};
const digest = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const signal = new AbortController().signal;
const b64 = (value: X402Required | X402Settlement) =>
  Buffer.from(JSON.stringify(value)).toString("base64");

const resource = "https://api.example.test/report";
const testOption = {
  scheme: "exact",
  network: "eip155:84532",
  amount: "10000",
  asset: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
  payTo: "0x209693Bc6afc0C5328bA36FaF03C514EF312287C",
  maxTimeoutSeconds: 60,
};
const required: X402Required = {
  x402Version: 2,
  resource: { url: resource, description: "A report" },
  accepts: [testOption],
};

/** A resource behind x402 on a test network: 402 until a payment header comes, then the report. */
function fakeResource(options: { readonly accepts?: X402Requirement[] } = {}) {
  const seen: Record<string, string>[] = [];
  return {
    seen,
    send: async (_url: string, headers: Readonly<Record<string, string>>) => {
      seen.push({ ...headers });
      const paid = headers[x402Headers.signature];
      if (paid === undefined) {
        return {
          status: 402,
          header: (name: string) =>
            name === x402Headers.required
              ? b64({
                  ...required,
                  accepts: options.accepts ?? required.accepts,
                })
              : null,
        };
      }
      return {
        status: 200,
        header: (name: string) =>
          name === x402Headers.response
            ? b64({
                success: true,
                transaction: "0xfeedtest",
                network: "eip155:84532",
                amount: "10000",
              })
            : null,
      };
    },
  };
}

/** A wallet that signs nothing real: it names what it was asked to sign. */
function fakeWallet(): X402Wallet & { signed: unknown[] } {
  const signed: unknown[] = [];
  return {
    network: "eip155:84532",
    signed,
    sign: async (requirement) => {
      signed.push(requirement);
      return { signature: "0xtest", authorization: { to: requirement.payTo } };
    },
  };
}

describe("x402 as plumbing", () => {
  it("asks first, naming the payee and the amount, and signs nothing without the yes", async () => {
    const server = fakeResource();
    const wallet = fakeWallet();
    const asked = await payX402({
      url: resource,
      policy,
      wallet,
      digest,
      send: server.send,
      signal,
    });
    expect(asked.kind).toBe("ask");
    if (asked.kind !== "ask") return;
    expect(asked.question).toContain(testOption.payTo);
    expect(asked.question).toContain("10000");
    expect(asked.question).toContain("test network");
    expect(wallet.signed).toEqual([]);
    expect(server.seen).toEqual([{}]);
    // A yes to other terms is no yes.
    const wrong = await payX402({
      url: resource,
      policy,
      wallet,
      digest,
      send: server.send,
      yesHash: "0".repeat(64),
      signal,
    });
    expect(wrong.kind).toBe("ask");
    expect(wallet.signed).toEqual([]);
  });

  it("pays once on the bound yes, with the payment header, and reads the settlement", async () => {
    const server = fakeResource();
    const wallet = fakeWallet();
    const asked = await payX402({
      url: resource,
      policy,
      wallet,
      digest,
      send: server.send,
      signal,
    });
    if (asked.kind !== "ask") throw new Error("no ask");
    const paid = await payX402({
      url: resource,
      policy,
      wallet,
      digest,
      send: server.send,
      yesHash: asked.yesHash,
      signal,
    });
    expect(paid).toMatchObject({
      kind: "paid",
      status: 200,
      settlement: { success: true, network: "eip155:84532" },
    });
    expect(wallet.signed).toEqual([testOption]);
    const header = server.seen.at(-1)?.[x402Headers.signature] ?? "";
    expect(JSON.parse(Buffer.from(header, "base64").toString())).toMatchObject({
      x402Version: 2,
      accepted: testOption,
      payload: { signature: "0xtest" },
    });
  });

  it("signs nothing with no wallet, which is how it ships", async () => {
    const server = fakeResource();
    const asked = await payX402({
      url: resource,
      policy,
      wallet: undefined,
      digest,
      send: server.send,
      signal,
    });
    if (asked.kind !== "ask") throw new Error("no ask");
    expect(
      await payX402({
        url: resource,
        policy,
        wallet: undefined,
        digest,
        send: server.send,
        yesHash: asked.yesHash,
        signal,
      })
    ).toEqual({ kind: "off" });
    expect(
      server.seen.every((headers) => Object.keys(headers).length === 0)
    ).toBe(true);
  });

  it("refuses a main network, a scheme we do not take, too much, and a long window", () => {
    const refusal = (option: Partial<X402Requirement>) =>
      chooseRequirement(
        { ...required, accepts: [{ ...testOption, ...option }] },
        policy
      );
    expect(refusal({ network: "eip155:8453" })).toEqual({
      ok: false,
      why: "not_test_network",
    });
    expect(refusal({ scheme: "upto" })).toEqual({ ok: false, why: "scheme" });
    expect(refusal({ amount: "1000000000000" })).toEqual({
      ok: false,
      why: "too_much",
    });
    expect(refusal({ maxTimeoutSeconds: 86_400 })).toEqual({
      ok: false,
      why: "timeout",
    });
    // The cheapest of the options that fit.
    expect(
      chooseRequirement(
        {
          ...required,
          accepts: [
            { ...testOption, amount: "900" },
            { ...testOption, network: "eip155:8453", amount: "1" },
            { ...testOption, amount: "500" },
          ],
        },
        policy
      )
    ).toMatchObject({ ok: true, requirement: { amount: "500" } });
  });

  it("refuses a server whose only option is on a main network before asking anything", async () => {
    const server = fakeResource({
      accepts: [{ ...testOption, network: "eip155:8453" }],
    });
    expect(
      await payX402({
        url: resource,
        policy,
        wallet: fakeWallet(),
        digest,
        send: server.send,
        signal,
      })
    ).toEqual({ kind: "refused", why: "not_test_network" });
  });

  it("reads only a well-formed v2 header, within its size", () => {
    expect(readPaymentRequired(b64(required), policy)).toMatchObject({
      x402Version: 2,
    });
    const versionOne = Buffer.from(
      JSON.stringify({ ...required, x402Version: 1 })
    ).toString("base64");
    expect(readPaymentRequired(versionOne, policy)).toBe(undefined);
    expect(readPaymentRequired("not base64 json", policy)).toBe(undefined);
    expect(
      readPaymentRequired("A".repeat(policy.maxRequiredBytes + 1), policy)
    ).toBe(undefined);
  });
});

describe("A2A's x402 extension as plumbing", () => {
  it("reads another agent's ask, and answers with the payload or a no", () => {
    const ask = readA2aPaymentAsk({
      [a2aX402.keys.status]: "payment-required",
      [a2aX402.keys.required]: required,
    });
    expect(ask).toMatchObject({ accepts: [testOption] });
    expect(
      readA2aPaymentAsk({ [a2aX402.keys.status]: "payment-completed" })
    ).toBe(undefined);
    const choice = ask ? chooseRequirement(ask, policy) : undefined;
    if (!ask || !choice?.ok) throw new Error("no choice");
    expect(
      a2aPaymentAnswer({
        kind: "submitted",
        required: ask,
        requirement: choice.requirement,
        payload: { signature: "0xtest" },
      })
    ).toMatchObject({
      [a2aX402.keys.status]: "payment-submitted",
      [a2aX402.keys.payload]: { x402Version: 2, accepted: testOption },
    });
    expect(a2aPaymentAnswer({ kind: "rejected" })).toEqual({
      [a2aX402.keys.status]: "payment-rejected",
    });
  });

  it("reads the receipts of a completed payment and nothing before it", () => {
    expect(
      readA2aReceipts({
        [a2aX402.keys.status]: "payment-completed",
        [a2aX402.keys.receipts]: [
          { success: true, transaction: "0xfeed", network: "eip155:84532" },
        ],
      })
    ).toMatchObject({ completed: true, receipts: [{ transaction: "0xfeed" }] });
    expect(
      readA2aReceipts({ [a2aX402.keys.status]: "payment-submitted" })
    ).toBe(undefined);
  });
});
