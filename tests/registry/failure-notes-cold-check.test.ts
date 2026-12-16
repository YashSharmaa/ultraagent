/**
 * The cold check of ONP7 (7 December): the real Teams adapter's lost post, end to end through a
 * registered tool to what eve hands the model, and six failures of the checker's own through the
 * same wrapping. Made-up ids; no network.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { microsoftTeamsDefinition } from "@adapters/team-chat/microsoft-teams/definition";
import {
  EmptyChainError,
  PortDeniedError,
  PortError,
  VendorStatusError,
} from "@core/ports/common";
import { promptSeeds } from "@config/prompts/seeds";
import { toolContextFor } from "@tests/helpers/tool-context";
import { registeredTool } from "@agent/lib/registry/define";

function noteOf(id: string) {
  const body = promptSeeds.find((seed) => seed.id === id)?.body;
  if (body === undefined) throw new Error(`No seed ${id}`);
  return body;
}

/** What eve's call executor hands the model of a call that threw: `modelFacingError`. */
async function modelReads(run: () => Promise<object>): Promise<string> {
  const tool = registeredTool("tool/teams-post", {
    inputSchema: z.object({}),
    execute: run,
  });
  const caught = await Promise.resolve()
    .then(() => tool.execute({}, toolContextFor()))
    .then(
      () => undefined,
      (cause: unknown) => cause
    );
  if (!(caught instanceof Error)) throw new Error("The call did not fail.");
  return caught.toString();
}

const plumbing =
  /adapter|port\b|Denied|Graph|Microsoft|toggle|429|Error:|chain|market "|param|declared|_KEY|vendor-x/u;

describe("the cold check's own failures (ONP7)", () => {
  it("a Teams post whose answer was lost reads, end to end, as may-have-gone", async () => {
    let sent = 0;
    const port = microsoftTeamsDefinition.create({
      env: {},
      now: () => 0,
      routeFor: () => ({ model: "none" }),
      fetch: () => {
        sent += 1;
        return Promise.reject(new Error("socket hang up"));
      },
    });
    const read = await modelReads(() =>
      port.postMessage(
        {
          access: { accessToken: "t", provider: "microsoft" },
          conversationId: "chat:19:aaa_bbb@unq.gbl.spaces",
          text: "hello",
        },
        { market: "us", signal: new AbortController().signal }
      )
    );
    expect(sent).toBe(1);
    expect(read).toBe(noteOf("note/tool.failed.maybe-done"));
    expect(read).toMatch(/may already have gone through/u);
    expect(read).toMatch(/Never send or do it again unless they ask/u);
    expect(read).not.toMatch(/did not work|offer to try again/u);
    expect(read).not.toMatch(plumbing);
  });

  it.each([
    [
      "a 503 on a read",
      () =>
        new VendorStatusError("connector.status", "vendor-x said 503.", {
          status: 503,
          reason: "backend",
          retryable: true,
        }),
      "note/tool.failed",
    ],
    [
      "an empty chain in a market",
      () => new EmptyChainError("au", "crm", []),
      "note/tool.failed.lasting",
    ],
    [
      "a policy denial",
      () =>
        new PortDeniedError([
          { step: "toggle", code: "toggle.port_unlisted", detail: "x" },
        ]),
      "note/tool.failed.lasting",
    ],
    [
      "a revoked grant",
      () => new PortError("connector.revoked", "vendor-x revoked the grant."),
      "note/tool.failed.not-connected",
    ],
    [
      "a read cut on the wire",
      () =>
        new PortError("connector.unreachable", "vendor-x did not answer.", {
          retryable: true,
        }),
      "note/tool.failed",
    ],
    [
      "a key we never set, thrown retryable for the chain's next adapter",
      () =>
        new PortError(
          "places.missing_key",
          "GOOGLE_PLACES_API_KEY is not set.",
          {
            retryable: true,
          }
        ),
      // Lasting by its typed code: no retry is offered that cannot work (fails before the fix).
      "note/tool.failed.lasting",
    ],
  ])("%s reads as its note, with no plumbing", async (_, make, id) => {
    const read = await modelReads(async () => {
      throw make();
    });
    expect(read).toBe(noteOf(id));
    expect(read).not.toMatch(plumbing);
  });
});
