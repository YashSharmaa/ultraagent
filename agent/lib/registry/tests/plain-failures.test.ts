/**
 * The outside review of 7 December, Part C 3 (decisions ONP1 and ONP7): a tool that let a port's, a
 * vendor's or the gate's error escape handed the model that error's own text, through eve's
 * `toString()` of a failed call ("EmptyChainError: No adapter can serve port "team-chat" in market
 * "in".", "Denied: toggle.feature_off.", "Graph's answer to a post did not parse."), and the model
 * said it on. Each such failure now reads as the registry's plain note of what it means, decided by
 * its type, its typed code and fields and its `retryable` field, never its words: a send that may
 * have landed is never offered again as unsent (RLY62), a failure that will not pass is offered no
 * retry, and an approval, a thing already done, a limit of their own account, a lapsed sign-in, a
 * thing not there and a value not taken keep their meaning. The error itself, its class, code and
 * message, is kept for our own logs and every `instanceof`; an error a tool wrote for the model
 * keeps its words. Made-up ports, markets and adapters.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { BrowserSiteRefusedError } from "@core/ports/browser";
import { ChannelSendError } from "@core/ports/channel";
import {
  AdapterNotBuiltError,
  ApprovalRequiredError,
  EmptyChainError,
  PortDeadlineError,
  PortDeniedError,
  PortError,
  PortUnsupportedError,
  RequiredParamMissingError,
  VendorStatusError,
} from "@core/ports/common";
import { vendorLimitError } from "@core/ports/pacing";
import { promptSeeds } from "@config/prompts/seeds";
import { toolContextFor } from "@tests/helpers/tool-context";
import { registeredTool } from "../define";

/** A note's words, from its seed. */
function noteOf(id: string) {
  const body = promptSeeds.find((seed) => seed.id === id)?.body;
  if (body === undefined) throw new Error(`No seed ${id}`);
  return body;
}

/** A tool that fails with this, sync or awaited, as eve calls it. */
function failingWith(cause: Error, awaited: boolean) {
  return registeredTool("tool/teams-conversations", {
    inputSchema: z.object({}),
    execute: awaited
      ? async () => {
          await Promise.resolve();
          throw cause;
        }
      : () => {
          throw cause;
        },
  });
}

/** What eve hands the model for a failed call: the error's `toString()` (`modelFacingError`). */
async function modelReads(cause: Error, awaited: boolean) {
  const tool = failingWith(cause, awaited);
  // The very error escapes the call, so what eve reads of it is its own `toString()`.
  await expect(
    Promise.resolve().then(() => tool.execute({}, toolContextFor()))
  ).rejects.toBe(cause);
  return String(cause);
}

/** Every way it reads, sync and awaited, the same each time. */
async function readsBothWays(make: () => Error) {
  const reads: string[] = [];
  for (const awaited of [false, true]) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Each way of failing in turn.
    reads.push(await modelReads(make(), awaited));
  }
  expect(reads[0]).toBe(reads[1]);
  return reads[0];
}

/** No adapter, port, vendor, policy or variable of ours reaches the model. */
const plumbing =
  /adapter|port\b|Denied|Graph|toggle|429|Error:|chain|market "|param|declared/u;

const posted = "A post's answer broke off, so it may have landed.";

