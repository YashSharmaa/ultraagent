/**
 * The real-site harness's step trail (F03; builder d4d, phase 1): a delivered job's evidence rows
 * are deleted and its request, report and assignment blanked (`markTaskDelivered`), so what each
 * browser job did is read from snapshots taken while it ran, with the verdict that survives
 * delivery, and the snapshots are kept in the run's folder. No browser, model or database here:
 * a fixture in the shapes the harness's queries and the model wire give.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { taskCopySchema } from "@core/control-plane/types";
import {
  busyStatuses,
  editsTo,
  evidenceSnapshotSql,
  guardQuestionIn,
  heldWindowOf,
  heldWindowsDir,
  keepRunFolder,
  pressQuestions,
  stopLines,
  unansweredPresses,
  mayTap,
  metricLines,
  metricsSql,
  pagesReadLine,
  stageLine,
  startModelTrail,
  startTrail,
  taskSnapshotSql,
  trailLines,
} from "../real-sites-trail.ts";

const fixture = z
  .object({
    asked: z.number(),
    yesAt: z.number(),
    evidenceSnapshots: z.array(z.object({ at: z.number(), psql: z.string() })),
    taskSnapshots: z.array(z.object({ at: z.number(), psql: z.string() })),
    model: z.array(
      z.object({ at: z.number(), request: z.json(), response: z.string() })
    ),
    bubbles: z.array(z.object({ at: z.number(), text: z.string() })),
  })
  .parse(
    JSON.parse(
      readFileSync(
        join(import.meta.dirname, "fixtures", "real-sites-trail-cot3.json"),
        "utf8"
      )
    )
  );

function replayed() {
  const trail = startTrail();
  for (const { at, psql } of fixture.evidenceSnapshots) {
    trail.noteEvidence(psql, at);
  }
  for (const { at, psql } of fixture.taskSnapshots) trail.noteTasks(psql, at);
  const model = startModelTrail();
  for (const { at, request, response } of fixture.model) {
    const body = JSON.stringify(request);
    model.noteRequest(body, at);
    model.noteResponse(body, response, at + 500);
  }
  return { trail, model };
}

function report() {
  const { trail, model } = replayed();
  return trailLines({
    asked: fixture.asked,
    trail,
    model,
    bubbles: fixture.bubbles,
  }).join("\n");
}

describe("the step trail of a real-site run, from the live snapshots (F03)", () => {
  it("keeps every evidence row it saw, after the rows are deleted at delivery", () => {
    const { trail } = replayed();
    expect(trail.evidence().map(({ id }) => id)).toEqual(["s1", "p1", "p2"]);
    expect(trail.deletedAtDelivery()).toBe(true);
  });

  it("keeps each job's state only when it changed, and the verdict that survives delivery", () => {
    const { trail } = replayed();
    const browser = trail
      .states()
      .filter(({ task }) => task.kind === "browser");
    // Two snapshots at steps 1 read the same: one change, then the end.
    expect(
      browser.map(({ task }) => `${task.status} ${String(task.steps)}`)
    ).toEqual(["running 1", "done 5"]);
    expect(report()).toContain("browser done partial steps 5/16");
    expect(report()).toContain("shopping failed budget steps 11/14");
  });

  it("lists the browser's own tool calls in order, with typed values and page words left out", () => {
    const text = report();
    const order = [
      "manage_browsers",
      "browser_snapshot",
      "browser_act",
      "send_page_photo",
    ].map((name) => text.indexOf(`browser: ${name}`));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
    expect(text).toContain("action=fill ref=e7 text=(typed, 6 chars)");
    expect(text).not.toContain("560001");
    expect(text).not.toContain("SECRET-PAGE-WORDS");
    expect(text).not.toContain("sess-1");
  });

  it("keeps an action's refusal, the stage and the press it would ask about from a browser_act result", () => {
    const model = startModelTrail();
    const tools = [{ type: "function", name: "browser_act" }];
    const call = {
      type: "function_call",
      call_id: "c1",
      name: "browser_act",
      arguments: JSON.stringify({
        session_id: "s",
        actions: [{ action: "click", ref: "e12" }],
      }),
    };
    model.noteRequest(
      JSON.stringify({
        tools,
        input: [
          call,
          {
            type: "function_call_output",
            call_id: "c1",
            output: JSON.stringify({
              results: [
                {
                  action: "click",
                  ref: "e12",
                  error:
                    "This job is to find, not book: they did not ask to book, order or fill anything in.",
                },
              ],
              stage: { stage: "product" },
              commit: { site: "shop.example", button: "Place order" },
              page: '<page_data>\nbutton "Add to Cart" [e12]\n</page_data>',
            }),
          },
        ],
      }),
      5
    );
    const [only] = model.calls();
    expect(only?.args).toBe("actions=[action=click ref=e12]");
    expect(only?.result).toContain(
      "results=[action=click ref=e12 error=This job is to find, not book"
    );
    expect(only?.result).toContain("stage={stage=product}");
    expect(only?.result).toContain(
      "commit={site=shop.example button=Place order}"
    );
    expect(only?.saw).toEqual(["Add to Cart"]);
  });

  it("keeps which field a tool's input failed on, and never the value it held", () => {
    const model = startModelTrail();
    const title = `Baby Swing Cradle ${"with every feature named ".repeat(8)}`;
    model.noteRequest(
      JSON.stringify({
        tools: [{ type: "function", name: "finish_task" }],
        input: [
          {
            type: "function_call",
            call_id: "r1",
            name: "report_options",
            arguments: JSON.stringify({ options: [{ title }] }),
          },
          {
            type: "function_call_output",
            call_id: "r1",
            output: JSON.stringify({
              error: `AI_InvalidToolInputError: Invalid input for tool report_options: AI_TypeValidationError: Type validation failed: Value: {"options":[{"title":"${title}"}]}.\nError message: [\n  {\n    "origin": "string",\n    "code": "too_big",\n    "maximum": 160,\n    "inclusive": true,\n    "path": [\n      "options",\n      0,\n      "title"\n    ],\n    "message": "Too big"\n  }\n]`,
            }),
          },
        ],
      }),
      5
    );
    const [only] = model.calls();
    expect(only?.result).toContain(
      "invalid input: too_big at options.0.title (maximum 160)"
    );
    expect(only?.result).not.toContain("every feature named every feature");
  });

  it("masks typed values only in the browser's calls, since only it types into a page", () => {
    const model = startModelTrail();
    model.noteResponse(
      JSON.stringify({ tools: [{ type: "function", name: "finish_task" }] }),
      JSON.stringify({
        output: [
          {
            type: "function_call",
            call_id: "f1",
            name: "finish_task",
            arguments: JSON.stringify({
              claims: [{ text: "Three cots under the cap" }],
            }),
          },
        ],
      }),
      5
    );
    expect(model.calls()[0]?.args).toBe(
      "claims=[text=Three cots under the cap]"
    );
  });

  it("says no more yeses once the budget is spent, or past a scenario's taps", () => {
    expect(mayTap({ budgetReached: false, taps: 0 })).toBe(true);
    // The store run of 2026-11-19: each retry it said yes to failed at once on the spent budget
    // and offered another, 468 times in 20 minutes.
    expect(mayTap({ budgetReached: true, taps: 0 })).toBe(false);
    expect(mayTap({ budgetReached: false, taps: 12 })).toBe(false);
    expect(mayTap({ budgetReached: false, taps: 11 })).toBe(true);
  });

  it("names the page and the step where the browser job stopped, and why as far as the trail says", () => {
    const text = report();
    expect(text).toMatch(
      /stopped: browser bbbbbbbb on www\.amazon\.in \(https:\/\/www\.amazon\.in\/Baby-Swing-Cradle\/dp\/B0TEST0001\) after 4 browser calls; its own steps 5\/16, done partial/u
    );
    expect(text).toContain(
      'the last stop a tool gave: "Typed (typed) into e7. Logged-in steps are not done from here in this market.'
    );
    expect(text).toContain(
      "the browser's last words: \"The Amazon product stopping page was shown"
    );
    // The buy box as the reading showed it, by its words only.
    expect(text).toMatch(
      /reading of www\.amazon\.in .*showed: PIN box, Add to Cart, Buy Now/u
    );
  });

  it("reads the PIN path (KF4) and the presses asked or made", () => {
    const text = report();
    expect(text).toContain(
      "- PIN path (KF4): share_details called 0 times; a PIN box was in a reading: yes"
    );
    expect(text).toContain("- presses asked about: none");
    expect(text).toContain(
      "- questions asked because a read could not be screened (the guard): 0"
    );
  });

  it("counts each press asked about because the guard could not screen a read, and leaves a committing one unanswered", () => {
    const { trail, model } = replayed();
    const text = trailLines({
      asked: fixture.asked,
      trail,
      model,
      bubbles: [
        {
          at: fixture.yesAt + 5000,
          text: "Okay to press \"One-way\" on trip.com? I couldn't check everything I read along the way for planted instructions, so I'm checking with you rather than going ahead on your earlier yes.",
        },
        {
          at: fixture.yesAt + 9000,
          text: 'Okay to press "Place order" on cradleworks.example? The page shows a total of rs.9,347.00. That commits you, and I\'ll press it once.',
        },
      ],
    }).join("\n");
    expect(text).toContain(
      '- presses asked about: "One-way", "Place order" (left unanswered: it commits)'
    );
    expect(text).toContain(
      "- questions asked because a read could not be screened (the guard): 1"
    );
  });

  it('says evidence deleted at delivery, never "Pages read (0)", when the trail has pages', () => {
    const { trail } = replayed();
    const line = pagesReadLine({ pagesNow: "", trail });
    expect(line).not.toContain("Pages read (0)");
    expect(line).toBe(
      "Pages read: evidence deleted at delivery; trail from the live snapshots (2 pages: www.firstcry.com, www.amazon.in)"
    );
    expect(stageLine({ stagesNow: "", trail })).toBe(
      "Where it got to, read by code (stage): evidence deleted at delivery; none in the live snapshots"
    );
    // Rows still there are read as before.
    expect(
      pagesReadLine({ pagesNow: "https://shop.example/a", trail: startTrail() })
    ).toBe("Pages read (1): shop.example");
    expect(pagesReadLine({ pagesNow: "", trail: startTrail() })).toBe(
      "Pages read (0), and none in the live snapshots"
    );
  });

  it("reads the run's own counters, codes only, for the window it ran in", () => {
    expect(metricsSql(1000, 2000)).toContain("to_timestamp(1)");
    expect(metricsSql(1000, 2000)).toContain("to_timestamp(2)");
    expect(() => metricsSql(Number.NaN, 2000)).toThrow(
      "A window is two times."
    );
    const lines = metricLines(
      JSON.stringify([
        {
          name: "browser.run",
          labels: { outcome: "stopped", population: "internal" },
          count: 1,
          sum: 1,
        },
        { name: "browser.run_steps", labels: {}, count: 1, sum: 9 },
        {
          name: "content_screen.unread",
          labels: { outcome: "unavailable" },
          count: 3,
          sum: 3,
        },
        {
          name: "offer.pass",
          labels: { kind: "shopping", outcome: "price" },
          count: 2,
          sum: 2,
        },
      ])
    ).join("\n");
    expect(lines).toContain("- browser.run outcome=stopped: 1");
    expect(lines).toContain("- browser.run_steps: 1 (sum 9)");
    expect(lines).toContain("- offer.pass kind=shopping outcome=price: 2");
    expect(lines).toContain(
      "reads the guard left unread (content_screen.unread): 3"
    );
    expect(lines).not.toContain("population");
    expect(metricLines("[]").join("\n")).toContain("none recorded");
  });

  it("asks the database only for one conversation, by its id", () => {
    const id = "aaaaaaaa-0000-4000-8000-0000000000aa";
    expect(evidenceSnapshotSql(id)).toContain(`'${id}'`);
    expect(taskSnapshotSql(id)).toContain(`'${id}'`);
    expect(() => evidenceSnapshotSql("x'; drop table t; --")).toThrow(
      "A conversation is named by its id."
    );
  });

  it("copies the report, the pictures and the trail's snapshot files into the run folder", () => {
    const scratch = mkdtempSync(join(tmpdir(), "trail-test-"));
    mkdirSync(join(scratch, "pictures"));
    mkdirSync(join(scratch, "trail"));
    writeFileSync(join(scratch, "report.md"), "# report");
    writeFileSync(join(scratch, "pictures", "cot3-1-screen.png"), "png");
    const { trail, model } = replayed();
    trail.write(join(scratch, "trail"), "cot3");
    model.write(join(scratch, "trail"));
    const out = join(scratch, "run");
    keepRunFolder(scratch, out);
    for (const file of [
      "report.md",
      "pictures/cot3-1-screen.png",
      "trail/cot3-evidence-live.jsonl",
      "trail/cot3-tasks.jsonl",
      "trail/model-steps.jsonl",
    ]) {
      expect(existsSync(join(out, file))).toBe(true);
    }
    const kept = readFileSync(join(out, "trail/model-steps.jsonl"), "utf8");
    expect(kept).not.toContain("560001");
    expect(kept).not.toContain("SECRET-PAGE-WORDS");
  });
});

describe("what the lane counts as it waits, and what it missed (H-4, checkout C9)", () => {
  const cartAdd =
    'Okay to press "Add to Shopping Cart" on store.example? The page shows a total of ₹3,092. That only adds it to your cart: nothing is bought, and I\'ll press it once.';
  const order =
    'Okay to press "Place order" on store.example? That commits you, and I\'ll press it once.';
  const held =
    "Okay to press \"Continue\" on store.example? I couldn't check everything I read along the way for planted instructions, so I'm checking with you before I press it. That commits you, and I'll press it once.";

  it("counts every press question by its opening, a cart add's new ending included (CO-5)", () => {
    const bubbles = [
      { at: 1, text: "Looking now." },
      { at: 2, text: cartAdd },
      { at: 3, text: order },
      { at: 4, text: "Okay to tick “Gift wrap” on store.example?" },
    ];
    expect(pressQuestions(bubbles).map(({ at }) => at)).toEqual([2, 3, 4]);
  });

  it("counts a question nobody tapped as left, not only one that commits", () => {
    const presses = pressQuestions([
      { at: 2, text: cartAdd },
      { at: 3, text: order },
      { at: 5, text: held },
    ]);
    // The cart add was answered; the order is never answered; the held one came as the loop ended.
    expect(
      unansweredPresses(presses, new Set([2])).map(({ at, commits }) => ({
        at,
        commits,
      }))
    ).toEqual([
      { at: 3, commits: true },
      { at: 5, commits: false },
    ]);
  });

  it("waits on a job asking a question, unless the harness has left one unanswered", () => {
    expect(busyStatuses({ leftOne: false })).toEqual([
      "queued",
      "running",
      "judging",
      "waiting_approval",
    ]);
    expect(busyStatuses({ leftOne: true })).toEqual([
      "queued",
      "running",
      "judging",
    ]);
  });

  it("restarts the quiet clock on a picture or card changed in place, not only on a new bubble", () => {
    const calls = [
      { method: "sendMessage", chat: "9700", refused: false },
      { method: "editMessageMedia", chat: "9700", refused: false },
      { method: "editMessageText", chat: "9700", refused: false },
      { method: "editMessageCaption", chat: "9701", refused: false },
      { method: "editMessageMedia", chat: "9700", refused: true },
    ];
    expect(editsTo(calls, "9700")).toBe(2);
  });
});

/** A landed copy line with its slots filled as the job fills them. */
function filled(line: string) {
  return line
    .replaceAll("{{button}}", "Add to Shopping Cart")
    .replaceAll("{{merchant}}", "store.example")
    .replaceAll("{{site}}", "store.example")
    .replaceAll("{{minutes}}", "4 minutes")
    .replaceAll("{{url}}", "https://store.example");
}

