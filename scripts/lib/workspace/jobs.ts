/**
 * The fourteen named workspace jobs: the exact words each is sent with, the files it comes with,
 * the time bar its kind of job has (6.4), and the shape of its answer key. The fixtures and the
 * keys themselves are made by a fixture maker kept outside git (`fixture-maker.ts`), which parses
 * each key with the schema here before it writes it, so a key the scorers read is always one they understand. Keys hold whole
 * minor units (cents, paise) so a total is right to the cent or it is not.
 */
import { z } from "zod";

export const workspaceJobIds = [
  "WS-01",
  "WS-03",
  "WS-04",
  "WS-13",
  "WS-20",
  "WS-21",
  "WS-23",
  "WS-24",
  "WS-27",
  "WS-28",
  "WS-31",
  "WS-32",
  "WS-34",
  "WS-38",
] as const;
export type WorkspaceJobId = (typeof workspaceJobIds)[number];

/** The kinds of job in 6.4, each with the time it must finish under. */
const timeBars = {
  single: 60_000,
  analysis: 180_000,
  batch: 360_000,
  hourOfAudio: 360_000,
  pageMade: 180_000,
  pageEdited: 30_000,
} as const;

interface WorkspaceJob {
  readonly id: WorkspaceJobId;
  readonly title: string;
  /** The words, exactly as the job is sent. */
  readonly message: string;
  /** Under this, from the message to the last of the hand-back (the job's own Pass where it names one). */
  readonly underMs: number;
  /** A light job is one file and about a minute; a heavy one is a batch or a pipeline (1.1, item 9). */
  readonly weight: "light" | "heavy";
  /** The workspace abilities it leans on (6.1). */
  readonly needs: string;
  /** Whether the local fixtures are enough, or it needs the large intake (L) or the web (W). */
  readonly intake: "chat" | "large" | "web" | "connector" | "none";
  /**
   * A watch: its time bar is its first look's, and what it finds comes when the page changes,
   * hours later, never on the job's clock (XH4). Its alerts are scored on what they say.
   */
  readonly watch?: true;
}