describe("a tool's failure, as the model reads it (ONP1, ONP7)", () => {
  it.each([
    // (1) A send whose answer was lost (RLY62): never flattened into "did not work, try again".
    [
      "a post that may have landed",
      () =>
        new PortError(
          "connector.outcome_unknown",
          "Graph's answer to a post did not parse."
        ),
      "note/tool.failed.maybe-done",
    ],
    [
      "a post whose answer never came",
      () =>
        new PortError("connector.outcome_unknown", "Slack did not answer.", {
          retryable: false,
        }),
      "note/tool.failed.maybe-done",
    ],
    [
      "a channel send whose landing is unknown",
      () =>
        new ChannelSendError("chat.server", "The chat app did not answer.", {
          failure: "unreachable",
          landing: "unknown",
          resendable: false,
          landed: [],
          retryable: false,
        }),
      "note/tool.failed.maybe-done",
    ],
    [
      "the gate's ask for an approval",
      () => new ApprovalRequiredError("rules.send_needs_yes"),
      "note/tool.failed.needs-yes",
    ],
    [
      "a thing already done",
      () =>
        new PortError("booking.already_cancelled", "Seller has no such order."),
      "note/tool.failed.already-done",
    ],
    [
      "a lapsed sign-in",
      () => new PortError("connector.unauthorized", "Graph said 401."),
      "note/tool.failed.not-connected",
    ],
    [
      "a limit of their own account",
      () => new PortError("connector.quota", "Their drive is full."),
      "note/tool.failed.account-limit",
    ],
    [
      "a thing not there",
      () => new PortError("connector.not_found", "Nothing by that id."),
      "note/tool.failed.not-found",
    ],
    [
      "a value not taken",
      () => new PortError("crm.bad_date", "A date as YYYY-MM-DD, please."),
      "note/tool.failed.not-accepted",
    ],
    // (2) and (3) Lasting, by type: none passes by trying again.
    [
      "a chain with nothing to serve",
      () => new EmptyChainError("in", "team-chat", []),
      "note/tool.failed.lasting",
    ],
    [
      "the gate's refusal",
      () =>
        new PortDeniedError([
          { step: "toggle", code: "toggle.feature_off", detail: "Off here." },
        ]),
      "note/tool.failed.lasting",
    ],
    [
      "the last adapter of a chain, declared and not built",
      () => new AdapterNotBuiltError("vendor-x"),
      "note/tool.failed.lasting",
    ],
    [
      "the last adapter of a chain, without the capability",
      () => new PortUnsupportedError("vendor-x", "threads"),
      "note/tool.failed.lasting",
    ],
    [
      "a wire parameter our declaration needs",
      () => new RequiredParamMissingError("vendor-x", "store"),
      "note/tool.failed.lasting",
    ],
    // (2) Passing, by type and `retryable`.
    [
      "a vendor's rate",
      () =>
        new VendorStatusError("connector.rate", "Microsoft Graph said 429.", {
          status: 429,
          reason: "rate",
          retryable: false,
        }),
      "note/tool.failed",
    ],
    [
      // As a mail connector throws it on a 429 (the inbox read of e2e-work's 'GRV forever').
      "a vendor's per-user rate, as `vendorLimitError` names it",
      () =>
        vendorLimitError(
          { status: 429, reason: "rate_user", retryAfterMs: undefined },
          "Google"
        ) ?? new Error("vendorLimitError read no limit"),
      "note/tool.failed",
    ],
    [
      "a deadline that passed",
      () => new PortDeadlineError(),
      "note/tool.failed",
    ],
    [
      "a bare failure the chain may try again",
      () =>
        new PortError("connector.unreachable", "vendor-x did not answer.", {
          retryable: true,
        }),
      "note/tool.failed",
    ],
    [
      "a vendor's day's quota",
      () =>
        new VendorStatusError("search.status", "vendor-x's day is used up.", {
          status: 429,
          reason: "quota_day",
          retryable: false,
        }),
      "note/tool.failed.stopped",
    ],
    [
      "a bare failure the chain may not try again",
      () => new PortError("connector.status", "vendor-x said 418."),
      "note/tool.failed.stopped",
    ],
  ])("reads %s as its own plain note, sync or awaited", async (_, make, id) => {
    const read = await readsBothWays(make);
    expect(read).toBe(noteOf(id));
    expect(read).not.toMatch(plumbing);
    // Our logs keep what happened.
    expect(make().message).not.toBe(read);
  });

  it("never tells the model a send that may have landed did not work, and never to send it again unasked (1)", async () => {
    const read = await readsBothWays(
      () => new PortError("connector.outcome_unknown", posted)
    );
    expect(read).toMatch(/may already have gone through/u);
    expect(read).toMatch(
      /Never send or do it again unless they ask you to after hearing this/u
    );
    expect(read).toMatch(/check that first/u);
    expect(read).not.toMatch(/did not work|offer to try again/u);
  });

  it("offers a retry only where trying again may work (2)", () => {
    expect(noteOf("note/tool.failed")).toMatch(/offer to try again/u);
    for (const id of [
      "note/tool.failed.lasting",
      "note/tool.failed.stopped",
      "note/tool.failed.maybe-done",
      "note/tool.failed.needs-yes",
      "note/tool.failed.already-done",
      "note/tool.failed.not-connected",
      "note/tool.failed.account-limit",
      "note/tool.failed.not-found",
      "note/tool.failed.not-accepted",
    ]) {
      // Every "offer to try" in them is a "do not".
      const offers = noteOf(id).match(/.{0,12}offer to try/gu) ?? [];
      expect({
        id,
        offered: offers.filter((said) => !/not offer to try/u.test(said)),
      }).toEqual({ id, offered: [] });
    }
    expect(noteOf("note/tool.failed.lasting")).toMatch(
      /cannot be done for them here, and trying again will not change that/u
    );
  });

  it("decides by type and `retryable`, never by the words: the same words read two ways (2)", async () => {
    const words = "vendor-x did not answer.";
    expect(
      await readsBothWays(
        () => new PortError("x.y", words, { retryable: true })
      )
    ).toBe(noteOf("note/tool.failed"));
    expect(await readsBothWays(() => new PortError("x.y", words))).toBe(
      noteOf("note/tool.failed.stopped")
    );
    // An adapter not built is `retryable` for the chain's next adapter, and lasting once it escapes.
    expect(await readsBothWays(() => new AdapterNotBuiltError("x"))).toBe(
      noteOf("note/tool.failed.lasting")
    );
  });

  it("leaves an error a tool wrote for the model in its own words", async () => {
    const own = new Error(
      "This Teams connection is not available where this person is right now."
    );
    expect(await modelReads(own, true)).toBe(`Error: ${own.message}`);
  });

  it("leaves a browser step's failure, written for the worker that reads it, in its own words", async () => {
    const refused = new BrowserSiteRefusedError("shop.example");
    expect(await modelReads(refused, true)).toBe(
      `BrowserSiteRefusedError: ${refused.message}`
    );
  });
});
