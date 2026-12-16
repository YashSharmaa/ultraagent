/**
 * The character (persona plan R3, decisions PSA1 and PSA2): `character.md` follows `root.md` on a
 * person's own turn only where the persona and `characterVoice` are on, never with the persona off,
 * in a group, in simple mode, on a read that failed, or in a child regime's market above
 * `internal`. Through the real role instructions and the real control plane.
 */
import type * as EveInstructions from "eve/instructions";
import { beforeEach, describe, expect, it, vi } from "vitest";
import controlPlane from "@config/control-plane";
import { validateControlPlane } from "@core/control-plane/define";
import { controlPlaneTree, setAtPath } from "@core/control-plane/overrides";
import type { ControlPlane, JsonValue } from "@core/control-plane/types";
import { learnedPreferences } from "@core/memory/learned";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import {
  dynamicContextFor,
  evaluateDynamic,
  withEvaluableDynamic,
} from "@tests/helpers/dynamic";
import { deployedBody } from "@config/prompts/seeds";

const character = deployedBody("instruction/role.character");
const plain = deployedBody("instruction/role.root-plain");
const root = deployedBody("instruction/role.root");

interface World {
  plane: ControlPlane | undefined;
  simple: boolean | "fails";
  /** What is remembered about them: the dial's line, or a read that fails (R5, PSB6). */
  memory: readonly string[] | "fails";
}

const world = vi.hoisted((): World => ({
  plane: undefined,
  simple: false,
  memory: [],
}));

vi.mock("eve/instructions", async (importOriginal) =>
  withEvaluableDynamic(await importOriginal<typeof EveInstructions>())
);
vi.mock("@db", () => ({ db: {} }));
vi.mock("@db/services/circles", () => ({
  careSettingsOf: () =>
    world.simple === "fails"
      ? Promise.reject(new Error("down"))
      : Promise.resolve(world.simple ? { simpleMode: true } : undefined),
}));
vi.mock("@db/services/memory-page", () => ({
  memoryDayOf: () => Promise.resolve("2026-11-17"),
  memoryOfPerson: () =>
    world.memory === "fails"
      ? Promise.reject(new Error("down"))
      : Promise.resolve(world.memory.map((text) => ({ text }))),
}));
vi.mock("@compose/production", () => ({
  productionComposition: {
    // The founders this file's turns speak as (subject "a" x 32) are the listed operators, so the
    // persona's founders-only lines reach them (CBT2's isFounder).
    internalSubjects: () => ({
      hashes: new Set<string>(["a".repeat(32)]),
      subjects: [],
      issues: [],
    }),
    source: {
      get latest() {
        return world.plane === undefined ? undefined : { plane: world.plane };
      },
    },
  },
}));

const { default: roleInstructions } =
  await import("@agent/instructions/20-role");

function planeWith(paths: Readonly<Record<string, JsonValue>>) {
  let tree = controlPlaneTree(controlPlane);
  for (const [path, value] of Object.entries(paths))
    tree = setAtPath(tree, `markets.${path}`, value);
  const validated = validateControlPlane(tree);
  if (!validated.ok) throw new Error(validated.issues.join("\n"));
  return validated.plane;
}

/** The founders at `internal` in Australia, with FD1's switch on. */
const founders = {
  "au.status": "internal",
  "au.features.characterVoice": true,
};

type Moment = Pick<
  Parameters<typeof messagingAuth>[0],
  "eqMode" | "warmthHeld" | "crisis" | "health" | "lightRead"
>;

/** A light turn by default: `play`, the read in time (PSV2). */
function turn(
  market: string,
  options: {
    personalMemory?: "on" | "off";
    inGroup?: boolean;
  } & Moment = {}
) {
  return messagingAuth({
    userId: "user-1",
    channel: "telegram",
    conversationId: "conversation-1",
    conversation: { channel: "telegram", conversationId: "4242" },
    market,
    route: "chat",
    turnKey: "turn-1",
    inboundId: 1n,
    subjectHash: "a".repeat(32),
    personalMemory: options.personalMemory,
    inGroup: options.inGroup,
    eqMode: "eqMode" in options ? options.eqMode : "play",
    warmthHeld: options.warmthHeld,
    crisis: options.crisis,
    health: options.health,
    lightRead: options.lightRead,
  });
}

async function roleFor(current: ReturnType<typeof turn>, initiator = null) {
  const resolved = await evaluateDynamic(
    roleInstructions,
    dynamicContextFor({ auth: { current, initiator } })
  );
  return resolved?.content ?? "";
}

const name = controlPlane.product.name;
const filled = (text: string) => text.replaceAll("{{product.name}}", name);

beforeEach(() => {
  world.plane = planeWith(founders);
  world.simple = false;
  world.memory = [];
});

