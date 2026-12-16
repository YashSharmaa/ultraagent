import { toolOutput, toolOutputPart } from "eve/tools";
import { registeredTool } from "../lib/tool-results";
import { z } from "zod";
import { countCall } from "@core/browser/loop";
import {
  budgetLine,
  budgetRefusal,
  personalKindOf,
  visionAllowed,
} from "@core/browser/steps";
import { hostOfAddress } from "@core/browser/domains";
import {
  detailNotShared,
  keysTaken,
  pictureKey,
  pressCommits,
  pressesFocused,
} from "../lib/commit";
import { browserWork, runOf, updateRun } from "../lib/session";
import { standingBrowser, standingPage } from "../lib/standing";
import { scanForCards } from "@core/safety/card-guard";
import { lookOnlyJob } from "../lib/look-only";
import {
  destinationStepsIntoBooking,
  lookOnlyRefusal,
  pressStepsIntoBooking,
} from "@core/browser/look-only";

const actionSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("click"),
    x: z.number().int().min(0),
    y: z.number().int().min(0),
  }),
  z.object({ type: z.literal("type"), text: z.string().max(500) }),
  z.object({
    type: z.literal("press"),
    keys: z.array(z.string().max(30)).min(1).max(4),
  }),
  z.object({
    type: z.literal("scroll"),
    dx: z.number().int(),
    dy: z.number().int(),
  }),
  z.object({ type: z.literal("screenshot") }),
]);

const inputSchema = z.object({
  session_id: z.string().min(1),
  actions: z.array(actionSchema).min(1).max(5),
});

const outputSchema = z.object({
  message: z.string(),
  screenshotBase64: z.string().optional(),
});

