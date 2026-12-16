/**
 * Registry batch 3 (design section 8; decisions PRG110 to PRG114): the agents' instructions, the
 * subagents' instructions and descriptions, the root's design skills and the memory descriptions
 * take their words from seeds in `config/prompts/`, read through `agent/lib/registry/definitions.ts`.
 * The golden test: what eve is handed for each, by each module as eve loads it, is byte for byte
 * what the code handed it before the move (`golden/batch-3.json`, captured from that code, with
 * eve's own markdown lowering for each flat skill, before the swap). The browser agent's
 * instructions and the root role, alone and joined with its voice lines and its character, hold
 * v0.33.20's words, merged in (PRG297, PRG309), byte for byte as its `instructions.md` and
 * `role/root.md` shipped them; and the task worker's role holds the fundamental-limits round's
 * words, merged in with v0.33.21 (OWN31): its records paragraph, its depth and its ranking; and
 * the code agent's reply names its `ranking`, the held-out fixes' one line (OWN63); and the task
 * worker's dated stays and the browser's named hotel, the card round's (PCM6); and the browser's
 * pictures, which go while it works only in a booking flow (PCM18); and the task worker's count of
 * what already happened, with the calendar listed for what is still to come (RLY50); and the
 * browser's fields, dates, suggestions and next site, `agent/browser.instructions` v5 (BW28 to BW30).
 */
import { readFileSync } from "node:fs";
import type * as Eve from "eve";
import type { SessionContext } from "eve/context";
import type * as EveInstructions from "eve/instructions";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { joinRegistered } from "@core/control-plane/registry/join";
import { productNamed } from "@agent/lib/registry/definitions";
import { messagingAuth } from "@agent/lib/messaging/attributes";
import { dynamicContextFor, evaluateDynamic } from "@tests/helpers/dynamic";
import { seedPrompts } from "@tests/helpers/prompts";

// No database: a read that cannot connect fails at once, and each module falls back as it does.
vi.hoisted(() => {
  vi.stubEnv("DATABASE_URL", "postgresql://user:password@127.0.0.1:9/database");
});

vi.mock("eve", async (importOriginal) => ({
  ...(await importOriginal<typeof Eve>()),
  defineDynamic: <T>(definition: T) => definition,
}));
vi.mock("eve/instructions", async (importOriginal) => ({
  ...(await importOriginal<typeof EveInstructions>()),
  defineDynamic: <T>(definition: T) => definition,
}));

const golden = z
  .object({
    product: z.string(),
    instructions: z.record(z.string(), z.string()),
    simpleMode: z.record(z.string(), z.string()),
    skills: z.record(
      z.string(),
      z.object({
        description: z.string(),
        content: z.string(),
        deferred: z.boolean(),
      })
    ),
    agents: z.record(z.string(), z.string()),
    memory: z.record(z.string(), z.string()),
  })
  .parse(
    JSON.parse(readFileSync("tests/registry/golden/batch-3.json", "utf8"))
  );

const before = (record: Readonly<Record<string, string>>, key: string) => {
  const text = record[key];
  if (text === undefined) throw new Error(`The golden record has no ${key}.`);
  return text;
};

const loaded = z.looseObject({ default: z.unknown() });
const instructions = z.looseObject({
  content: z.string(),
  role: z.enum(["system", "user"]).optional(),
});
const described = z.looseObject({ description: z.string() });
const skill = z.looseObject({
  description: z.string(),
  content: z.string(),
  deferred: z.boolean().optional(),
});

async function exported(file: string) {
  return loaded.parse(
    await import(/* @vite-ignore */ `${process.cwd()}/${file}`)
  ).default;
}

type SessionAuth = SessionContext["session"]["auth"];

/** Who the session is for, as each mode's authenticator hands it to the framework. */
function authAs(
  authenticator: "task-worker" | "scheduled-worker" | "scheduled-result"
): SessionAuth {
  return {
    current: {
      authenticator,
      attributes: {},
      principalId: "worker-1",
      principalType: "service",
    },
    initiator: null,
  };
}

const personTurn: SessionAuth = {
  current: messagingAuth({
    userId: "user-1",
    channel: "telegram",
    conversationId: "conversation-1",
    conversation: { channel: "telegram", conversationId: "chat-1" },
    market: "us",
    route: "chat",
    turnKey: "turn-1",
    inboundId: 1n,
    subjectHash: "a".repeat(32),
    traceId: "b".repeat(32),
  }),
  initiator: null,
};

async function resolved(file: string, auth: SessionAuth) {
  const definition = await exported(file);
  return instructions.nullable().parse(
    await evaluateDynamic(
      // SAFETY: the mocks above make a dynamic definition its own resolver, which this calls.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- eve keeps the sentinel opaque.
      definition as never,
      dynamicContextFor({ auth })
    )
  );
}

/* oxlint-disable eslint/no-await-in-loop -- One module at a time: importing them side by side raced
   the framework's mocks, as the walk found (reg-gate4). */
