/**
 * The closed beta's market of places alone, at the gate (decisions CBA3, CBA14): a tester seated
 * there is let in only while their seat names the market their own number places them in, that
 * market is still on the file's list, its places are not stopped, and it stands neither `off` nor
 * `deny`; a hold on it, the file's or a row's, does not reach the seat. The gate asks
 * it on every call, a chat turn's and a tool's alike, so a schedule, a proactive message or an MCP
 * call, which never pass the door, are held to it too. Real config, real composition, made-up people.
 */
import { describe, expect, it } from "vitest";
import { adapterRegistry } from "@compose/registry";
import { createComposition } from "@compose/stack";
import controlPlane from "@config/control-plane";
import type {
  ControlPlane,
  Decision,
  JsonValue,
} from "@core/control-plane/types";
import { subjectHash } from "@shared/identity/subject-hash";
import { readEverySignoff } from "@tests/helpers/compliance";

const now = Date.parse("2026-12-07T12:00:00Z");
const seated = subjectHash("telegram", "5005");
const other = subjectHash("telegram", "5006");
const listedOnly = subjectHash("telegram", "5007");
const home = "closed-beta";

/** The rows `beta accept` and the spend leave, and the host's status for the market of places. */
const seatedRows = {
  [`markets.${home}.status`]: "internal",
  [`markets.${home}.beta.allowlist`]: [seated, other, listedOnly],
  [`markets.${home}.beta.seats`]: { [seated]: "gh", [other]: "et" },
} satisfies Readonly<Record<string, JsonValue>>;

function composed(
  rows: Readonly<Record<string, JsonValue>>,
  file: ControlPlane = controlPlane
) {
  return createComposition({
    file,
    registry: adapterRegistry,
    production: false,
    now: () => now,
    readSignoffs: readEverySignoff,
    readDbOverrides: () =>
      Promise.resolve(
        Object.entries(rows).map(([path, value]) => ({ path, value }))
      ),
    readEnv: () => undefined,
    readSpend: () => Promise.resolve({ knownMicros: 0, unknownCalls: 0 }),
  });
}

/**
 * Where the market step put a call: it is the step that knows who someone is. This test's server
 * holds no vendor key, so a call that passes it is still refused later, for that alone.
 */
function at(decision: Decision) {
  return decision.reasons.some((reason) => reason.code.startsWith("market."))
    ? "turned away"
    : "let in";
}

/** A chat turn's way in at the door, and a tool's call, which a schedule or an MCP call makes. */
async function outcomes(
  composition: ReturnType<typeof composed>,
  subject: string
) {
  const { plane, rejected } = await composition.source.effective();
  expect(rejected).toEqual([]);
  expect(plane.markets[home]?.placesOnly).toBe(true);
  const stack = composition.stackFor(home);
  const ctl = {
    market: home,
    signal: new AbortController().signal,
    correlationHash: subject,
  };
  const door = await stack.authorize(
    { port: "channel", channel: "telegram", adapter: "telegram" },
    ctl
  );
  const tool = await stack.authorize(
    { tool: "workstreams__read", effectClass: "reversible" },
    ctl
  );
  return { door: at(door), tool: at(tool) };
}

describe("a seat in the market of places alone at the gate (CBA3)", () => {
  it("lets a seated tester in, on the door's call and on a tool's", async () => {
    expect(await outcomes(composed(seatedRows), seated)).toEqual({
      door: "let in",
      tool: "let in",
    });
  });

  it("turns away someone on the list with no seat", async () => {
    const seen = await outcomes(composed(seatedRows), listedOnly);
    expect(seen).toEqual({ door: "turned away", tool: "turned away" });
  });

  it("lets them in though their country is held, by a row or by the file: a seat needs nothing of their own market (CBA14)", async () => {
    const composition = composed({
      ...seatedRows,
      "markets.gh.holds": [
        {
          id: "founders-pause",
          ceiling: "waitlist",
          reason: "Held while we look again.",
          source: "https://example.com/pause",
        },
      ],
    });
    expect(await outcomes(composition, seated)).toEqual({
      door: "let in",
      tool: "let in",
    });
    // A seat from a market the file holds as a whole, the EU's, is let in the same way.
    const held = composed({
      ...seatedRows,
      [`markets.${home}.beta.seats`]: { [seated]: "eu", [other]: "kz" },
    });
    expect(await outcomes(held, seated)).toEqual({
      door: "let in",
      tool: "let in",
    });
    expect((await outcomes(held, other)).door).toBe("let in");
  });

  it("turns them away once their country's places are stopped by a row (CBA10)", async () => {
    const composition = composed({
      ...seatedRows,
      "markets.gh.beta.placesStopped": true,
    });
    expect(await outcomes(composition, seated)).toEqual({
      door: "turned away",
      tool: "turned away",
    });
    expect((await outcomes(composition, other)).door).toBe("let in");
  });

  it("never applies a row that rewrites the list a seat is from, either way (CBA10)", async () => {
    const { plane } = await composed(seatedRows).source.effective();
    const list = (plane.markets[home]?.beta.seatsFrom ?? []).filter(
      (id) => id !== "gh"
    );
    const { rejected, plane: after } = await composed({
      ...seatedRows,
      [`markets.${home}.beta.seatsFrom`]: list,
    }).source.effective();
    expect(rejected.flatMap((layer) => layer.paths)).toContain(
      `markets.${home}.beta.seatsFrom`
    );
    expect(after.markets[home]?.beta.seatsFrom).toContain("gh");
  });

  it("turns them away once their country is shut by a row or denied by the file", async () => {
    const off = composed({ ...seatedRows, "markets.gh.status": "off" });
    expect((await outcomes(off, seated)).door).toBe("turned away");
    const gh = controlPlane.markets.gh;
    if (!gh) throw new Error("No gh market in the file.");
    const denied: ControlPlane = {
      ...controlPlane,
      markets: { ...controlPlane.markets, gh: { ...gh, status: "deny" } },
    };
    expect((await outcomes(composed(seatedRows, denied), seated)).door).toBe(
      "turned away"
    );
  });
});
