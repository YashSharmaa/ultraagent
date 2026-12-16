/**
 * A deletion from the store only takes away, so it reaches the market's listed store whatever the
 * market now allows (finding 83 of the cold audit), as a vendor erasure and a connector's revoke
 * do: a store killed in the plane, or a market gone to hold, still has a person's bytes taken
 * out. Reads and writes stay on the gate, and refuse.
 */
import { describe, expect, it } from "vitest";
import { createComposition } from "@compose/stack";
import type { ControlPlaneInput } from "@core/control-plane/types";
import type { AdapterFor } from "@core/ports/catalog";
import type { LlmPort } from "@core/ports/llm";
import type { ChannelPort } from "@core/ports/channel";
import { defineAdapter, plannedAdapter } from "@core/ports/common";
import { testHandling, testNow, testPlane } from "@tests/helpers/control-plane";

function storeNamed(id: string, calls: string[]): AdapterFor<"blob"> {
  return defineAdapter({
    handling: testHandling(id, "blob"),
    requiredEnv: [],
    create() {
      return {
        put: () => {
          calls.push(`${id}:put`);
          return Promise.resolve();
        },
        get: () => {
          calls.push(`${id}:get`);
          return Promise.resolve(undefined);
        },
        list: () => Promise.resolve([]),
        delete: (key) => {
          calls.push(`${id}:delete:${key}`);
          return Promise.resolve();
        },
        deletePrefix: (prefix) => {
          calls.push(`${id}:deletePrefix:${prefix}`);
          return Promise.resolve(2);
        },
        copy: (from, to) => {
          calls.push(`${id}:copy:${from}:${to}`);
          return Promise.resolve();
        },
      };
    },
  });
}

function composeWith(edit: (input: ControlPlaneInput) => void) {
  const calls: string[] = [];
  const composition = createComposition({
    file: testPlane((input) => {
      const stack = input.stacks.main;
      if (stack) stack.blob = ["blob-a"];
      edit(input);
    }),
    registry: [
      plannedAdapter<"llm", LlmPort>({
        handling: testHandling("llm-a", "llm"),
      }),
      plannedAdapter<"llm", LlmPort>({
        handling: testHandling("llm-b", "llm"),
      }),
      plannedAdapter<"channel", ChannelPort>({
        handling: testHandling("chat-a", "channel"),
      }),
      plannedAdapter<"channel", ChannelPort>({
        handling: testHandling("chat-b", "channel"),
      }),
      storeNamed("blob-a", calls),
    ],
    readEnv: () => undefined,
    production: true,
    now: () => testNow,
    decisionSink: () => Promise.resolve(),
  });
  return { composition, calls };
}

const ctl = () => ({ market: "us", signal: new AbortController().signal });

describe("a deletion from the store", () => {
  it("reaches the listed store with the store killed in the plane", async () => {
    const { composition, calls } = composeWith((input) => {
      const us = input.markets.us;
      if (us) us.adapters = { "blob-a": { enabled: false } };
    });
    const blob = composition.stackFor("us", { asDeployment: true }).blob;
    await blob.delete("uploads/c1/a", ctl());
    expect(await blob.deletePrefix("uploads/c1", ctl())).toBe(2);
    expect(calls, "a kill kept a person's bytes in the store").toEqual([
      "blob-a:delete:uploads/c1/a",
      "blob-a:deletePrefix:uploads/c1",
    ]);
    // A read still answers to the kill.
    await expect(blob.get("uploads/c1/a", ctl())).rejects.toThrow(
      'No adapter can serve port "blob"'
    );
  });

  it("reaches the listed store in a market on hold", async () => {
    const { composition, calls } = composeWith((input) => {
      const us = input.markets.us;
      if (us) us.status = "hold";
    });
    await composition
      .stackFor("us", { asDeployment: true })
      .blob.deletePrefix("uploads/c2", ctl());
    expect(calls).toEqual(["blob-a:deletePrefix:uploads/c2"]);
  });

  it("reads what it must take out of the listed store in a market on hold, and writes nothing (gate stage)", async () => {
    const { composition, calls } = composeWith((input) => {
      const us = input.markets.us;
      if (us) us.status = "hold";
    });
    const stack = composition.stackFor("us", { asDeployment: true });
    // A deletion finds which link states are theirs before it takes them out (A2G3).
    const deleting = stack.blobForDeletion;
    expect(await deleting.list("intake", ctl())).toEqual([]);
    await deleting.get("intake/link-1", ctl());
    await deleting.delete("intake/link-1", ctl());
    expect(
      calls,
      "a market on hold kept a deletion from reading what it had to delete"
    ).toEqual(["blob-a:get", "blob-a:delete:intake/link-1"]);
    await expect(
      deleting.put("intake/link-2", new Uint8Array(), {}, ctl())
    ).rejects.toThrow("A deletion writes nothing.");
    // The store everything else reads still answers to the hold.
    await expect(stack.blob.list("intake", ctl())).rejects.toThrow(
      'No adapter can serve port "blob"'
    );
  });

  it("still checks the key before any store", async () => {
    const { composition, calls } = composeWith(() => undefined);
    await expect(
      composition
        .stackFor("us", { asDeployment: true })
        .blob.delete("../escape", ctl())
    ).rejects.toThrow("This is not a valid blob key.");
    expect(calls).toEqual([]);
  });
});

// C3V19 (cold verifier c1): a copy writes, so it answers to the plane as a put does (C3A5), and
// never reaches a store the market has killed, as a deletion would.
describe("a copy in the store", () => {
  it("is refused with the store killed in the plane, and reaches nothing", async () => {
    const { composition, calls } = composeWith((input) => {
      const us = input.markets.us;
      if (us) us.adapters = { "blob-a": { enabled: false } };
    });
    const blob = composition.stackFor("us", { asDeployment: true }).blob;
    await expect(
      blob.copy("uploads/c1/a", "held/uploads/c1/a", ctl())
    ).rejects.toThrow('No adapter can serve port "blob"');
    expect(calls).toEqual([]);
  });

  it("reaches the market's own store when it may", async () => {
    const { composition, calls } = composeWith(() => undefined);
    await composition
      .stackFor("us", { asDeployment: true })
      .blob.copy("uploads/c1/a", "held/uploads/c1/a", ctl());
    expect(calls).toEqual(["blob-a:copy:uploads/c1/a:held/uploads/c1/a"]);
  });
});