describe("registry batch 3: what eve is handed, byte for byte as before the move (the golden test)", () => {
  it("hands the root's safety rules and each subagent's instructions as their files did", async () => {
    for (const [file, key] of [
      ["agent/instructions.ts", "agent/instructions.md"],
      ["agent/subagents/browser-agent/instructions.ts", "browser-agent"],
      ["agent/subagents/code-agent/instructions.ts", "code-agent"],
      [
        "agent/subagents/code-agent/subagents/item-agent/instructions.ts",
        "item-agent",
      ],
    ] as const) {
      const definition = instructions.parse(await exported(file));
      expect({
        file,
        content: definition.content,
        role: definition.role,
      }).toEqual({
        file,
        content: before(golden.instructions, key),
        role: "system",
      });
    }
  });

  it("hands each design skill the description, content and deferral eve read from its flat file", async () => {
    for (const [name, was] of Object.entries(golden.skills)) {
      const definition = skill.parse(await exported(`agent/skills/${name}.ts`));
      expect({
        name,
        description: definition.description,
        content: definition.content,
        deferred: definition.deferred ?? false,
      }).toEqual({ name, ...was });
    }
  });

  it("hands each memory and each static subagent its description as the code wrote it", async () => {
    for (const [file, key] of [
      ["agent/memory/profile.ts", "profile"],
      ["agent/memory/personal_info.ts", "personal-info"],
      ["agent/memory/workstreams.ts", "workstreams"],
    ] as const) {
      expect(described.parse(await exported(file)).description).toBe(
        before(golden.memory, key)
      );
    }
    for (const [file, key] of [
      ["agent/subagents/code-agent/agent.ts", "code-agent"],
      [
        "agent/subagents/code-agent/subagents/item-agent/agent.ts",
        "item-agent",
      ],
    ] as const) {
      expect(described.parse(await exported(file)).description).toBe(
        before(golden.agents, key)
      );
    }
    const browser = await evaluateDynamic(
      // SAFETY: the mocks above make a dynamic definition its own resolver, which this calls.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- eve keeps the sentinel opaque.
      (await exported("agent/subagents/browser-agent/agent.ts")) as never,
      dynamicContextFor({ auth: personTurn })
    );
    expect(described.parse(browser).description).toBe(
      before(golden.agents, "browser-agent")
    );
  });

  it("gives each worker and report mode its role, coordination, style and safety as before", async () => {
    const expected = {
      "task-worker": {
        "10-execution-safety": "execution-safety",
        "20-role": "task-worker",
        "25-worker-coordination": "worker-coordination",
        "30-message-style": undefined,
      },
      "scheduled-worker": {
        "10-execution-safety": "execution-safety",
        "20-role": "scheduled-worker",
        "25-worker-coordination": "worker-coordination",
        "30-message-style": undefined,
      },
      "scheduled-result": {
        "10-execution-safety": undefined,
        "20-role": "scheduled-report",
        "25-worker-coordination": undefined,
        "30-message-style": "message-style",
      },
    } as const;
    for (const [authenticator, modules] of Object.entries(expected)) {
      for (const [module, key] of Object.entries(modules)) {
        const got = await resolved(
          `agent/instructions/${module}.ts`,
          authAs(
            z
              .enum(["task-worker", "scheduled-worker", "scheduled-result"])
              .parse(authenticator)
          )
        );
        expect({ authenticator, module, content: got?.content }).toEqual({
          authenticator,
          module,
          content:
            key === undefined ? undefined : before(golden.instructions, key),
        });
      }
    }
  });

  it("gives a person's own turn its root role, and a group its rules, as before", async () => {
    const role = await resolved("agent/instructions/20-role.ts", personTurn);
    expect(role?.content).toBe(before(golden.instructions, "interactive.root"));
    const group = await resolved("agent/instructions/40-group.ts", {
      ...personTurn,
      current: messagingAuth({
        userId: "user-1",
        channel: "telegram",
        conversationId: "conversation-1",
        conversation: { channel: "telegram", conversationId: "chat-1" },
        market: "us",
        route: "chat",
        turnKey: "turn-1",
        inboundId: 1n,
        subjectHash: "a".repeat(32),
        traceId: "b".repeat(32),
        inGroup: true,
      }),
    });
    expect(group?.content).toBe(before(golden.instructions, "group"));
  });

  it("joins the root with its voice lines and its character exactly as the files were joined", () => {
    const root = seedPrompts.text("instruction/role.root", productNamed());
    const voice = seedPrompts.text("instruction/role.voice-lines");
    const character = seedPrompts.text("instruction/role.character");
    const withVoice = joinRegistered([root, voice], "\n");
    expect(withVoice.text).toBe(
      before(golden.instructions, "interactive.root+voice")
    );
    expect(joinRegistered([root, character], "\n").text).toBe(
      before(golden.instructions, "interactive.root+character")
    );
    expect(joinRegistered([withVoice, character], "\n").text).toBe(
      before(golden.instructions, "interactive.root+voice+character")
    );
    expect(
      seedPrompts.text("instruction/role.root-plain", productNamed()).text
    ).toBe(before(golden.instructions, "interactive.plain"));
  });

  it("fills simple mode's sentence with each of its three languages as the template did", () => {
    const languages = {
      hi: "Hindi, in Devanagari script",
      hinglish: "Hinglish: Hindi in Latin letters",
      en: "simple English",
    } as const;
    for (const [key, language] of Object.entries(languages)) {
      expect(
        seedPrompts.text("instruction/simple-mode", { language }).text
      ).toBe(before(golden.simpleMode, key));
    }
  });

  it("fills the product's name from the control plane, as the files' token was filled", () => {
    expect(String(productNamed()["product.name"])).toBe(golden.product);
  });
});
/* oxlint-enable eslint/no-await-in-loop */
