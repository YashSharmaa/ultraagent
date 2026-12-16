/**
 * Legal limits as data. One file in `config/regimes/` per regime, seeded from research, and
 * each obligation says where it comes from, when it was read and how it is met. These are
 * readings for counsel and not legal advice, so nothing here says a law is satisfied: it
 * says a named control exists, a document is published, or a person signed off.
 * See docs/architecture.md section 14.
 */
import { z } from "zod";
import { formats } from "../ports/formats";

export const regimeIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]*$/u);

const obligationIdSchema = z.string().regex(/^[a-z0-9][a-z0-9-]*$/u);

/** A control in the library, named as `area.what`. A test proves each one: see `controlSchema`. */
const controlIdSchema = z.string().regex(/^[a-z0-9_]+\.[a-z0-9_]+$/u);

/** The placeholder a market carries until someone has read its local law. */
export const unreviewedRegimeId = "local-law-unreviewed";

const regimeStatusSchema = z.enum(["in_force", "future", "proposed"]);

const obligationCategorySchema = z.enum([
  "age",
  "ai_transparency",
  "breach",
  "consent",
  "content_safety",
  "cross_border",
  "disclosure",
  "marketing",
  "record_keeping",
  "registration",
  "representative",
  "retention",
  "rights",
  "sector",
  "security",
]);

const confidenceSchema = z.enum(["high", "medium", "low"]);

/**
 * How an obligation is met. `automated` names a control a test proves, `document` a page
 * anyone can read, and `counsel` waits for a person's recorded sign-off. A sign-off can also
 * cover `unmet`, which is what the contract's "complete it or record a sign-off" means.
 * `supportedBy` is something real that helps and does not settle it, and `note` says why not.
 */
const meetingSchema = z.discriminatedUnion("how", [
  z.strictObject({ how: z.literal("automated"), control: controlIdSchema }),
  z.strictObject({ how: z.literal("document"), url: z.url() }),
  z.strictObject({
    how: z.literal("counsel"),
    supportedBy: controlIdSchema.optional(),
    note: z.string().min(1).optional(),
  }),
  z.strictObject({
    how: z.literal("unmet"),
    supportedBy: controlIdSchema.optional(),
    note: z.string().min(1).optional(),
  }),
]);

/**
 * A notification clock, as the seed states it. No amount means the law gives no number,
 * only words such as "as soon as practicable", and that is what gets shown.
 */
const clockSchema = z
  .strictObject({
    to: z.string().min(1),
    amount: z.number().int().positive().nullable(),
    unit: z.enum(["hours", "calendar_days", "business_days"]).nullable(),
    words: z.string().min(1),
    from: z.enum([
      "discovery",
      "assessment",
      "regulator_notice",
      "notice_to_people",
    ]),
  })
  .refine((clock) => (clock.amount === null) === (clock.unit === null), {
    message: "A clock has an amount and a unit, or neither.",
  });
export type NotificationClock = z.infer<typeof clockSchema>;

/**
 * How long a person's rights request has, as the seed states it, and it runs from the request.
 * No amount means the law gives no number, only words, and that is what gets shown. It is apart
 * from `clocks`, which a breach reads, so a rights timer can never read as an incident's.
 */
const requestClockSchema = z
  .strictObject({
    amount: z.number().int().positive().nullable(),
    unit: z.enum(["hours", "calendar_days", "business_days"]).nullable(),
    words: z.string().min(1),
  })
  .refine((clock) => (clock.amount === null) === (clock.unit === null), {
    message: "A clock has an amount and a unit, or neither.",
  });

const isoDateSchema = formats.isoDate();

const obligationSchema = z.strictObject({
  id: obligationIdSchema,
  category: obligationCategorySchema,
  summary: z.string().min(1),
  requirement: z.string().min(1),
  /** The seed's own words. `inForceFrom` and `clocks` are what code reads. */
  deadline: z.string().min(1).nullable(),
  kind: z.enum(["automatable", "document", "legal_action"]),
  suggestedControl: z.string().min(1).nullable(),
  blocksLive: z.boolean(),
  source: z.string().min(1),
  retrieved: isoDateSchema,
  confidence: confidenceSchema,
  needsCounsel: z.boolean(),
  /** Null means it binds already, or that its regime is only proposed. */
  inForceFrom: isoDateSchema.nullable(),
  /** Past this, what was read may no longer hold, so a control or a page stops counting. */
  reviewBy: isoDateSchema,
  met: meetingSchema,
  clocks: z.array(clockSchema).min(1).optional(),
  requestClock: requestClockSchema.optional(),
});
export type Obligation = z.infer<typeof obligationSchema>;