describe("the character in the role text (R3)", () => {
  it("follows root.md for the founders with the persona and the switch on", async () => {
    const content = await roleFor(turn("au"));
    expect(content).toBe(`${filled(root).trimEnd()}\n\n${filled(character)}`);
    expect(content).not.toContain("{{");
  });

  it("is left out where the switch is off: root.md alone, as before", async () => {
    world.plane = planeWith({
      ...founders,
      "au.features.characterVoice": false,
    });
    await expect(roleFor(turn("au"))).resolves.toBe(filled(root));
  });

  it("is never there with the persona off: root-plain.md alone", async () => {
    await expect(roleFor(turn("au", { personalMemory: "off" }))).resolves.toBe(
      filled(plain)
    );
  });

  it("is never there in a group", async () => {
    await expect(roleFor(turn("au", { inGroup: true }))).resolves.toBe(
      filled(root)
    );
  });

  it("is never there in simple mode, or where simple mode could not be read", async () => {
    world.simple = true;
    await expect(roleFor(turn("au"))).resolves.toBe(filled(root));
    world.simple = "fails";
    await expect(roleFor(turn("au"))).resolves.toBe(filled(root));
  });

  it("is never there above internal in a child regime's market, whatever its switch says", async () => {
    world.plane = planeWith({
      "au.status": "beta",
      "au.features.characterVoice": true,
    });
    await expect(roleFor(turn("au"))).resolves.toBe(filled(root));
  });

  it("is there above internal where no child regime applies and the market turned it on", async () => {
    world.plane = planeWith({
      "in.status": "beta",
      "in.features.characterVoice": true,
    });
    await expect(roleFor(turn("in"))).resolves.toContain("# Your character");
  });

  it("is off where a market opens: the file's own switch", async () => {
    world.plane = undefined;
    for (const market of ["au", "in", "us"]) {
      expect(controlPlane.markets[market]?.features.characterVoice).toBe(false);
    }
    await expect(roleFor(turn("au"))).resolves.toBe(filled(root));
  });
});

describe("the character steps aside on a serious moment (plan section 3, PSV2)", () => {
  it("is there on play, celebrate, repair, farewell and a plain turn the read proved light", async () => {
    const light = await Promise.all(
      (["play", "celebrate", "repair", "farewell"] as const).map((eqMode) =>
        roleFor(turn("au", { eqMode }))
      )
    );
    for (const content of light) expect(content).toContain("# Your character");
    await expect(
      roleFor(turn("au", { eqMode: "plain", lightRead: true }))
    ).resolves.toContain("# Your character");
  });

  it("is never there on care, heard, steady or held, nor on a plain turn not proven light", async () => {
    const hard = await Promise.all(
      (["care", "heard", "steady", "held"] as const).map((eqMode) =>
        roleFor(turn("au", { eqMode }))
      )
    );
    for (const content of hard) expect(content).toBe(filled(root));
    await expect(roleFor(turn("au", { eqMode: "plain" }))).resolves.toBe(
      filled(root)
    );
  });

  it("is never there with no read, a warmth hold, a crisis pause or a health yes", async () => {
    await expect(roleFor(turn("au", { eqMode: undefined }))).resolves.toBe(
      filled(root)
    );
    const held = await Promise.all(
      (
        [{ warmthHeld: true }, { crisis: true }, { health: "yes" }] as const
      ).map((moment) => roleFor(turn("au", moment)))
    );
    for (const content of held) expect(content).toBe(filled(root));
  });
});

describe("the tone dial in the role text (R5, PSB6)", () => {
  it("leaves the character out once they asked for plain replies", async () => {
    world.memory = [learnedPreferences.plain.text];
    await expect(roleFor(turn("au"))).resolves.toBe(filled(root));
  });

  it("keeps it where they asked for fun", async () => {
    world.memory = [learnedPreferences.playful.text];
    await expect(roleFor(turn("au"))).resolves.toContain("# Your character");
  });

  it("leaves it out where their memory could not be read", async () => {
    world.memory = "fails";
    await expect(roleFor(turn("au"))).resolves.toBe(filled(root));
  });
});

describe("the character's words (the founder's lines not to cross)", () => {
  it("names no product, film, comic or real character, and stays about 150 tokens", () => {
    expect(character).not.toMatch(/\{\{|Agent\b|UltraAgent/u);
    expect(character).not.toMatch(
      /spider|batman|superman|iron man|marvel|dc comics|jarvis|avengers|hulk|thor\b/iu
    );
    // The framework counts about four characters a token: 225 as written, held under 240.
    expect(character.length / 4).toBeLessThan(240);
  });

  it("drops the act when it turns serious, and never bends a fact", () => {
    expect(character).toContain("Drop the act");
    expect(character).toContain("no joke or emoji");
    expect(character).toContain("Warmth never bends a fact");
    expect(character).toContain("never by claiming to be a friend");
  });
});
