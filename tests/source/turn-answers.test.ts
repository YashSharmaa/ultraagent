/**
 * A tool that sends the person a message of its own in a turn (a card, a file, a page) says
 * whether that message is the turn's answer (decision MG4): where it is, and one reply holds, the
 * model's closing words after it are not sent unless they ask the person something, so the turn is
 * one message (D1 on the live proof of 2026-11-22: the inbox card, then "Checked your recent inbox;
 * three threads need your attention."). Where the model still has something of its own to say after
 * the file (a statement's answer in another language, a video's missing captions, a step of a longer
 * piece of work), the call leaves `answers` out and the words go as before. Every call to the two
 * senders that take `answers` is decided here, by file, in source order, so a new one decides too.
 */
import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { treeFiles } from "./tree-files";

/** Each call's `answers`, as its source reads it, by file. */
const decided = {
  // A file they asked for, as the whole answer, unless a statement's answer is still to be said
  // after it; a made picture is the whole answer.
  "agent/tools/documents.ts": [
    '!totals || answered || carried !== undefined\n            ? { turnKey: target.turn.turnKey, tool: "make_document" }\n            : undefined',
    // The picture of a chart they asked for rides ahead of its file, which is the answer
    // (SXSY1-7, SXSY1-12).
    "(left out)",
    '{ turnKey: target.turn.turnKey, tool: "image" }',
    // An edited copy: the model still says what was not found.
    "(left out)",
  ],
  "agent/tools/edit_image.ts": [
    '{ turnKey: turn.turnKey, tool: "edit_image" }',
    '{ turnKey: turn.turnKey, tool: "picture" }',
  ],
  "agent/tools/pdf_form.ts": ['{ turnKey: turn.turnKey, tool: "pdf_form" }'],
  // Words of the model's that carry more than the file: what replaced it, a caveat, a next step.
  "agent/tools/restore_version.ts": ["(left out)"],
  "agent/tools/transcribe_audio.ts": ["(left out)"],
  "agent/tools/drive.ts": ["(left out)"],
  "agent/tools/audio_making.ts": ["(left out)"],
  "agent/tools/make_video.ts": ["(left out)"],
  // A reaction GIF goes beside words; a person's thing goes to someone else's phone.
  "agent/tools/send_reaction_gif.ts": ["(left out)"],
  "agent/tools/people-send.ts": ["(left out)"],
  // The work cards a tool shows in its turn: the inbox card and the quiet deals card.
  "agent/lib/work/triage.ts": [
    '{ turnKey: turn.turnKey, tool: "inbox-triage" }',
  ],
  "agent/tools/crm.ts": ['{ turnKey: turn.turnKey, tool: "crm-quiet-deals" }'],
} satisfies Readonly<Record<string, readonly string[]>>;

/** The senders that take `answers`, and where a turn's tools call them. */
const senders = new Set(["sendMadeFile", "showWorkCard"]);

function calls() {
  const files = treeFiles("agent").filter(
    (path) =>
      (path.startsWith("agent/tools/") ||
        path === "agent/lib/work/triage.ts") &&
      path.endsWith(".ts") &&
      !/(?:^|\/)tests?\/|\.test\.ts$/u.test(path)
  );
  const found: Record<string, string[]> = {};
  for (const path of files) {
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    if (![...senders].some((name) => text.includes(`${name}(`))) continue;
    const source = ts.createSourceFile(
      path,
      text,
      ts.ScriptTarget.Latest,
      true
    );
    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        senders.has(node.expression.text)
      ) {
        const options = node.arguments.find((argument) =>
          ts.isObjectLiteralExpression(argument)
        );
        const property =
          options && ts.isObjectLiteralExpression(options)
            ? options.properties.find(
                (each) =>
                  ts.isPropertyAssignment(each) &&
                  each.name.getText(source) === "answers"
              )
            : undefined;
        (found[path] ??= []).push(
          property && ts.isPropertyAssignment(property)
            ? property.initializer.getText(source)
            : "(left out)"
        );
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
  }
  return found;
}

describe("a tool's own message in a turn says whether it is the turn's answer (MG4)", () => {
  it("every call a turn's tools make to send a file or show a card decides, as named", () => {
    expect(calls()).toEqual(decided);
  });
});