export const regimeSchema = z
  .strictObject({
    id: regimeIdSchema,
    name: z.string().min(1),
    jurisdictions: z.array(z.string().min(1)).min(1),
    subnational: z.array(z.string().min(1)),
    type: z.string().min(1),
    status: regimeStatusSchema,
    appliesWhen: z.string().min(1),
    applicabilityConfidence: confidenceSchema,
    effectiveDates: z.array(
      z.strictObject({
        what: z.string().min(1),
        date: isoDateSchema,
        source: z.string().min(1),
      })
    ),
    obligations: z.array(obligationSchema),
    retention: z.strictObject({
      minimum: z.string().nullable(),
      maximum: z.string().nullable(),
      notes: z.string(),
    }),
    penalties: z.string(),
    notes: z.string(),
  })
  .superRefine((regime, context) => {
    const seen = new Set<string>();
    regime.obligations.forEach((obligation, index) => {
      if (seen.has(obligation.id)) {
        context.addIssue({
          code: "custom",
          path: ["obligations", index, "id"],
          message: `Duplicate obligation "${obligation.id}".`,
        });
      }
      seen.add(obligation.id);
      // A proposed text binds nobody, so there is nothing for it to start on.
      if (regime.status === "proposed" && obligation.inForceFrom !== null) {
        context.addIssue({
          code: "custom",
          path: ["obligations", index, "inForceFrom"],
          message: "A proposed regime has no start date.",
        });
      }
    });
  });
export type Regime = z.infer<typeof regimeSchema>;

/**
 * A control a regime may name. What proves it is a test by name, and what runs it is an
 * export by name, so a control that stops existing fails `tests/compliance/controls.test.ts`.
 */
const controlSchema = z.strictObject({
  what: z.string().min(1),
  /** `path/to/file.ts#exportedSymbol` */
  runs: z
    .array(z.string().regex(/^[\w@./()[\]-]+\.tsx?#[A-Za-z_$][\w$]*$/u))
    .min(1),
  proofs: z
    .array(
      z.strictObject({
        file: z.string().regex(/\.test\.tsx?$/u),
        test: z.string().min(1),
      })
    )
    .min(1),
  limit: z.string().min(1).optional(),
});
export type ComplianceControl = z.infer<typeof controlSchema>;

export const controlLibrarySchema = z.record(controlIdSchema, controlSchema);

/** One row of the seed table: every ISO 3166-1 code, whether anything is planned there or not. */
export const countryRowSchema = z.strictObject({
  iso2: z.string().regex(/^[A-Z]{2}$/u),
  name: z.string().min(1),
  callingCodes: z.array(z.string().regex(/^\+\d+$/u)),
  region: z.string().min(1),
  openaiSupported: z.union([z.boolean(), z.literal("unknown")]),
  sanctioned: z.enum(["none", "partial", "comprehensive"]),
  recommendedStatus: z.enum(["beta", "waitlist", "hold", "deny"]),
  wave: z.number().int().positive().nullable(),
  regimes: z.array(regimeIdSchema).min(1),
  reason: z.string().min(1),
});
export type CountryRow = z.infer<typeof countryRowSchema>;

/** What the gate reads about a regime on every decision. The prose stays out of the plane. */
export const ladderRegimeSchema = z.strictObject({
  status: regimeStatusSchema,
  blocking: z.array(
    z.strictObject({
      id: obligationIdSchema,
      inForceFrom: isoDateSchema.nullable(),
      reviewBy: isoDateSchema,
      how: z.enum(["automated", "document", "counsel", "unmet"]),
    })
  ),
});
export type LadderRegime = z.infer<typeof ladderRegimeSchema>;

/** `regime/obligation`, which is how a sign-off and a person name an obligation. */
export function obligationKey(regimeId: string, obligationId: string) {
  return `${regimeId}/${obligationId}`;
}

/** The compact view of a regime, for the control plane. Only what can block a market. */
export function ladderRegime(regime: Regime): LadderRegime {
  return {
    status: regime.status,
    blocking: regime.obligations
      .filter((obligation) => obligation.blocksLive)
      .map(({ id, inForceFrom, reviewBy, met }) => ({
        id,
        inForceFrom,
        reviewBy,
        how: met.how,
      })),
  };
}
