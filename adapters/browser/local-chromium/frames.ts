/**
 * What a picture of a page shows, for every capture and every watched frame (decisions VS1, SW5
 * and SW6). Before a picture: every field of a personal kind that holds a value is marked
 * (`markTypedFields`), and so is every bit of the page's own text that shows the person's details:
 * an email address, a phone number, an address line, or anything they typed in the live view or
 * the agent typed for them into a field of a personal kind, as this browser holds them sealed
 * (`Hand.trail` and `Hand.shown`). The picture masks what is marked, and every frame, and when
 * marking cannot run it masks every field instead. A phone-shaped picture is the page's own column
 * at its own layout, cut to at most 1.6 phones wide, so nothing under a working agent moves.
 */
import type { Frame, Locator, Page } from "playwright-core";
import { z } from "zod";
import type { CaptureTarget } from "@core/ports/browser";
import {
  everyFieldSelector,
  inPage,
  markShownMatches,
  markShownPersonal,
  markTypedFields,
  maskColour,
  maskedSelector,
  personalAttribute,
  phoneColumn,
  typedAttribute,
} from "@core/ports/browser-page";
import type { Hand } from "./hand";

/** A phone's width in CSS pixels, and how much wider a phone-shaped picture may be cut. */
const phoneWidth = 390;
const phoneWidest = Math.round(phoneWidth * 1.6);
/** Texts handed back for matching against what is sealed, at most, per picture. */
const mostCollected = 600;

const collectedSchema = z.array(
  z.object({ at: z.number().int().nonnegative(), text: z.string() })
);
const columnSchema = z
  .object({ x: z.number(), width: z.number().positive() })
  .nullable();

type Sealed = Pick<Hand, "trail" | "shown">;

/**
 * Marks what a picture of this page masks now. Says whether it ran: when it did not, the caller
 * masks every field, as a picture never shows a typed value.
 */
export async function markForPicture(page: Page, hand: Sealed) {
  try {
    await page.evaluate(inPage(markTypedFields, typedAttribute));
    const armed = hand.trail.armed || hand.shown.armed;
    const collected = collectedSchema.parse(
      await page.evaluate(
        inPage(markShownPersonal, {
          attribute: personalAttribute,
          collect: armed,
          most: mostCollected,
        })
      )
    );
    if (armed && collected.length > 0) {
      const matched = collected
        .filter(
          ({ text }) =>
            hand.trail.scrub(text) !== text || hand.shown.scrub(text) !== text
        )
        .map(({ at }) => at);
      await page.evaluate(
        inPage(markShownMatches, { attribute: personalAttribute, matched })
      );
    }
    return true;
  } catch {
    return false;
  }
}

/** Where a phone-shaped picture is cut from the viewport, or nothing for the whole of it. */
async function phoneClip(page: Page) {
  const viewport = page.viewportSize();
  if (!viewport) return undefined;
  try {
    const column = columnSchema.parse(
      await page.evaluate(
        inPage(phoneColumn, { minWidth: phoneWidth, maxWidth: phoneWidest })
      )
    );
    if (!column) return undefined;
    return {
      x: column.x,
      y: 0,
      width: Math.min(column.width, viewport.width - column.x),
      height: viewport.height,
    };
  } catch {
    return undefined;
  }
}

/** A masked PNG of the page, a part of it, or one element. */
export async function capturePicture(input: {
  readonly page: Page;
  readonly hand: Sealed;
  readonly target: CaptureTarget;
  /** The element a `ref` target names, as the adapter finds it. */
  readonly element: () => Locator;
  readonly actionMs: number;
  readonly navigationMs: number;
}) {
  const { page, target } = input;
  const marked = await markForPicture(page, input.hand);
  // Every frame is masked too: a card form inside one is a page this cannot read into.
  const mask = [
    page.locator(marked ? maskedSelector : everyFieldSelector),
    page.locator("iframe"),
  ];
  if (target.kind === "ref") {
    return new Uint8Array(
      await input.element().screenshot({
        mask,
        maskColor: maskColour,
        animations: "disabled",
        caret: "hide",
        type: "png",
        timeout: input.actionMs,
      })
    );
  }
  const clip =
    target.kind === "viewport" && target.frame === "phone"
      ? await phoneClip(page)
      : undefined;
  return new Uint8Array(
    await page.screenshot({
      mask,
      maskColor: maskColour,
      fullPage: target.kind === "full-page",
      clip,
      animations: "disabled",
      caret: "hide",
      type: "png",
      timeout: input.navigationMs,
    })
  );
}

/**
 * A detail of theirs the agent typed into a field of a personal kind, sealed at once, so a picture
 * paints over the page wherever it shows it back as its own text (decision SW6). Only the field's
 * kind decides, by the same marks a picture uses; a search box's words stay on the picture.
 */
export async function sealShownDetail(
  frame: Frame,
  field: Locator,
  hand: Pick<Hand, "shown">,
  text: string
) {
  try {
    await frame.evaluate(inPage(markTypedFields, typedAttribute));
    const personal = await field.evaluate(
      (node, attribute) => node.hasAttribute(attribute),
      typedAttribute
    );
    if (personal) {
      hand.shown.typed(0, text);
      hand.shown.seal();
    }
  } catch {
    // The field itself is still masked by the picture's own pass.
  }
}
