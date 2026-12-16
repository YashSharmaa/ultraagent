/**
 * A page made for someone, once they asked to forget something it says (decision PR12). Its
 * words go wherever they stand, as they go from their messages (`withoutTerms`). A source, a link
 * or a picture of something that named it goes whole, because an address or a photo of it cannot
 * be shown without it, and a picture block that named it goes with its picture. What is left is
 * read back through the stored page's own schema, as every open of it is: a page that no longer
 * reads back is undefined, for the caller to end. A page that never said it comes back the same.
 * Pure.
 */
import { z } from "zod";
import { mentionsTerms, withoutTerms } from "../memory/edits";
import { storedPageSchema } from "./model";
import type { PageFacts, PagePicture, StoredBlock, StoredPage } from "./model";

const wordsCell = z.string();

export function pageWithoutTerms(
  page: StoredPage,
  terms: readonly string[]
): StoredPage | undefined {
  const words = (text: string) => withoutTerms(text, terms);
  const maybe = (text: string | undefined) =>
    text === undefined ? undefined : words(text);
  const cell = (value: string | number | null) => {
    const text = wordsCell.safeParse(value);
    return text.success ? words(text.data) : value;
  };
  const names = (...texts: readonly (string | undefined)[]) =>
    texts.some((text) => text !== undefined && mentionsTerms(text, terms));
  const picture = (shown: PagePicture | undefined, named: boolean) =>
    shown === undefined || named || names(shown.caption, shown.from)
      ? undefined
      : { ...shown, caption: maybe(shown.caption) };
  const facts = (read: PageFacts | undefined, named: boolean) =>
    read && {
      link: named || names(read.link) ? undefined : read.link,
      store: maybe(read.store),
      price: maybe(read.price),
      rating: maybe(read.rating),
    };
  /** Something read off its own page: where it names it, its picture and its link go too. */
  const seen = <Item extends { picture?: PagePicture; facts?: PageFacts }>(
    item: Item,
    own: readonly (string | undefined)[]
  ) => {
    const named = names(
      ...own,
      item.picture?.caption,
      item.picture?.from,
      item.facts?.store,
      item.facts?.link
    );
    return {
      ...item,
      picture: picture(item.picture, named),
      facts: facts(item.facts, named),
    };
  };

  const block = (shown: StoredBlock): StoredBlock | undefined => {
    switch (shown.type) {
      case "text": {
        return { ...shown, text: words(shown.text) };
      }
      case "list": {
        return { ...shown, items: shown.items.map(words) };
      }
      case "table": {
        return {
          ...shown,
          caption: maybe(shown.caption),
          columns: shown.columns.map(words),
          rows: shown.rows.map((row) => row.map(cell)),
        };
      }
      case "comparison": {
        return {
          ...shown,
          caption: maybe(shown.caption),
          options: shown.options.map((option) => ({
            ...seen(option, [option.name, option.note]),
            name: words(option.name),
            note: maybe(option.note),
          })),
          rows: shown.rows.map((row) => ({
            ...row,
            label: words(row.label),
            values: row.values.map(cell),
          })),
        };
      }
      case "cards": {
        return {
          ...shown,
          cards: shown.cards.map((card) => ({
            ...seen(card, [
              card.title,
              card.price,
              card.why,
              card.badge,
              ...(card.details ?? []),
            ]),
            title: words(card.title),
            price: maybe(card.price),
            why: maybe(card.why),
            details: card.details?.map(words),
            badge: maybe(card.badge),
          })),
        };
      }
      case "chart": {
        return {
          ...shown,
          title: words(shown.title),
          unit: maybe(shown.unit),
          labels: shown.labels.map(words),
          series: shown.series.map((series) => ({
            ...series,
            name: words(series.name),
          })),
          caption: maybe(shown.caption),
        };
      }
      case "callout": {
        return { ...shown, title: maybe(shown.title), text: words(shown.text) };
      }
      case "pick": {
        return {
          ...seen(shown, [shown.title, shown.text]),
          title: words(shown.title),
          text: words(shown.text),
        };
      }
      case "image": {
        // The block is its picture, so a picture of what they forgot goes with its block.
        if (
          names(
            shown.caption,
            shown.picture.caption,
            shown.picture.from,
            shown.facts?.store,
            shown.facts?.link
          )
        ) {
          return undefined;
        }
        return {
          ...shown,
          caption: maybe(shown.caption),
          facts: facts(shown.facts, false),
        };
      }
      case "stats": {
        return {
          ...shown,
          items: shown.items.map((item) => ({
            ...item,
            label: words(item.label),
            value: words(item.value),
            note: maybe(item.note),
          })),
        };
      }
      case "steps": {
        return {
          ...shown,
          items: shown.items.map((item) => ({
            ...item,
            title: words(item.title),
            text: maybe(item.text),
            when: maybe(item.when),
          })),
        };
      }
      case "contact": {
        // An address, an order's words or the number naming what they forgot take the way to
        // reach it too (finding 115).
        if (
          names(
            shown.map?.address,
            shown.whatsapp?.message,
            shown.whatsapp?.number
          )
        )
          return undefined;
        return {
          ...shown,
          hours: shown.hours?.map(words),
          map:
            shown.map === undefined
              ? undefined
              : { ...shown.map, label: words(shown.map.label) },
          whatsapp:
            shown.whatsapp === undefined
              ? undefined
              : { ...shown.whatsapp, label: words(shown.whatsapp.label) },
        };
      }
      default: {
        // A block this does not know cannot be shown without what it might say.
        return undefined;
      }
    }
  };

  const left = storedPageSchema.safeParse({
    ...page,
    title: words(page.title),
    summary: maybe(page.summary),
    madeFor: maybe(page.madeFor),
    hero: picture(page.hero, false),
    sections: page.sections.map((section) => ({
      heading: words(section.heading),
      blocks: section.blocks.flatMap((shown) => block(shown) ?? []),
    })),
    sources: page.sources.filter((source) => !names(source.title, source.url)),
    madeBy: words(page.madeBy),
  });
  return left.success ? left.data : undefined;
}
