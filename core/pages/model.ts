/**
 * A hosted page as typed blocks (wave 4, A; decisions HP1 to HP9). The model fills these and never
 * writes markup: every word is escaped where it is drawn, every number in a chart is a number, and
 * a picture is never an address the model gives. A block names the page it came from (`page_url`),
 * and the server reads that page and fetches the picture its own markup names, so what is stored
 * and served is bytes we drew again, never a link to someone else's server.
 *
 * Two shapes: what a model may ask for (`pageInputSchema`), and what is stored and served
 * (`storedPageSchema`), which adds the pictures and the facts code read off each page. A stored page
 * is read back through its schema on every open, so a blob that was changed in the store cannot put
 * anything on a page that this file does not allow. Pure.
 */
import { z } from "zod";

/** A table or comparison cell: a word or a number, or nothing. */
const cellSchema = z.union([z.string().trim().max(200), z.number(), z.null()]);

const pageKinds = [
  "research",
  "comparison",
  "plan",
  "guide",
  "report",
] as const;
const pageKindSchema = z.enum(pageKinds);
export type PageKind = z.infer<typeof pageKindSchema>;

const textBlock = z.object({
  type: z.literal("text"),
  text: z.string().trim().min(1).max(4000),
});

const listBlock = z.object({
  type: z.literal("list"),
  items: z.array(z.string().trim().min(1).max(1000)).min(1).max(60),
  ordered: z.boolean().optional(),
});

const tableBlock = z.object({
  type: z.literal("table"),
  caption: z.string().trim().min(1).max(200).optional(),
  columns: z.array(z.string().trim().min(1).max(80)).min(1).max(8),
  rows: z.array(z.array(cellSchema).max(8)).min(1).max(60),
  highlight: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("The index of one row to mark, such as your pick."),
});

const comparisonOption = z.object({
  name: z.string().trim().min(1).max(80),
  page_url: z
    .url()
    .max(2000)
    .optional()
    .describe("Its own page you read, for its photo and link."),
  note: z.string().trim().min(1).max(80).optional(),
});

const comparisonBlock = z.object({
  type: z.literal("comparison"),
  caption: z.string().trim().min(1).max(200).optional(),
  options: z.array(comparisonOption).min(2).max(5),
  rows: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(60),
        values: z.array(cellSchema).min(2).max(5),
        better: z
          .enum(["higher", "lower"])
          .optional()
          .describe("Whether more or less is better, so the best is marked."),
      })
    )
    .min(1)
    .max(20),
  pick: z
    .number()
    .int()
    .min(0)
    .max(4)
    .optional()
    .describe("The index of the option you would pick."),
});

const cardItem = z.object({
  title: z.string().trim().min(1).max(140),
  page_url: z
    .url()
    .max(2000)
    .optional()
    .describe(
      "The product's, hotel's or place's own page you read: its photo, name, price, store and rating come from there."
    ),
  price: z.string().trim().min(1).max(40).optional(),
  why: z.string().trim().min(1).max(300).optional(),
  details: z.array(z.string().trim().min(1).max(120)).max(5).optional(),
  badge: z.string().trim().min(1).max(24).optional(),
});

const cardsBlock = z.object({
  type: z.literal("cards"),
  cards: z.array(cardItem).min(1).max(8),
});

const chartBlock = z.object({
  type: z.literal("chart"),
  kind: z
    .enum(["bar", "column", "line"])
    .describe(
      "bar for comparing named things, column for a few periods, line for change over time."
    ),
  title: z.string().trim().min(1).max(120),
  unit: z
    .string()
    .trim()
    .min(1)
    .max(12)
    .optional()
    .describe("Such as %, $, ₹, kg or min. One unit for the whole chart."),
  labels: z.array(z.string().trim().min(1).max(40)).min(2).max(24),
  series: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(40),
        values: z.array(z.number().nullable()).min(2).max(24),
      })
    )
    .min(1)
    .max(4),
  caption: z.string().trim().min(1).max(200).optional(),
});

const calloutBlock = z.object({
  type: z.literal("callout"),
  tone: z.enum(["tip", "note", "warning"]).default("note"),
  title: z.string().trim().min(1).max(80).optional(),
  text: z.string().trim().min(1).max(1000),
});

const pickBlock = z.object({
  type: z.literal("pick"),
  title: z.string().trim().min(1).max(140),
  text: z.string().trim().min(1).max(800),
  page_url: z.url().max(2000).optional(),
});

const imageBlock = z.object({
  type: z.literal("image"),
  page_url: z
    .url()
    .max(2000)
    .describe("A page you read: its own main photo is shown, fetched by us."),
  caption: z.string().trim().min(1).max(200).optional(),
});