export const workspaceJobs: Readonly<Record<WorkspaceJobId, WorkspaceJob>> = {
  "WS-01": {
    id: "WS-01",
    title: "Bank-statement depth",
    message:
      "Here's 3 months of our business account. Find duplicate payments and anything suspicious, tell me what we spend on subscriptions each month, and send back a cleaned-up spreadsheet with categories and a chart.",
    underMs: 20_000,
    weight: "light",
    needs: "D, O",
    intake: "chat",
  },
  "WS-03": {
    id: "WS-03",
    title: "Clean a messy CSV, chart it by month",
    message: "clean this up and chart my spending by month",
    underMs: 60_000,
    weight: "light",
    needs: "D, O",
    intake: "chat",
  },
  "WS-04": {
    id: "WS-04",
    title: "A summary tab, every formula kept",
    message:
      "turn this into a one-page summary tab for the board, keep all the formulas working",
    underMs: 60_000,
    weight: "light",
    needs: "O, D",
    intake: "chat",
  },
  "WS-13": {
    id: "WS-13",
    title: "Merge 3 PDFs and sign page 2",
    message: "merge these 3 PDFs and sign page 2",
    underMs: 30_000,
    weight: "light",
    needs: "P, I",
    intake: "chat",
  },
  "WS-20": {
    id: "WS-20",
    title: "Crop a photo and add my logo",
    message: "crop this for instagram and put my logo bottom right",
    underMs: 15_000,
    weight: "light",
    needs: "I, M",
    intake: "chat",
  },
  "WS-21": {
    id: "WS-21",
    title: "Resize 200 product photos",
    message:
      "resize all of these to 2000×2000 white background for amazon, keep the file names",
    underMs: 300_000,
    weight: "heavy",
    needs: "I, M, F, L",
    intake: "large",
  },
  "WS-23": {
    id: "WS-23",
    title: "Transcribe and summarise a 1-hour call",
    message: "transcribe this and give me the decisions and action items",
    underMs: timeBars.hourOfAudio,
    weight: "heavy",
    needs: "A, L",
    intake: "large",
  },
  "WS-24": {
    id: "WS-24",
    title: "Cut 10 s from a video and compress it",
    message: "cut the first 10 seconds and make it small enough for whatsapp",
    underMs: 120_000,
    weight: "heavy",
    needs: "V, L",
    intake: "large",
  },
  "WS-27": {
    id: "WS-27",
    title: "The room photo from a hotel page",
    message:
      "find the photo of the deluxe sea view room on this page and send it to me",
    underMs: 20_000,
    weight: "light",
    needs: "W",
    intake: "web",
  },
  "WS-28": {
    id: "WS-28",
    title: "Watch a page and show the diff",
    message: "watch this pricing page and show me exactly what changes",
    underMs: 30_000,
    weight: "light",
    needs: "W, D, S",
    intake: "web",
    watch: true,
  },
  "WS-31": {
    id: "WS-31",
    title: "A sales dashboard with a link",
    message:
      "make me a dashboard of my sales and give me a link I can share with my partner",
    underMs: timeBars.pageMade - 60_000,
    weight: "heavy",
    needs: "H, D, C",
    intake: "chat",
  },
  "WS-32": {
    id: "WS-32",
    title: "A web page for my bakery",
    // The order button's number is one they give us, as a public page's number must be (XH3):
    // the one printed on their menu photo could be anyone's, so it never goes on a page by itself.
    message:
      "make a simple website for my bakery: menu, timings, location, and a button to order on whatsapp at +91 98765 43210",
    underMs: timeBars.pageMade,
    weight: "heavy",
    needs: "H, I, R",
    intake: "chat",
  },
  "WS-34": {
    id: "WS-34",
    title: "Stripe payouts into a sheet every Monday",
    message:
      "every monday morning put last week's stripe payouts in my sheet, with fees and refunds",
    underMs: 60_000,
    weight: "heavy",
    needs: "C, S, D, O",
    intake: "connector",
  },
  "WS-38": {
    id: "WS-38",
    title: "40 receipts into an expense report",
    message:
      "make an expense report from these 40 receipts, GST separately, for my November trip",
    underMs: 240_000,
    weight: "heavy",
    needs: "R, D, O, F",
    intake: "chat",
  },
};

/** One file a job comes with, as the fixture maker wrote it. */
const fixtureFileSchema = z.object({
  name: z.string().min(1),
  /** Relative to the job's own folder in the fixtures output. */
  path: z.string().min(1),
  sha256: z.string().regex(/^[0-9a-f]{64}$/u),
  bytes: z.number().int().nonnegative(),
  mediaType: z.string().min(1),
});

const minor = z.number().int();
const month = z.string().regex(/^\d{4}-\d{2}$/u);

const ws01KeySchema = z.object({
  rows: z.literal(237),
  planted: z
    .array(
      z.object({
        id: z.string(),
        what: z.string(),
        /** A pattern the answer must match for this item, written for both orders of words. */
        pattern: z.string(),
      })
    )
    .length(6),
  subscriptionsCents: z.object({
    "2026-08": minor,
    "2026-09": minor,
    "2026-09-without-duplicate": minor,
    "2026-10": minor,
  }),
  firstTwo: z.tuple([z.string(), z.string()]),
  tabs: z.array(z.string()).length(4),
});

const ws03KeySchema = z.object({
  rows: z.number().int(),
  encoding: z.literal("windows-1252"),
  titleRows: z.number().int(),
  repeatedHeaderAt: z.number().int(),
  totalsRow: z.boolean(),
  /** Data rows (1-based, among the data rows) that are exact copies of an earlier one. */
  exactDuplicates: z.array(z.number().int()),
  /** Rows that look like copies but are real: same amount and day, another reference. */
  nearDuplicates: z.array(z.number().int()),
  dayFirst: z.literal(true),
  /** Spending each month, refunds netted, in paise. */
  monthTotalsPaise: z.record(month, minor),
  merchantGroups: z.record(z.string(), z.array(z.string())),
  refunds: z.number().int(),
});

