/**
 * A tool that spoke is a turn that answered (PX15, the founder's 4 December 2026 screenshots). A
 * people tool said its fixed words itself ("I've asked dhruv.", "Sent to dhruv.") under a key of its
 * call alone, `people:<call>`, while the model added nothing, as told; the turn's settlement reads a
 * line as the turn's answer only by a key that names the turn (`turnDeliveryState`, XJ8), so it read
 * the turn as unanswered and said "I looked into it but came back with nothing useful" after it.
 *
 * The census walks every model-facing tool's code with the TypeScript parser: each line a tool sends
 * itself on a turn (`sendOwed` or `sayIn` with a `turnKey`) leaves what the settlement reads, a key
 * that names the turn. `sayIn` names it for every caller (`turnAnswerKey`), so a `sayIn` with a turn
 * passes, and a `sendOwed` whose key is not built from the turn's key fails, unless it is listed
 * below with where its key names the turn. The reverse holds too: a turn whose tools ran and from
 * which truly nothing reached the person still gets the honest line.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { decideTurnSettlement } from "@core/turn/delivery";
import { turnAnswerKey } from "@db/services/messaging";

interface Seen {
  readonly sent: { readonly key: string; readonly turnKey?: string }[];
  readonly noted: { readonly turnKey: string; readonly text: string }[];
}
const seen = vi.hoisted((): Seen => ({ sent: [], noted: [] }));

vi.mock("@db", () => ({ db: {} }));
vi.mock("@agent/lib/messaging/delivery", () => ({
  sendOwed: async (input: { key: string; turnKey?: string }) => {
    seen.sent.push(input);
    return "landed";
  },
}));
vi.mock("@agent/lib/messaging/one-reply", async (original) => ({
  ...(await original<object>()),
  noteOwnWords: async (turnKey: string, _tool: string, text: string) => {
    seen.noted.push({ turnKey, text });
  },
}));

const { sayIn } = await import("@agent/lib/circles/reach");

/** Every file under a folder, its own path from the repository's root. */
function filesUnder(folder: string): readonly string[] {
  return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) return [];
    const path = join(folder, entry.name);
    return entry.isDirectory() ? filesUnder(path) : [path];
  });
}

/** The model-facing tools' own code: the coordinator's and every subagent's. */
const toolCode = filesUnder("agent")
  .filter((file) => /(?:^|\/)tools\/[^/]+\.ts$/u.test(file))
  .filter((file) => !file.endsWith(".test.ts"));

/**
 * A `sendOwed` on a turn whose key is a name, not built in the call: where that name is made from
 * the turn's key. A new entry names the line that builds it.
 */
const namedWhereMade = new Set([
  // `toldKey(turn.turnKey, how, job.id)`, a line above the call (S13, JM3).
  "agent/tools/schedules.ts key",
]);

interface TurnSend {
  readonly file: string;
  readonly line: number;
  readonly via: "sendOwed" | "sayIn";
  /** The key as written, or undefined for `sayIn`, which names the turn itself. */
  readonly key: string | undefined;
}

function propertyNamed(node: ts.ObjectLiteralExpression, name: string) {
  return node.properties.find(
    (property) =>
      (ts.isPropertyAssignment(property) ||
        ts.isShorthandPropertyAssignment(property)) &&
      ts.isIdentifier(property.name) &&
      property.name.text === name
  );
}

/** Every send of a tool's own line on a turn, by the parser. */
function turnSendsIn(file: string): readonly TurnSend[] {
  const text = readFileSync(file, "utf8");
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  const found: TurnSend[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      (node.expression.text === "sendOwed" || node.expression.text === "sayIn")
    ) {
      const via = node.expression.text;
      const options =
        via === "sendOwed" ? node.arguments[0] : node.arguments.at(-1);
      if (options && ts.isObjectLiteralExpression(options)) {
        const turn = propertyNamed(options, "turnKey");
        if (turn !== undefined) {
          const key =
            via === "sendOwed" ? propertyNamed(options, "key") : undefined;
          found.push({
            file,
            line:
              source.getLineAndCharacterOfPosition(node.getStart()).line + 1,
            via,
            key:
              key === undefined
                ? via === "sayIn"
                  ? undefined
                  : "<none>"
                : ts.isPropertyAssignment(key)
                  ? key.initializer.getText(source)
                  : key.getText(source),
          });
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

const sends = toolCode.flatMap(turnSendsIn);

describe("a tool that spoke is a turn that answered (PX15)", () => {
  it("finds the tools that say their own words on a turn, the people tools among them", () => {
    const files = new Set(sends.map((send) => send.file));
    expect(files).toContain("agent/tools/people-links.ts");
    expect(files).toContain("agent/tools/people-send.ts");
    expect(sends.filter((send) => send.via === "sayIn").length).toBeGreaterThan(
      1
    );
  });

  it("leaves, for every such line, a key that names the turn", () => {
    const unnamed = sends.filter((send) => {
      if (send.via === "sayIn") return false;
      const key = send.key ?? "";
      if (/turnKey/u.test(key)) return false;
      return !namedWhereMade.has(`${send.file} ${key}`);
    });
    expect(
      unnamed.map(
        (send) => `${send.file}:${String(send.line)} ${send.key ?? ""}`
      )
    ).toEqual([]);
  });

  it("has sayIn, the means every such tool shares, key its line by the turn and note it as the turn's own message", async () => {
    const chat = {
      conversationId: "c-made-up",
      conversation: { channel: "telegram", conversationId: "1" },
      market: "dev",
      subjectHash: "s-made-up",
    } as const;
    await sayIn(chat, "people:call-1", "I've asked dhruv.", {
      turnKey: "turn-1",
    });
    await sayIn(chat, "people-reply:event-1", "Sent to ira.");
    expect(seen.sent.map((each) => each.key)).toEqual([
      "turn-1:people:call-1",
      "people-reply:event-1",
    ]);
    expect(seen.noted).toEqual([
      { turnKey: "turn-1", text: "I've asked dhruv." },
    ]);
  });

  it("names the turn for a sayIn line as the settlement reads it, and leaves a key that names it already alone", () => {
    expect(turnAnswerKey("turn-1", "people:call-1")).toBe(
      "turn-1:people:call-1"
    );
    expect(turnAnswerKey("turn-1", "scam:turn-1")).toBe("scam:turn-1");
  });

  it("still tells them honestly when tools ran and nothing reached them", () => {
    expect(
      decideTurnSettlement({
        outcome: "completed",
        delivered: false,
        droppedAsStale: false,
        workRan: true,
      })
    ).toEqual({ action: "apologize", kind: "empty_after_work" });
    expect(
      decideTurnSettlement({
        outcome: "completed",
        delivered: true,
        droppedAsStale: false,
        workRan: true,
      })
    ).toEqual({ action: "none" });
  });
});
