/**
 * A made deck's slides as pictures, looked at before the deck is sent, and a chart the person
 * asked for as a picture for the chat (the acceptance run of 2026-11-26, decisions SXSY1-6,
 * SXSY1-7 and SXSY1-10). Both are drawn by our own card renderer from HTML we wrote
 * (`core/documents/slide-pictures.ts`), so nothing is fetched and nothing runs, and both from the
 * file's own read-back, so what is looked at and what they see is what would be sent.
 *
 * The look is the decision layer's typed look over pictures (`agent/lib/design/look.ts`): a finding
 * needs a sure yes, and a look that cannot draw, fails or runs late is no answer, never a finding,
 * so the deck goes as the hard lint passed it.
 */
import type { productionComposition } from "@compose/production";
import { designVerify } from "@config/settings";
import type { ChannelId } from "@core/control-plane/types";
import {
  chartPictureHtml,
  chartPictureSize,
  hasFigures,
  slideSheetsHtml,
} from "@core/documents/slide-pictures";
import type { Ctl } from "@core/ports/common";
import type { DocumentReadBack, DocumentSpec } from "@core/ports/document";
import { lookedAt } from "../design/look";
import { logFailure } from "../messaging/trace";

type Stack = ReturnType<typeof productionComposition.stackFor>;

/**
 * The deck's slides as pictures, six to one, drawn from its read-back. One at a time, since the
 * card renderer draws only a few at once for the whole process. Empty where any could not be: a
 * look at part of a deck is no look.
 */
async function slidePictures(
  stack: Stack,
  ctl: Ctl,
  back: DocumentReadBack
): Promise<readonly Uint8Array[]> {
  if (back.layout?.format !== "pptx") return [];
  const slides = back.layout.slides.slice(0, designVerify.decks.slidesLooked);
  const sheets = slideSheetsHtml(slides);
  const drawn: Uint8Array[] = [];
  try {
    for (const sheet of sheets) {
      /* oxlint-disable-next-line eslint/no-await-in-loop -- One card at a time: the renderer's slots are the whole process's. */
      const card = await stack.browser.renderCard(
        {
          html: sheet.html,
          width: sheet.width,
          maxHeight: sheet.height,
          scale: 1,
          maxMs: designVerify.decks.drawMs,
        },
        ctl
      );
      drawn.push(card.bytes);
    }
    return drawn;
  } catch (cause) {
    logFailure("deck pictures", cause);
    return [];
  }
}

/**
 * The look over a made deck's slides: its verdict, from pictures drawn again once where the answer
 * sat in between. Undefined for a file that is not a deck.
 */
export async function lookAtDeck(input: {
  readonly stack: Stack;
  readonly ctl: Ctl;
  readonly channel?: ChannelId | undefined;
  readonly spec: DocumentSpec;
  readonly back: DocumentReadBack;
}) {
  if (input.spec.format !== "pptx" || !designVerify.look.enabled) {
    return undefined;
  }
  const looked = await lookedAt({
    stack: input.stack,
    ctl: input.ctl,
    channel: input.channel,
    draw: () => slidePictures(input.stack, input.ctl, input.back),
    picturesOf: (pictures) => pictures,
  });
  return looked.verdict;
}

/**
 * The first chart a made file holds, as a picture for the chat (SXSY1-7): a PNG on white with its
 * title, drawn from the figures the file's own chart keeps (SXSY1-10), or undefined where the file
 * holds no chart, where that chart has no figure to draw, or where it could not be drawn. `label`
 * is a market's own label, where its law asks for one on what leaves the service; nothing of ours
 * is on it else.
 */
export async function chartPicture(input: {
  readonly stack: Stack;
  readonly ctl: Ctl;
  readonly back: DocumentReadBack;
  readonly label?: string | undefined;
}) {
  const [chart] = input.back.charts ?? [];
  // An empty frame is no chart to show them (fail closed): the model hears that none went.
  if (chart === undefined || !hasFigures(chart)) return undefined;
  try {
    const drawn = await input.stack.browser.renderCard(
      {
        html: chartPictureHtml(chart, input.label),
        width: chartPictureSize.width,
        maxHeight: chartPictureSize.maxHeight,
        scale: chartPictureSize.scale,
        maxMs: designVerify.decks.drawMs,
      },
      input.ctl
    );
    return { title: chart.title, bytes: drawn.bytes };
  } catch (cause) {
    logFailure("chart picture", cause);
    return undefined;
  }
}