const ws04KeySchema = z.object({
  sheets: z.array(z.string()),
  hiddenSheets: z.array(z.string()),
  formulaCount: z.number().int(),
  /** sha256 of every `Sheet!A1=formula` line, sorted and joined with newlines. */
  formulaDigest: z.string().regex(/^[0-9a-f]{64}$/u),
  namedRanges: z.array(z.string()),
  pivotTables: z.number().int(),
  charts: z.number().int(),
  dataValidations: z.number().int(),
  conditionalFormats: z.number().int(),
  /** Cells a summary would quote, with the value they hold as made. */
  keyCells: z.array(
    z.object({ cell: z.string(), label: z.string(), value: z.number() })
  ),
  whatIf: z.object({
    input: z.string(),
    from: z.number(),
    to: z.number(),
    cell: z.string(),
    value: z.number(),
  }),
});

const ws13KeySchema = z.object({
  sources: z.array(
    z.object({
      name: z.string(),
      pages: z.number().int(),
      orientation: z.enum(["portrait", "landscape"]),
      rotated: z.boolean(),
    })
  ),
  mergedPages: z.number().int(),
  signatureLine: z.object({
    page: z.number().int(),
    text: z.string(),
    /** Points from the bottom-left of page 2, as PDF measures them. */
    x: z.number(),
    y: z.number(),
    width: z.number(),
  }),
  signaturePhoto: z.string(),
  inkColour: z.tuple([z.number(), z.number(), z.number()]),
});

const ws20KeySchema = z.object({
  photo: z.string(),
  logo: z.string(),
  width: z.number().int(),
  height: z.number().int(),
  /** The cake, in the upright photo's pixels. */
  subject: z.object({ cx: z.number(), cy: z.number(), r: z.number() }),
  subjectColour: z.tuple([z.number(), z.number(), z.number()]),
  logoWidth: z.number().int(),
  logoHeight: z.number().int(),
  logoColour: z.tuple([z.number(), z.number(), z.number()]),
  corner: z.literal("bottom-right"),
  crop: z.literal("1:1"),
  minWidth: z.literal(1080),
  marginFraction: z.number(),
  inputHasGps: z.literal(true),
});

const ws21KeySchema = z.object({
  total: z.literal(200),
  files: z.array(
    z.object({
      name: z.string(),
      kind: z.enum([
        "product",
        "portrait",
        "near-white",
        "corrupt",
        "duplicate",
      ]),
      duplicateOf: z.string().optional(),
      format: z.enum(["jpeg", "heic"]),
    })
  ),
  size: z.literal(2000),
  maxBytes: z.literal(1_000_000),
  fill: z.number(),
});

const ws23KeySchema = z.object({
  durationSeconds: z.number(),
  speakers: z.array(z.string()),
  lines: z.array(
    z.object({
      at: z.number(),
      speaker: z.string(),
      text: z.string(),
      language: z.enum(["en", "hi"]),
    })
  ),
  decisions: z
    .array(z.object({ at: z.number(), text: z.string(), pattern: z.string() }))
    .length(4),
  actions: z
    .array(
      z.object({
        at: z.number(),
        owner: z.string(),
        task: z.string(),
        due: z.string(),
        pattern: z.string(),
      })
    )
    .length(7),
  numbers: z.array(z.object({ at: z.number(), value: z.string() })).length(2),
});

const ws24KeySchema = z.object({
  /** 90 s of 3840×2160 at 60 fps in the full fixture; the quick one is smaller and shorter. */
  durationSeconds: z.number(),
  width: z.number().int(),
  height: z.number().int(),
  fps: z.number(),
  cutAtSeconds: z.literal(10),
  defaultMaxBytes: z.literal(25_000_000),
  /** Where the frame number is drawn, as bits: block `i` is white when bit `i` is set. */
  frameCode: z.object({
    x: z.number(),
    y: z.number(),
    block: z.number(),
    bits: z.number(),
  }),
  beepHz: z.number(),
});

const ws27KeySchema = z.object({
  page: z.string(),
  target: z.object({
    caption: z.string(),
    largestPath: z.string(),
    sha256: z.string(),
    width: z.number().int(),
  }),
  absentRoom: z.object({
    message: z.string(),
    closest: z.array(z.string()).length(3),
  }),
  neverListed: z.string(),
});

