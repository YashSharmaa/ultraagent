/**
 * One picture of options, drawn by our own Chromium from the fixed template (wave 3d, T), with the
 * same options as a numbered list for its caption. Each option's logo, or a product's own photo, is
 * the one its vendor gave or the one the page drew beside its name, matched in code, fetched on our
 * server and carried into the card as bytes. A missing one is a badge, never a hole. A card that
 * cannot be drawn is undefined, and the caller says the list in words instead.
 */
import controlPlane from "@config/control-plane";
import { visualMark } from "@core/brand/mark";
import { logoFor } from "@core/cards/logos";
import { cardLimits } from "@core/cards/limits";
import {
  cardModel,
  optionOfOffer,
  pickLinks,
  pickListText,
} from "@core/cards/options";
import type { CardInput, CardKind, CardModel } from "@core/cards/options";
import { optionsCardSvg } from "@core/commerce/options";
import type { OptionsView } from "@core/commerce/options";
import type { Offer } from "@core/ports/booking/offers";
import { optionsCardHtml } from "@core/cards/template";
import { toneOfPhoto } from "@core/cards/palette";
import type { CardTone } from "@core/cards/palette";
import type { Ctl } from "@core/ports/common";
import type { PageLogo } from "@core/ports/page-media";
import { logFailure } from "@agent/lib/messaging/trace";
import type { turnStack } from "@agent/lib/turn-stack";
import type { CardPicture } from "./deliver";
import { asDataUri, fetchPicture } from "./pictures";

type Stack = Awaited<ReturnType<typeof turnStack>>["stack"];

interface DrawnCard extends CardPicture {
  readonly model: CardModel;
  /** How many rows show a real logo or photo, of how many rows. */
  readonly pictured: number;
}

/** Each row's picture, by number, as an address we made; fetched side by side, each one capped. */
async function picturesOf(
  stack: Stack,
  ctl: Ctl,
  model: CardModel,
  logos: readonly PageLogo[]
) {
  const use =
    model.kind === "product" || model.kind === "stay" || model.kind === "place"
      ? "thumb"
      : "logo";
  const wanted = new Map<number, string>();
  for (const row of model.rows) {
    // A product's thumbnail is its own photo, or one the page drew beside its name, never the
    // store's mark: that goes beside the store's name instead.
    const source =
      model.kind === "product"
        ? (row.picture ?? logoFor(row.title, logos))
        : (row.picture ??
          logoFor(row.brand, logos) ??
          (use === "thumb" && row.brand !== row.title
            ? logoFor(row.title, logos)
            : undefined));
    if (source !== undefined) wanted.set(row.number, source);
  }
  // One fetch per address, however many rows share it: six flights on one carrier ask once.
  const fetched = new Map<string, ReturnType<typeof fetchPicture>>();
  for (const source of new Set(wanted.values())) {
    fetched.set(source, fetchPicture(stack, ctl, source, use));
  }
  // A product row's store mark beside the store's name, as a logo (decision SC2).
  const marked = new Map<number, string>();
  if (model.kind === "product") {
    for (const row of model.rows) {
      const source =
        row.mark ??
        (row.supplier === undefined ? undefined : logoFor(row.supplier, logos));
      if (source !== undefined) marked.set(row.number, source);
    }
  }
  const markFetched = new Map<string, Promise<string | undefined>>();
  for (const source of new Set(marked.values())) {
    markFetched.set(
      source,
      fetchPicture(stack, ctl, source, "logo").then((image) =>
        image === undefined ? undefined : asDataUri(image)
      )
    );
  }
  const pictures = new Map<number, string>();
  const marks = new Map<number, string>();
  // Each row's pastel from its own picture, worked out on our server (CD2, CD6).
  const tones = new Map<number, CardTone>();
  await Promise.all([
    ...[...wanted].map(async ([number, source]) => {
      const image = await fetched.get(source);
      if (image === undefined) return;
      pictures.set(number, asDataUri(image));
      if (image.sample !== undefined) {
        tones.set(number, toneOfPhoto(image.sample));
      }
    }),
    ...[...marked].map(async ([number, source]) => {
      const uri = await markFetched.get(source);
      if (uri !== undefined) marks.set(number, uri);
    }),
  ]);
  return { pictures, marks, tones };
}

async function drawOptionsCard(
  stack: Stack,
  ctl: Ctl,
  input: CardInput,
  logos: readonly PageLogo[] = [],
  /** The options' own photos, as their pages gave them, to say which rows draw one (CBK9). */
  ownPhotos: ReadonlySet<string> = new Set()
): Promise<DrawnCard | undefined> {
  const model = cardModel(input);
  if (model.rows.length === 0) return undefined;
  try {
    const { pictures, marks, tones } = await picturesOf(
      stack,
      ctl,
      model,
      logos
    );
    const drawn = await stack.browser.renderCard(
      {
        html: optionsCardHtml(
          model,
          pictures,
          marks,
          visualMark(controlPlane),
          tones
        ),
        width: cardLimits.card.widthPx,
        maxHeight: cardLimits.card.maxHeightPx,
        scale: cardLimits.card.scale,
        maxMs: cardLimits.card.renderMs,
      },
      ctl
    );
    return {
      kind: "options",
      bytes: drawn.bytes,
      mediaType: drawn.mediaType,
      // The numbered list under it (CT5), each option's link beside it as a button (CD5).
      caption: pickListText(model, { links: false }),
      words: pickListText(model),
      links: pickLinks(model),
      // The rows whose own photo it draws, by their link, so that photo never follows it (CBK9).
      shows: model.rows.flatMap((row) =>
        row.link !== undefined &&
        row.picture !== undefined &&
        ownPhotos.has(row.picture) &&
        pictures.has(row.number)
          ? [row.link]
          : []
      ),
      model,
      pictured: pictures.size,
    };
  } catch (cause) {
    logFailure("options card", cause);
    return undefined;
  }
}

// Offers, from a vendor or read off a page by the browser ----------------------------------------

const kindOfVertical: Readonly<Record<Offer["vertical"], CardKind>> = {
  flight: "flight",
  stay: "stay",
  table: "place",
  place: "place",
  ride: "other",
  event: "other",
  product: "product",
  // An appointment's slot at a provider reads as a place (round 2b, AP-3).
  appointment: "place",
};

/**
 * A list of offers as one picture and its numbered list: our own card where a browser of ours can
 * draw here, and the plain card of before where it cannot, which has no caption of its own.
 * `logos` are the small named pictures of the page the offers were read on, if there is one.
 */
export async function drawOffersCard(
  stack: Stack,
  ctl: Ctl,
  view: OptionsView & { readonly subheading?: string | undefined },
  logos: readonly PageLogo[] = []
): Promise<CardPicture> {
  const card = await drawOptionsCard(
    stack,
    ctl,
    {
      kind: kindOfVertical[view.offers[0]?.vertical ?? "place"],
      heading: view.heading,
      subheading: view.subheading,
      options: view.offers.map((offer, index) => ({
        ...optionOfOffer(offer),
        overBudget: view.overBudget?.includes(index + 1),
      })),
      pick: view.pick,
      pickWhy: view.pickWhy,
      partial: view.partial,
      attribution: view.attribution,
      checked: view.checked,
    },
    logos,
    new Set(view.offers.flatMap((offer) => offer.photo ?? []))
  );
  if (card) return card;
  const image = await stack.media.rasterizeSvg(
    { svg: optionsCardSvg(view, visualMark(controlPlane)), maxMs: 3000 },
    ctl
  );
  return {
    kind: "options",
    bytes: image.bytes,
    mediaType: image.mediaType,
    caption: "",
  };
}