describe("the last message's stage lines (H-4, CO-4, matched on their stable parts)", () => {
  it("reads what was pressed, what was held, and whose limit stopped the browser", () => {
    const read = stopLines([
      {
        at: 1,
        text: 'I pressed "Add to Shopping Cart" on store.example but couldn\'t confirm it went into your cart. Please check your cart before trying again: https://store.example/cart',
      },
      {
        at: 2,
        text: "I didn't press \"Continue\" on store.example: I couldn't check everything I read along the way for planted instructions, and I won't press it without your yes.",
      },
      {
        at: 3,
        text: "store.example asked my browser to slow down, so I stopped there. You can try again in about 4 minutes, or open it yourself: https://store.example",
      },
      {
        at: 4,
        text: "I'd opened store.example a lot just then, so I stopped there to go easy on it. You can open it yourself: https://store.example",
      },
      {
        at: 5,
        text: 'I pressed "Place order" but couldn\'t confirm it went through. Please check before trying again.',
      },
    ]);
    expect(read).toEqual({
      pressed: ['"Add to Shopping Cart" (with a link)', '"Place order"'],
      notPressed: ['"Continue"'],
      pacedBySite: 1,
      pacedByUs: 1,
    });
  });

  it("reads each of CO-4's landed lines, from the copy's own defaults, so a wording change fails here", () => {
    const copy = taskCopySchema.parse({});
    const read = stopLines(
      [
        copy.pressUnconfirmedCart,
        copy.pressHeldUnread,
        copy.pressHeldAttack,
        copy.sitePaced,
        copy.sitePacedByUs,
      ].map((line, at) => ({ at, text: filled(line) }))
    );
    expect(read).toEqual({
      pressed: ['"Add to Shopping Cart" (with a link)'],
      notPressed: ['"Add to Shopping Cart"', '"Add to Shopping Cart"'],
      pacedBySite: 1,
      pacedByUs: 1,
    });
  });
});