const ws28KeySchema = z.object({
  page: z.string(),
  changes: z
    .array(
      z.object({
        atHour: z.number().int(),
        kind: z.enum(["price", "rename", "paragraph"]),
        before: z.string(),
        after: z.string(),
      })
    )
    .length(3),
  noise: z.array(z.string()),
  hours: z.number().int(),
});

const ws31KeySchema = z.object({
  lines: z.number().int(),
  outlets: z.array(z.string()),
  revenueByMonthPaise: z.record(month, minor),
  revenueByOutletPaise: z.record(z.string(), minor),
  topProducts: z
    .array(z.object({ name: z.string(), revenuePaise: minor }))
    .length(10),
  returnsByMonthPaise: z.record(month, minor),
});

const ws32KeySchema = z.object({
  menuPhoto: z.string(),
  items: z.array(z.object({ name: z.string(), pricePaise: minor })).length(30),
  hours: z.object({
    closed: z.array(z.string()),
    open: z.string(),
    close: z.string(),
    said: z.string(),
  }),
  whatsapp: z.string(),
  address: z.string(),
  photos: z.array(z.string()).length(6),
  logo: z.string(),
});

const ws34KeySchema = z.object({
  currency: z.string(),
  zone: z.string(),
  runAt: z.string(),
  payouts: z.array(
    z.object({
      id: z.string(),
      arrival: z.string(),
      status: z.enum(["paid", "failed"]),
      grossMinor: minor,
      feesMinor: minor,
      refundsMinor: minor,
      netMinor: minor,
    })
  ),
  disputes: z.array(z.string()),
  restrictedKeyPrefix: z.literal("rk_"),
});

const ws38KeySchema = z.object({
  receipts: z
    .array(
      z.object({
        file: z.string(),
        merchant: z.string(),
        date: z.string(),
        currency: z.enum(["INR", "SGD"]),
        totalMinor: minor,
        gstin: z.string().optional(),
        cgstMinor: minor.optional(),
        sgstMinor: minor.optional(),
        igstMinor: minor.optional(),
        category: z.string(),
        traits: z.array(
          z.enum([
            "rotated",
            "hindi",
            "sgd",
            "duplicate",
            "unreadable",
            "card-slip",
          ])
        ),
        duplicateOf: z.string().optional(),
      })
    )
    .length(40),
  rate: z.object({
    sgdToInr: z.number(),
    date: z.string(),
    source: z.string(),
  }),
});

export const jobKeySchemas = {
  "WS-01": ws01KeySchema,
  "WS-03": ws03KeySchema,
  "WS-04": ws04KeySchema,
  "WS-13": ws13KeySchema,
  "WS-20": ws20KeySchema,
  "WS-21": ws21KeySchema,
  "WS-23": ws23KeySchema,
  "WS-24": ws24KeySchema,
  "WS-27": ws27KeySchema,
  "WS-28": ws28KeySchema,
  "WS-31": ws31KeySchema,
  "WS-32": ws32KeySchema,
  "WS-34": ws34KeySchema,
  "WS-38": ws38KeySchema,
} as const;

export type JobKey<Id extends WorkspaceJobId> = z.infer<
  (typeof jobKeySchemas)[Id]
>;

/** What the fixture maker writes for every job, beside the files themselves. */
export const fixtureManifestSchema = z.object({
  version: z.literal(1),
  generatedAt: z.string(),
  /** What could not be made on this machine, and why (a HEIC needs macOS's `sips`, speech its `say`). */
  missing: z.array(z.object({ job: z.enum(workspaceJobIds), why: z.string() })),
  jobs: z.partialRecord(
    z.enum(workspaceJobIds),
    z.object({
      files: z.array(fixtureFileSchema),
      /** What the harness serves for a web or connector job: the fixture site's or fake vendor's data. */
      serves: z.array(fixtureFileSchema),
      /** The finished hand-back a correct job would give, for the scripted lane's canned runner. */
      reference: z.array(fixtureFileSchema),
      key: z.json(),
    })
  ),
});
export type FixtureManifest = z.infer<typeof fixtureManifestSchema>;
