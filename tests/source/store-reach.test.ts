/**
 * With their store connected, a file they asked for goes there and only its link reaches the chat
 * (DFO1, F2Y7a; decision R3Y2). `sendMadeFile` sends to the phone unless its caller says
 * `toStore`, so an invoice, an investor sheet and a recipe's document went to the phone with Drive
 * connected because their callers left it out. Every production call now says which, and the
 * calls that make a file they asked for say the store. A new caller must decide too: the type
 * requires it, and this test names each decision.
 */
import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { treeFiles } from "./tree-files";

/** What each production caller sends, as its `toStore` reads in the source. */
const decided = {
  // Files they asked for: to their store first. A made picture is the exception (W18, ruling R5):
  // the picture of a chart they asked for, ahead of its file (the second call, SXSY1-7 and
  // SXSY1-12), make_image's (the third) and an edit go in the chat, and a copy goes to the store
  // only when they ask, through send_picture.
  "agent/tools/documents.ts": ["true", "false", "false", "true"],
  "agent/tools/edit_image.ts": ["false", "input.to_drive"],
  "agent/tools/pdf_form.ts": ["true"],
  // An earlier version they named, back as it was, as its file's next version (F94, CWS4).
  "agent/tools/restore_version.ts": ["true"],
  "agent/lib/money/invoices.ts": ["true"],
  "agent/lib/investors/portfolio.ts": ["true"],
  // A job's made document to their store; its page, where no link of it would open, in the chat
  // as its own file carrying the words: a page they read, not a file they asked for (V333-6).
  "agent/lib/documents/results.ts": ['file.kind === "document"', "false"],
  "agent/lib/compute/recipe-delivery.ts": ['made.kind === "document"'],
  // A transcript of a recording they sent is a file they asked for (MTH1).
  "agent/tools/transcribe_audio.ts": ["true"],
  // Not a file they asked for, or a copy of one of their own: the chat.
  "agent/tools/drive.ts": ["false"],
  "agent/lib/monitors/change-card.ts": ["false"],
  "agent/lib/documents/overflow.ts": ["false"],
  "agent/lib/messaging/guide.ts": ["false"],
  // A made track or video plays in the chat, where a link to a store would not (MNS1, MMV3, MFI5).
  "agent/tools/audio_making.ts": ["false"],
  "agent/tools/make_video.ts": ["false"],
  // A made reaction GIF plays in the chat (PXG2); a person's line or thing goes to the other's
  // phone as their copy, never to anyone's store (PXR5, PXS1).
  "agent/tools/send_reaction_gif.ts": ["false"],
  "agent/lib/circles/relay.ts": ["false"],
  "agent/tools/people-send.ts": ["false"],
} satisfies Readonly<Record<string, readonly string[]>>;

function callers() {
  // Without git: the check image has none (cold audit 163).
  const files = treeFiles("agent", "app", "core").filter(
    (path) =>
      /\.tsx?$/u.test(path) && !/(?:^|\/)tests?\/|\.test\.tsx?$/u.test(path)
  );
  const found: Record<string, string[]> = {};
  for (const path of files) {
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      continue;
    }
    if (!text.includes("sendMadeFile(")) continue;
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
        node.expression.text === "sendMadeFile"
      ) {
        const [argument] = node.arguments;
        const property =
          argument && ts.isObjectLiteralExpression(argument)
            ? argument.properties.find(
                (each) =>
                  ts.isPropertyAssignment(each) &&
                  each.name.getText(source) === "toStore"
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

describe("where a made file goes with their store connected (R3Y2)", () => {
  it("every production call to sendMadeFile says toStore, as decided", () => {
    expect(callers()).toEqual(decided);
  });

  it("an invoice, an investor file and a recipe's document go to the store", () => {
    const found = callers();
    for (const path of [
      "agent/lib/money/invoices.ts",
      "agent/lib/investors/portfolio.ts",
      "agent/lib/compute/recipe-delivery.ts",
    ]) {
      expect(
        found[path]?.every((each) => each !== "false" && each !== "(left out)")
      ).toBe(true);
    }
  });
});
