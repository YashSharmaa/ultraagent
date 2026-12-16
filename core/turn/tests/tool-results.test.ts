import { describe, expect, it } from "vitest";
import { boundToolResults, readParkedTool } from "../tool-results";

interface Output {
  readonly type: string;
  readonly value: string | object;
}

const result = (id: string, name: string, output: Output) => ({
  type: "tool-result",
  toolCallId: id,
  toolName: name,
  output,
});
const toolMessage = <T extends { readonly type: string }>(
  ...parts: readonly T[]
) => ({
  role: "tool",
  content: [...parts],
});
const textOut = (value: string) => ({ type: "text", value });

describe("one bound on any single tool result", () => {
  const big = "a".repeat(50) + "b".repeat(50) + "c".repeat(20);

  it("leaves a result inside the bound as it came", () => {
    const prompt = [toolMessage(result("c1", "web_fetch", textOut("short")))];
    const out = boundToolResults(prompt, { bound: 100, canReadOn: true });
    expect(out.parked).toBe(0);
    expect(out.parkedResults).toEqual([]);
    expect(out.prompt).toEqual(prompt);
  });

  it("cuts one past it, from any tool and as json, and says how to read on", () => {
    const prompt = [
      { role: "user", content: [{ type: "text", text: "hi" }] },
      toolMessage(
        result("c1", "gmail_read", textOut(big)),
        result("c2", "calendar_list", { type: "json", value: { rows: big } })
      ),
    ];
    const out = boundToolResults(prompt, { bound: 100, canReadOn: true });
    expect(out.parked).toBe(2);
    // Each by its call and its whole size, for the turn's row (BY1).
    expect(out.parkedResults.map(({ id }) => id)).toEqual(["c1", "c2"]);
    expect(out.parkedResults[0]?.chars).toBe(120);
    expect(out.parkedResults[1]?.chars).toBeGreaterThan(120);
    const text = JSON.stringify(out.prompt);
    expect(text).toContain(
      `call ${readParkedTool} with ref \\"c1\\" and from 100`
    );
    expect(text).toContain("cut at 100 of 120 characters");
    expect(text).not.toContain("c".repeat(20));
    // The user's own words are never touched.
    expect(out.prompt[0]).toEqual(prompt[0]);
  });

  it("says the rest was left out where nothing can read it", () => {
    const prompt = [toolMessage(result("c1", "web_fetch", textOut(big)))];
    const text = JSON.stringify(
      boundToolResults(prompt, { bound: 100, canReadOn: false }).prompt
    );
    expect(text).toContain("were left out");
    expect(text).not.toContain(readParkedTool);
  });

  it("hands back a parked slice in place of read_parked's own answer, to the end", () => {
    const prompt = [
      toolMessage(result("c1", "web_fetch", textOut(big))),
      toolMessage(
        result("c2", readParkedTool, {
          type: "json",
          value: { ref: "c1", from: 100 },
        })
      ),
    ];
    const out = boundToolResults(prompt, { bound: 100, canReadOn: true });
    expect(out.prompt[1]).toMatchObject({
      content: [
        {
          output: {
            type: "text",
            value: `${"c".repeat(20)}\n\n[End of that result.]`,
          },
        },
      ],
    });
  });

  it("pages on when the rest is longer than the bound", () => {
    const long = "x".repeat(250);
    const prompt = [
      toolMessage(result("c1", "web_fetch", textOut(long))),
      toolMessage(
        result("c2", readParkedTool, {
          type: "json",
          value: { ref: "c1", from: 100 },
        })
      ),
    ];
    const text = JSON.stringify(
      boundToolResults(prompt, { bound: 100, canReadOn: true }).prompt[1]
    );
    expect(text).toContain("from 200");
  });

  it("says so when the result it asks for is gone, as after compaction", () => {
    const prompt = [
      toolMessage(
        result("c2", readParkedTool, {
          type: "json",
          value: { ref: "gone", from: 0 },
        })
      ),
    ];
    expect(
      JSON.stringify(boundToolResults(prompt, { canReadOn: true }).prompt)
    ).toContain("no longer held");
  });

  it("lets a part it does not know through, and a picture's words too", () => {
    const unknownPart = { type: "something-new", value: big };
    const prompt = [
      toolMessage<{ readonly type: string }>(
        unknownPart,
        result("c1", "capture", {
          type: "content",
          value: [
            { type: "text", text: big },
            { type: "file", data: "..." },
          ],
        })
      ),
      { role: "system", content: big },
    ];
    expect(
      boundToolResults(prompt, { bound: 10, canReadOn: true }).prompt
    ).toEqual(prompt);
  });
});