const statsBlock = z.object({
  type: z.literal("stats"),
  items: z
    .array(
      z.object({
        label: z.string().trim().min(1).max(60),
        value: z.string().trim().min(1).max(24),
        note: z.string().trim().min(1).max(80).optional(),
      })
    )
    .min(1)
    .max(6),
});

const stepsBlock = z.object({
  type: z.literal("steps"),
  items: z
    .array(
      z.object({
        title: z.string().trim().min(1).max(140),
        text: z.string().trim().min(1).max(600).optional(),
        when: z.string().trim().min(1).max(40).optional(),
      })
    )
    .min(1)
    .max(20),
});

/**
 * How to reach a place, drawn by our renderer (WS-32, decision HX186): its hours, a map link and a
 * WhatsApp order button, each link built by our own code from this data alone, to a map and to
 * WhatsApp's own address and nowhere else, so a page from code still names no page of its own. A
 * number shows only where they asked for contact details on the page (`keep_contact_details`).
 */
const contactBlock = z.object({
  type: z.literal("contact"),
  hours: z
    .array(z.string().trim().min(1).max(80))
    .max(8)
    .optional()
    .describe(
      "Opening hours, a line each: 'Closed Monday', 'Tuesday to Sunday, 9 am to 9 pm'."
    ),
  map: z
    .object({
      address: z.string().trim().min(1).max(200),
      label: z
        .string()
        .trim()
        .min(1)
        .max(40)
        .describe("The link's words, such as 'Open in Maps'."),
    })
    .optional(),
  whatsapp: z
    .object({
      number: z
        .string()
        .trim()
        .regex(/^\+[1-9]\d{7,14}$/u)
        .describe(
          "Their WhatsApp number in international form: +919876543210."
        ),
      message: z
        .string()
        .trim()
        .min(1)
        .max(300)
        .describe(
          "The order message it opens with, filled in for whoever taps it."
        ),
      label: z
        .string()
        .trim()
        .min(1)
        .max(40)
        .describe("The button's words, such as 'Order on WhatsApp'."),
    })
    .optional(),
});

const pageBlockSchema = z.discriminatedUnion("type", [
  textBlock,
  listBlock,
  tableBlock,
  comparisonBlock,
  cardsBlock,
  chartBlock,
  calloutBlock,
  pickBlock,
  imageBlock,
  statsBlock,
  stepsBlock,
  contactBlock,
]);
export type PageBlockInput = z.infer<typeof pageBlockSchema>;

const pageSectionInputSchema = z.object({
  heading: z.string().trim().min(1).max(200),
  blocks: z.array(pageBlockSchema).max(30).optional(),
  // The shape before wave 4, which a model still reaches for: each becomes a block.
  paragraphs: z.array(z.string().max(4000)).max(20).optional(),
  bullets: z.array(z.string().max(1000)).max(60).optional(),
});

const pageSourceSchema = z.object({
  title: z.string().trim().max(200).optional(),
  url: z.url().max(2000),
});

export const pageInputSchema = z.object({
  kind: pageKindSchema.default("research"),
  title: z.string().trim().min(1).max(160),
  made_for: z.string().trim().min(1).max(80).optional(),
  summary: z.string().trim().max(1000).optional(),
  sections: z.array(pageSectionInputSchema).min(1).max(30),
  sources: z.array(pageSourceSchema).max(60).default([]),
  illustration: z
    .string()
    .trim()
    .min(1)
    .max(600)
    .optional()
    .describe(
      "What a picture at the top should show, with nothing about them in it. Drawn only where pictures are on."
    ),
  keep_contact_details: z
    .boolean()
    .default(false)
    .describe(
      "True only when they asked for phone numbers or email addresses on the page. Otherwise those are left off."
    ),
});
export type PageInput = z.infer<typeof pageInputSchema>;

// What is stored and served ------------------------------------------------------------------------

/** Only a picture we encoded ourselves, as base64. Never SVG, never an address. */
export const pictureUriPattern =
  /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/u;

const pagePictureSchema = z.object({
  uri: z.string().regex(pictureUriPattern),
  /** Where it came from, as a host, or that it was generated. */
  from: z.string().max(253).optional(),
  generated: z.boolean().optional(),
  caption: z.string().max(400).optional(),
});
export type PagePicture = z.infer<typeof pagePictureSchema>;

/** What code read off an item's own page. Never what a model said it was. */
const pageFactsSchema = z.object({
  // As long as `shownLink` lets one be (C3): a link is never cut to fit.
  link: z.string().max(2000).optional(),
  store: z.string().max(80).optional(),
  price: z.string().max(60).optional(),
  rating: z.string().max(60).optional(),
});
export type PageFacts = z.infer<typeof pageFactsSchema>;

