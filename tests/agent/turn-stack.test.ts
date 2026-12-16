/**
 * What a tool's model hears when its work on a vendor's own client meets the gate. A refusal
 * reads the same whatever the reason, with no vendor and no code in it. Something going wrong
 * once the gate had said yes stays what it is, because a tool may want to say so.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApprovalRequiredError,
  PortDeniedError,
  PortError,
} from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import { toolContextFor } from "@tests/helpers/tool-context";

interface HoistedGate {
  refusal?: Error;
  readonly asked: { readonly port: string; readonly adapter: string }[];
}

const gate = vi.hoisted((): HoistedGate => ({ asked: [] }));

vi.mock("@compose/production", () => ({
  productionComposition: {
    stackFor: () => ({
      throughOwnClient: (
        port: string,
        adapter: string,
        _ctl: Ctl,
        work: () => Promise<string>
      ) => {
        gate.asked.push({ port, adapter });
        return gate.refusal ? Promise.reject(gate.refusal) : work();
      },
    }),
  },
}));
vi.mock("@agent/lib/turn-routing", () => ({
  resolveTurnRouting: () =>
    Promise.resolve({ market: "us", correlationHash: "subject" }),
}));

const { throughOwnClient } = await import("@agent/lib/turn-stack");

const target = {
  port: "browser",
  adapter: "kernel",
  what: "Browser work",
} as const;
const context = () => toolContextFor({});

describe("work on a vendor's own client", () => {
  beforeEach(() => {
    gate.refusal = undefined;
    gate.asked.length = 0;
  });

  it("goes through the gate, under the port and adapter it says", async () => {
    await expect(
      throughOwnClient(context(), target, () => Promise.resolve("done"))
    ).resolves.toBe("done");
    expect(gate.asked).toEqual([{ port: "browser", adapter: "kernel" }]);
  });

  it.each([
    [
      "a kill",
      new PortDeniedError([
        { step: "toggle", code: "toggle.off", detail: "off" },
      ]),
    ],
    ["a rule that wants a yes", new ApprovalRequiredError("a-rule")],
    ["a ceiling", new PortError("spend.ceiling", "At the ceiling.")],
  ])("says the same, and no more, for %s", async (_name, refusal) => {
    gate.refusal = refusal;
    const work = vi.fn<() => Promise<string>>(() => Promise.resolve("done"));
    const seen = await throughOwnClient(context(), target, work).catch(
      (cause: unknown) => cause
    );
    expect(work).not.toHaveBeenCalled();
    expect(seen).toBeInstanceOf(Error);
    expect(String(seen)).toContain(
      "Browser work is not available where this person is right now."
    );
    for (const hidden of ["kernel", "toggle", "a-rule", "ceiling", "spend"]) {
      expect(String(seen)).not.toContain(hidden);
    }
  });

  it("does not call a vendor's failure a refusal", async () => {
    const failure = new PortError("browser.timeout", "It took too long.");
    await expect(
      throughOwnClient(context(), target, () => Promise.reject(failure))
    ).rejects.toBe(failure);
  });
});