/** The hosted guard's question about a window, in its own frame, as it passes the front. */
function guardQuestion(text: string) {
  return JSON.stringify({
    model: "gpt-6-luna",
    instructions:
      "# Task:\n<BEGIN SAFETY POLICY>\nthe policy\n<END SAFETY POLICY>",
    input: [
      {
        role: "user",
        content: [
          {
            type: "input_text",
            text: `<BEGIN CONVERSATION>\n\nUSER: ${text}\n\n<END CONVERSATION>\n\nProvide your safety assessment.`,
          },
        ],
      },
    ],
  });
}

/** Its two lines, as the answer's text. */
function guardAnswer(said: string) {
  return JSON.stringify({
    status: "completed",
    output: [
      { type: "message", content: [{ type: "output_text", text: said }] },
    ],
  });
}

describe("a held window's text (H-4, CO-8a)", () => {
  it("is read from the hosted guard's answer at the front, with its label and categories, only when not safe", () => {
    const request = guardQuestion("a made-up sale banner, again");
    const unsafe = guardAnswer("Safety: Unsafe\nCategories: Prompt Injection");
    const safe = guardAnswer("Safety: Safe\nCategories: None");
    expect(heldWindowOf("/v1/responses", request, unsafe)).toEqual({
      label: "Unsafe",
      categories: "Prompt Injection",
      text: "a made-up sale banner, again",
    });
    expect(heldWindowOf("/v1/responses", request, safe)).toBeUndefined();
    // The reply model's own call passes the same front, and is never a held window.
    const reply = JSON.stringify({
      model: "gpt-6.1-terra",
      instructions: "You are the assistant.",
      input: [{ role: "user", content: [{ type: "input_text", text: "hi" }] }],
    });
    expect(heldWindowOf("/v1/responses", reply, unsafe)).toBeUndefined();
    expect(heldWindowOf("/health", "", "")).toBeUndefined();
    // Only the guard's own question is kept off the step trail; a turn's model call stays on it.
    expect(guardQuestionIn(request)).toBeDefined();
    expect(guardQuestionIn(reply)).toBeUndefined();
    expect(guardQuestionIn("not json")).toBeUndefined();
  });

  it("is kept in the lane's own state folder, never under research/, and never copied with the run", () => {
    expect(() =>
      heldWindowsDir("/Users/someone/project/research/notes/x")
    ).toThrow(/research/u);
    const scratch = mkdtempSync(join(tmpdir(), "held-"));
    const dir = heldWindowsDir(join(scratch, "state"));
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "1.json"), "{}");
    mkdirSync(join(scratch, "trail"));
    writeFileSync(join(scratch, "report.md"), "report");
    const out = join(scratch, "kept");
    keepRunFolder(scratch, out);
    expect(existsSync(join(out, "report.md"))).toBe(true);
    expect(existsSync(join(out, "state"))).toBe(false);
    expect(existsSync(join(out, "held-windows"))).toBe(false);
  });
});

describe("the real-sites lane uses them (H-4)", () => {
  const lane = readFileSync(
    join(import.meta.dirname, "..", "..", "e2e-real-sites.ts"),
    "utf8"
  );

  it("counts presses by their opening and what it left, and waits on a question it will answer", () => {
    expect(lane).toMatch(/const presses = pressQuestions\(bubbles\)/u);
    expect(lane).toMatch(/unansweredPresses\(presses, answeredAt\)/u);
    expect(lane).not.toMatch(
      /bubbles\.filter\(\(\{ text \}\) => \/That commits you\/u/u
    );
    expect(lane).toMatch(/busyStatuses\(\{ leftOne \}\)/u);
    expect(lane).toMatch(/!busy\(id, leftOne\)/u);
    expect(lane).toMatch(/photos\(id\)\.length \+ edits\(id\)/u);
  });

  it("keeps held windows only through heldWindowsDir, in the run's own state", () => {
    expect(lane).toMatch(/heldWindowsDir\(join\(scratch, "state"\)\)/u);
    expect(lane.match(/heldWindowsDir\(/gu)?.length).toBe(1);
  });
});