const seen = {
  picture: pagePictureSchema.optional(),
  facts: pageFactsSchema.optional(),
} as const;

/** A stored block never holds the model's `page_url`: what it read is in `facts.link`. */
const storedBlockSchema = z.discriminatedUnion("type", [
  textBlock,
  listBlock,
  tableBlock,
  comparisonBlock.omit({ options: true }).extend({
    options: z
      .array(comparisonOption.omit({ page_url: true }).extend(seen))
      .min(2)
      .max(5),
  }),
  cardsBlock.extend({
    cards: z
      .array(cardItem.omit({ page_url: true }).extend(seen))
      .min(1)
      .max(8),
  }),
  chartBlock,
  calloutBlock,
  pickBlock.omit({ page_url: true }).extend(seen),
  imageBlock.omit({ page_url: true }).extend({
    picture: pagePictureSchema,
    facts: pageFactsSchema.optional(),
  }),
  statsBlock,
  stepsBlock,
  contactBlock,
]);
export type StoredBlock = z.infer<typeof storedBlockSchema>;

export const storedPageSchema = z.object({
  v: z.literal(1),
  kind: pageKindSchema,
  title: z.string().min(1).max(160),
  summary: z.string().max(1000).optional(),
  /** Their name. Shown to them, and never on a shared copy. */
  madeFor: z.string().max(80).optional(),
  /** Epoch ms. */
  checkedAt: z.number().int().nonnegative(),
  /** Epoch ms, when the page and every link to it stop working. */
  until: z.number().int().nonnegative(),
  /**
   * The time zone of the conversation it was made in (OS-5), so every day it shows is the day on
   * their clock: "Checked Nov 21" in India at 00:30, not the day in UTC. A page kept before this has
   * none, and its days read as before.
   */
  zone: z.string().min(1).max(64).optional(),
  hero: pagePictureSchema.optional(),
  sections: z
    .array(
      z.object({
        heading: z.string().min(1).max(200),
        blocks: z.array(storedBlockSchema).max(40),
      })
    )
    .max(30),
  sources: z.array(pageSourceSchema).max(60),
  madeBy: z.string().min(1).max(200),
  /** They asked for contact details on it, so those were kept. */
  keepsContacts: z.boolean(),
});
export type StoredPage = z.infer<typeof storedPageSchema>;

/** The media type a stored page is kept under, beside the HTML pages made before it. */
export const storedPageMediaType = "application/vnd.agent-page+json";

// Checks a schema cannot say -----------------------------------------------------------------------

/** What does not line up in a page as asked, in words a model can fix. Empty when it all does. */
export function pageProblems(input: PageInput): readonly string[] {
  const problems: string[] = [];
  input.sections.forEach((section, sectionAt) => {
    (section.blocks ?? []).forEach((block, blockAt) => {
      const where = `sections[${String(sectionAt)}].blocks[${String(blockAt)}]`;
      if (block.type === "chart") {
        block.series.forEach((series, at) => {
          if (series.values.length !== block.labels.length) {
            problems.push(
              `${where}.series[${String(at)}] has ${String(series.values.length)} values for ${String(block.labels.length)} labels`
            );
          }
        });
      }
      if (block.type === "comparison") {
        block.rows.forEach((row, at) => {
          if (row.values.length !== block.options.length) {
            problems.push(
              `${where}.rows[${String(at)}] has ${String(row.values.length)} values for ${String(block.options.length)} options`
            );
          }
        });
        if (block.pick !== undefined && block.pick >= block.options.length) {
          problems.push(`${where}.pick is not one of the options`);
        }
      }
      if (block.type === "table") {
        block.rows.forEach((row, at) => {
          if (row.length > block.columns.length) {
            problems.push(
              `${where}.rows[${String(at)}] has more cells than columns`
            );
          }
        });
      }
    });
  });
  return problems;
}

/** Every page a block asks for a picture or facts from, in page order, each once. */
export function pagesNamedIn(input: PageInput): readonly string[] {
  const named: string[] = [];
  const add = (url: string | undefined) => {
    if (url !== undefined && !named.includes(url)) named.push(url);
  };
  for (const section of input.sections) {
    for (const block of section.blocks ?? []) {
      if (block.type === "image" || block.type === "pick") add(block.page_url);
      if (block.type === "cards") {
        for (const card of block.cards) add(card.page_url);
      }
      if (block.type === "comparison") {
        for (const option of block.options) add(option.page_url);
      }
    }
  }
  return named;
}