export default registeredTool("tool/computer-action", {
  inputSchema,
  outputSchema,
  execute: (input, context) =>
    browserWork(async () => {
      // Where the browser stands, checked before anything is pressed or typed (BW40).
      const { port, ctl, stack } = await standingBrowser(
        context,
        input.session_id
      );
      const run = runOf(input.session_id);
      if (!visionAllowed(run)) {
        throw new Error(
          "Not yet: read the page with browser_snapshot and act by ref. Pictures are for a drawn page, or after two steps did nothing."
        );
      }
      const spent = budgetRefusal(run, Date.now());
      if (spent) throw new Error(budgetLine(run, spent));
      updateRun(input.session_id, (current) => ({
        ...current,
        loop: countCall(current.loop),
      }));
      // Each action is checked on the page as the actions before left that page, and done before
      // the next is checked: a Tab can move focus onto a pay button, and a space typed then would
      // press that button. This was the high finding of FX32.
      let done = 0;
      let wantsPicture = false;
      // Where a click or a key took the browser, checked before anything more is done there or a
      // picture of it is shown (BW40, third cold check): a picture's click has no read behind where
      // it leads, so a page on a site this job may not be on is left, as at the start of a call.
      const standsAfter = async () => {
        // By its address first, nothing dismissed on a page the check has not passed (BW46).
        await standingPage(context, { port, ctl }, input.session_id);
      };
      /* oxlint-disable eslint/no-await-in-loop -- Each action is judged on the page as the ones before left it. */
      for (const action of input.actions) {
        if (action.type === "screenshot") {
          wantsPicture = true;
          continue;
        }
        if (action.type === "click") {
          // What is under the point is read first. A commit goes through browser_act's question.
          const under = await port.target(
            input.session_id,
            { x: action.x, y: action.y },
            ctl
          );
          // The same question browser_act's gate asks, decision model and all, and a yes is a
          // refusal here: a picture's click cannot be bound and asked about.
          // A look-only ask never steps into a booking flow, by a picture's click either (FRS3,
          // F3Y7): browser_act's gate on a press or an address holds here too.
          if (
            under &&
            (pressStepsIntoBooking(under.name) ||
              destinationStepsIntoBooking(under.goesTo)) &&
            (await lookOnlyJob(context))
          ) {
            throw new Error(lookOnlyRefusal);
          }
          if (
            !under ||
            (await pressCommits(context, stack, under, under.name))
          ) {
            // Fixed words: what is at the point is the page's own label, unscreened (BW43).
            throw new Error(
              under
                ? "What is at that point commits them. Use browser_act with its ref so they can be asked. Nothing was pressed."
                : "Nothing that can be used is at that point. Nothing was pressed."
            );
          }
          await port.input(
            input.session_id,
            [{ type: "click", x: action.x, y: action.y }],
            ctl
          );
          done += 1;
          await standsAfter();
          continue;
        }
        if (action.type === "type") {
          // A line break typed is Enter to the page, and a form submits on it: "SPRING\n" in a
          // promo field orders. A tab moves focus, which nothing here reads either.
          if (/[\n\r\t\v\f\u0085\u2028\u2029]/u.test(action.text)) {
            throw new Error(
              "Line breaks and tabs are not typed here, because Enter can submit a form. Type the text alone, and press keys with browser_act. Nothing was typed."
            );
          }
          // A card's number is never typed, whatever has focus (BW42).
          if (scanForCards(action.text).findings.includes("card_number")) {
            throw new Error(
              "That is a card number, which is never typed here. Nothing was typed."
            );
          }
          if (personalKindOf(undefined, action.text)) {
            throw new Error(
              "That looks like their email or phone. Use browser_act after share_details. Nothing was typed."
            );
          }
          // Text goes only into a field that takes text and has focus now. On a button, a link,
          // a checkbox or nothing, a typed space presses or ticks it, and a letter can be a page's
          // shortcut.
          const focused = await port.target(
            input.session_id,
            { focused: true },
            ctl
          );
          if (focused?.field !== "text" || focused.secret === true) {
            // Fixed words: what has focus is named by the page's own label, unscreened (BW43).
            throw new Error(
              focused
                ? "What has focus does not take text. Click into the field first. Nothing was typed."
                : "Nothing that takes text has focus. Click into the field first. Nothing was typed."
            );
          }
          // The field says what it takes, whatever the words look like: their name, address or date
          // of birth typed by coordinates goes in only after their yes for this site, as through
          // browser_act (BA-SIDE-PATHS, decision BB3).
          // And a detail of theirs is known by its value too, whatever the field says (BW55).
          const kind = detailNotShared(input.session_id, focused, action.text);
          if (kind !== undefined) {
            const said =
              personalKindOf(focused.fieldKind, action.text) === kind
                ? "That field takes"
                : "That is";
            throw new Error(
              `${said} their ${kind}, which goes into ${hostOfAddress(focused.origin) ?? "this site"} only after they say yes. Call share_details for this site first. Nothing was typed.`
            );
          }
          await port.input(
            input.session_id,
            [{ type: "type", text: action.text }],
            ctl
          );
          done += 1;
          continue;
        }
        // Enter can submit whatever form has focus, which no point says anything about, and a key
        // can be spelled many ways. Only keys that move around or edit, by name, or a letter or a
        // digit, are pressed here.
        if (
          action.type === "press" &&
          (action.keys.some((key) => pressesFocused(key)) ||
            pressesFocused(action.keys.join("+")))
        ) {
          throw new Error(
            "Enter and space can submit a form. Use browser_act with the field's ref. Nothing was pressed."
          );
        }
        if (
          action.type === "press" &&
          !action.keys.every((key) => pictureKey(key))
        ) {
          throw new Error(
            `Only named keys are pressed here: ${keysTaken}, or a letter or a digit. Nothing was pressed.`
          );
        }
        await port.input(
          input.session_id,
          [
            action.type === "press"
              ? { type: "press", keys: action.keys }
              : { type: "scroll", dx: action.dx, dy: action.dy },
          ],
          ctl
        );
        done += 1;
        if (action.type === "press") await standsAfter();
      }
      /* oxlint-enable eslint/no-await-in-loop */
      if (done > 0) {
        updateRun(input.session_id, (current) => ({
          ...current,
          steps: current.steps + 1,
        }));
      }
      if (wantsPicture || done > 0) await standsAfter();
      const picture =
        wantsPicture || done > 0
          ? await port.capture(input.session_id, { kind: "viewport" }, ctl)
          : undefined;
      return outputSchema.parse({
        message: `Did ${String(done)} action${done === 1 ? "" : "s"}.`,
        screenshotBase64: picture
          ? Buffer.from(picture).toString("base64")
          : undefined,
      });
    }),
  toModelOutput(output) {
    if (!output.screenshotBase64) {
      return toolOutput.json({ message: output.message });
    }
    return toolOutput.content([
      toolOutputPart.text(output.message),
      toolOutputPart.file(output.screenshotBase64, { mediaType: "image/png" }),
    ]);
  },
});
