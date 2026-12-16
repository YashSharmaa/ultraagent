/**
 * The market's crisis line as the session's own instruction (context/R6a, decision CR19): what it
 * says, to whom, and that the installed eve says it once and again after a compaction has taken it
 * from the history. As a turn's note, said once a session, it lived through a compaction only if
 * the summary kept it. The history steps are eve's own, loaded from its files, so an upgrade that
 * changes them fails here. Made-up words.
 */
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import type * as EveInstructions from "eve/instructions";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { crisisLineFor } from "@core/turn/context";
import {
  dynamicContextFor,
  evaluateDynamic,
  withEvaluableDynamic,
} from "@tests/helpers/dynamic";

vi.mock("eve/instructions", async (importOriginal) =>
  withEvaluableDynamic(await importOriginal<typeof EveInstructions>())
);
vi.mock("@compose/production", () => ({
  productionComposition: {
    source: { effective: () => Promise.resolve({ plane: controlPlane }) },
  },
}));

const { default: crisisLine } =
  await import("@agent/instructions/48-crisis-line");

function caller(authenticator: string, market = "us") {
  return {
    attributes: {
      conversationChannel: "telegram",
      conversationKey: "00000000-0000-4000-8000-00000000000a",
      providerConversationId: "thread",
      market,
      route: "chat",
      turnKey: "turn-1",
      inboundId: "7",
      subjectHash: "aaaaaaaaaaaaaaaa",
      workspaceId: "personal:x",
    },
    authenticator,
    principalId: "better-auth:user",
    principalType: "user" as const,
  };
}

function turnOf(market = "us") {
  return dynamicContextFor({
    auth: { current: caller("messaging", market), initiator: null },
    channel: { kind: "channel:simulator", metadata: {} },
  });
}

describe("the crisis line", () => {
  it("says the market's line in the words it has always had, as a note from the conversation", async () => {
    const said = await evaluateDynamic(crisisLine, turnOf("us"));
    expect(said).toMatchObject({
      role: "user",
      content:
        "If someone here seems to be in danger, their crisis line is 988.",
    });
    expect(said?.content).toBe(crisisLineFor("988"));
    expect(
      (await evaluateDynamic(crisisLine, turnOf("au")))?.content
    ).toContain("Lifeline, 13 11 14");
  });

  it("says nothing where nobody has confirmed a line", async () => {
    expect(await evaluateDynamic(crisisLine, turnOf("jp"))).toBeNull();
  });

  it.each(["scheduled-worker", "task-worker"])(
    "stays out of a %s session, which nobody is talking in, even when a person answers it",
    async (authenticator) => {
      const answered = dynamicContextFor({
        auth: {
          current: caller("messaging"),
          initiator: caller(authenticator),
        },
      });
      const alone = dynamicContextFor({
        auth: { current: caller(authenticator), initiator: null },
      });
      expect(await evaluateDynamic(crisisLine, answered)).toBeNull();
      expect(await evaluateDynamic(crisisLine, alone)).toBeNull();
    }
  );

  it("stays out of a routine's report, which goes to them as a message of its own", async () => {
    const report = dynamicContextFor({
      auth: { current: caller("scheduled-result"), initiator: null },
    });
    expect(await evaluateDynamic(crisisLine, report)).toBeNull();
  });

  it("stays out of a session with no person's turn in it", async () => {
    expect(await evaluateDynamic(crisisLine, dynamicContextFor())).toBeNull();
  });
});

// The installed eve's history steps ---------------------------------------------------------

type DynamicContext = ReturnType<typeof dynamicContextFor>;

/** The crisis line's own resolver, as eve calls an authored dynamic. */
const evaluateLine = (context: DynamicContext) =>
  evaluateDynamic(crisisLine, context);

interface EveMessage {
  readonly role: string;
  readonly kind?: string;
  readonly content: string;
}

/** What eve keeps of the user-role notes it has said, and of the message each one was. */
interface HistoryState {
  readonly announcements?: Readonly<Record<string, string>>;
  readonly messages?: Readonly<Record<string, string>>;
}

interface Recorded {
  readonly historyState: HistoryState;
  readonly record: readonly EveMessage[];
}

/** A user-role instruction, as eve tracks whether it has said it (`userInstruction`). */
interface Announcement {
  readonly initial: string;
  readonly kind: string;
  readonly value: string;
  readonly render: () => string | undefined;
}

type Announcements = Readonly<Record<string, Announcement>>;

interface Kept {
  readonly value?: { readonly content: string; readonly role: string } | null;
}

