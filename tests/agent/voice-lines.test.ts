/**
 * The reply's voice where code cannot decide (OS-4, ruling E11): two lines, a refusal that writes
 * the honest version they can use and a second look when told "that's wrong", behind a switch that
 * is off until the reply route's measurement (K1) shows they help. Their words were taken out of the
 * root prompt first, so on or off the turn room does not grow (K10, O3).
 */
import type * as Eve from "eve";
import type * as EveInstructions from "eve/instructions";
import type * as Settings from "@config/settings";
import { describe, expect, it, vi } from "vitest";
import {
  dynamicContextFor,
  evaluateDynamic,
  withEvaluableDynamic,
} from "@tests/helpers/dynamic";
import { deployedBody } from "@config/prompts/seeds";

const switches = vi.hoisted(() => ({ on: false }));

vi.mock("eve", async (importOriginal) =>
  withEvaluableDynamic(await importOriginal<typeof Eve>())
);
vi.mock("eve/instructions", async (importOriginal) =>
  withEvaluableDynamic(await importOriginal<typeof EveInstructions>())
);
vi.mock("@config/settings", async (importOriginal) => ({
  ...(await importOriginal<typeof Settings>()),
  replyVoiceLines: switches,
}));

const { default: roleInstructions } =
  await import("@agent/instructions/20-role");
const { replyVoiceLines } =
  await vi.importActual<typeof Settings>("@config/settings");

const words = (text: string) => text.match(/\S+/gu)?.length ?? 0;
const root = deployedBody("instruction/role.root");
const lines = deployedBody("instruction/role.voice-lines");

/** The root prompt's words before this round (v0.27.1 with phase B), which the lines paid into. */
const rootWordsBefore = 663;

function aPersonsTurn() {
  return dynamicContextFor({
    auth: {
      current: {
        attributes: { workspaceId: "personal:workspace", personalMemory: "on" },
        authenticator: "messaging",
        principalId: "user-1",
        principalType: "user",
      },
      initiator: null,
    },
    channel: { kind: "channel:simulator", metadata: {} },
  });
}

describe("the voice lines (OS-4, E11)", () => {
  it("are off as shipped: the measurement decides, not this round", () => {
    expect(replyVoiceLines.on).toBe(false);
  });

  it("are two sentences, paid for word for word in the root prompt", () => {
    expect(lines.trim().split(/(?<=\.)\s+/u)).toHaveLength(2);
    expect(lines).toContain(
      "write the honest version they can use, in their name"
    );
    expect(lines).toContain("check again and name the other reading");
    expect(words(root) + words(lines)).toBeLessThanOrEqual(rootWordsBefore);
  });

  it("reach a person's turn only with the switch on", async () => {
    switches.on = false;
    const off = await evaluateDynamic(roleInstructions, aPersonsTurn());
    expect(off?.content).not.toContain(
      "check again and name the other reading"
    );
    switches.on = true;
    const on = await evaluateDynamic(roleInstructions, aPersonsTurn());
    expect(on?.content).toContain("check again and name the other reading");
    expect(on?.content).toContain("Declining, write the honest version");
    switches.on = false;
  });
});
