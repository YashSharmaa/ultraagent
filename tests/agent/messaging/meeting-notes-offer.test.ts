/**
 * Meeting notes are offered only where one of their three providers is on (tools-4, decision
 * A2B10): with Granola, Fathom and Fireflies all off for the market, neither a turn nor a routine's
 * worker gets a tool the gated port would refuse on every call. The switches, the routing and the
 * connected accounts are the boundaries faked.
 */
import type * as EveTools from "eve/tools";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  dynamicContextFor,
  evaluateDynamic,
  withEvaluableDynamic,
} from "@tests/helpers/dynamic";

interface Switches {
  readonly on: Set<string>;
  readonly resolved: string[];
  /** Whether this process has read its plane yet. Before it does, every switch is unknown. */
  read: boolean;
}
const switches = vi.hoisted((): Switches => ({
  on: new Set(),
  resolved: [],
  read: true,
}));

vi.mock("eve/tools", async (importOriginal) =>
  withEvaluableDynamic(await importOriginal<typeof EveTools>())
);
vi.mock("@agent/lib/commerce/buyer", () => ({
  // As the real ones read: before the plane is read there is no plane, and a switch is off.
  planeNow: () => (switches.read ? {} : undefined),
  featureOn: (_market: string, feature: string) =>
    switches.read && switches.on.has(feature),
}));
vi.mock("@agent/lib/turn-routing", () => ({
  resolveTurnRouting: async () => ({ market: "us" }),
}));
vi.mock("@agent/lib/tool-scope", () => ({
  resolveConnectedTools: async () => {
    switches.resolved.push("resolved");
    return { "meeting-notes": {} };
  },
}));

const { default: meetingNotes } = await import("@agent/tools/meeting_notes");

function workerContext() {
  return dynamicContextFor({
    auth: {
      current: {
        attributes: { market: "us" },
        authenticator: "scheduled-worker",
        principalId: "user-1",
        principalType: "user",
      },
      initiator: null,
    },
    channel: { kind: "channel:scheduled-run", metadata: {} },
  });
}

beforeEach(() => {
  switches.on.clear();
  switches.resolved.length = 0;
  switches.read = true;
});

describe("meeting notes on the request (tools-4)", () => {
  it("are not offered with all three providers off", async () => {
    const tools = await evaluateDynamic(meetingNotes, workerContext());
    expect(tools).toBeNull();
    expect(switches.resolved).toEqual([]);
  });

  it.each(["granolaConnector", "fathomConnector", "firefliesConnector"])(
    "are offered with %s on",
    async (feature) => {
      switches.on.add(feature);
      const tools = await evaluateDynamic(meetingNotes, workerContext());
      expect(Object.keys(tools ?? {})).toEqual(["meeting-notes"]);
    }
  );

  it("are not offered before this process has read its plane, as every other switch reads unknown as off (control-plane-10)", async () => {
    switches.on.add("granolaConnector");
    switches.read = false;
    const tools = await evaluateDynamic(meetingNotes, workerContext());
    expect(
      tools,
      "meeting notes were offered on switches nobody had read"
    ).toBeNull();
    expect(switches.resolved).toEqual([]);
  });
});