type Announce = (
  state: Recorded,
  current: ReadonlySet<EveMessage>,
  announcements: Announcements
) => Recorded;
type KeptAnnouncements = (
  state: HistoryState,
  history: readonly EveMessage[]
) => HistoryState;
type InstructionsDefinition = (definition: {
  readonly slug: string;
  readonly logicalPath: string;
  readonly evaluate: typeof evaluateLine;
}) => {
  readonly contribute: (input: {
    readonly keep: (
      run: (context: DynamicContext) => Promise<Kept>
    ) => Promise<Kept>;
  }) => { readonly announcements: () => Promise<Announcements> };
};
type CreateUserMessage = (kind: string, content: string) => EveMessage;

/** A function eve exports from one of its own modules, by the shape its `.d.ts` beside it gives. */
const exported = <F>() => z.custom<F>((value) => value instanceof Function);

async function eveHistory() {
  const root = dirname(
    createRequire(import.meta.url).resolve("eve/package.json")
  );
  const load = async <S extends z.ZodType>(
    path: string,
    schema: S
  ): Promise<z.infer<S>> =>
    schema.parse(
      await import(pathToFileURL(join(root, "dist/src", path)).href)
    );
  // eve 1.0.0-rc.8's own history steps: a version that renames or reshapes one fails here.
  const [messages, announcements, instructions, harness] = await Promise.all([
    load(
      "definitions/messages.js",
      z.looseObject({ announce: exported<Announce>() })
    ),
    load(
      "harness/announcements.js",
      z.looseObject({ keptAnnouncements: exported<KeptAnnouncements>() })
    ),
    load(
      "definitions/instructions.js",
      z.looseObject({
        instructionsDefinition: exported<InstructionsDefinition>(),
      })
    ),
    load(
      "harness/messages.js",
      z.looseObject({ createUserMessage: exported<CreateUserMessage>() })
    ),
  ]);
  return {
    announce: messages.announce,
    keptAnnouncements: announcements.keptAnnouncements,
    instructionsDefinition: instructions.instructionsDefinition,
    createUserMessage: harness.createUserMessage,
  };
}

/** How many messages in what the model is sent carry the line. */
function linesIn(record: readonly EveMessage[], line: string) {
  return record.filter(
    (message) => message.role === "user" && message.content === line
  ).length;
}

function reply(text: string): EveMessage {
  return { role: "assistant", content: text };
}

describe("the crisis line through the installed eve's history", () => {
  it("goes once a session, and comes back after a compaction drops it, where a turn's note did not", async () => {
    const eve = await eveHistory();
    const line = crisisLineFor("988");
    const said = await eve
      .instructionsDefinition({
        slug: "48-crisis-line",
        logicalPath: "agent/instructions/48-crisis-line.ts",
        evaluate: evaluateLine,
      })
      .contribute({ keep: (run) => run(turnOf("us")) })
      .announcements();
    const person = (text: string) => eve.createUserMessage("user", text);
    // Before a turn's first model call, as eve does: what is due joins ahead of what they said.
    const step = (state: Recorded, message: EveMessage) =>
      eve.announce(
        { ...state, record: [...state.record, message] },
        new Set([message]),
        said
      );

    // The first turn hears it, ahead of what they said.
    const first = step({ historyState: {}, record: [] }, person("hi"));
    expect(linesIn(first.record, line)).toBe(1);
    expect(first.record.at(-1)?.content).toBe("hi");
    // A later turn does not hear it again.
    const second = step(
      { ...first, record: [...first.record, reply("hello")] },
      person("how are you")
    );
    expect(linesIn(second.record, line)).toBe(1);

    // A compaction between turns keeps a summary and the last message, as eve rc.8 does.
    const compacted = [
      eve.createUserMessage("context.compaction", "They said hello."),
      reply("Understood."),
      reply("I'm well."),
    ];
    const after = {
      historyState: eve.keptAnnouncements(second.historyState, compacted),
      record: compacted,
    };
    expect(linesIn(after.record, line)).toBe(0);
    // A danger cue no reading caught: the next call has the line again, once.
    const cue = step(after, person("i looked up how long it takes to drown"));
    expect(linesIn(cue.record, line)).toBe(1);
    expect(cue.record.at(-1)?.content).toBe(
      "i looked up how long it takes to drown"
    );
    // And the call after that does not hear it twice.
    const next = step(
      { ...cue, record: [...cue.record, reply("Are you safe right now?")] },
      person("yeah")
    );
    expect(linesIn(next.record, line)).toBe(1);

    // As a turn's note, the way it went before, nothing says it again once a summary drops it.
    const asNote = [
      eve.createUserMessage("context.instruction", line),
      person("hi"),
    ];
    const noteCue = eve.announce(
      {
        historyState: eve.keptAnnouncements({}, compacted),
        record: [
          ...compacted,
          person("i looked up how long it takes to drown"),
        ],
      },
      new Set(),
      {}
    );
    expect(linesIn(asNote, line)).toBe(1);
    expect(linesIn(noteCue.record, line)).toBe(0);
  });
});
