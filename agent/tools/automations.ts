import { randomUUID } from "node:crypto";
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { formats } from "@core/ports/formats";
import { productionComposition } from "@compose/production";
import { checkSpec } from "@core/automations/condition";
import type { SpecRefusal } from "@core/automations/condition";
import {
  automationDays,
  automationLimits,
  automationSpecSchema,
} from "@core/automations/model";
import type { AutomationSpec, CommitStep } from "@core/automations/model";
import { nextCountdownAt, nextRunOf } from "@core/automations/timing";
import {
  asksText,
  looksText,
  momentShown,
  tellsText,
  whenText,
} from "@core/automations/words";
import { localInstant } from "@core/monitors/chase";
import { monitorLimits, monitorTargetSchema } from "@core/monitors/model";
import { placeLimits } from "@core/presence/geofence";
import { currencyOfCountry } from "@core/browser/market-search";
import { scanForCards } from "@core/safety/card-guard";
import { fillName } from "@core/turn/entry";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import {
  automationsOfConversation,
  claimAutomationNow,
  changeAutomation,
  createAutomation,
  pauseAutomationsOf,
  setAutomationStatus,
} from "@db/services/automations";
import type { Automation } from "@db/services/automations";
import { setErrandThread } from "@db/services/board";
import { recipeNamed } from "@db/services/code-recipes";
import { createErrand, errandOfSource } from "@db/services/errands";
import { createMonitor, listMonitors } from "@db/services/monitors";
import { readConversationForProactive } from "@db/services/proactive";
import { ensureScope } from "@db/services/scope";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { boardSoon } from "@agent/lib/messaging/board";
import { sendOwed } from "@agent/lib/messaging/delivery";
import { slotApproval } from "@agent/lib/messaging/taint";
import { auditLater, logFailure } from "@agent/lib/messaging/trace";
import { scheduleOwner } from "@agent/lib/schedules/tools";
import { holdsOrUnknown } from "@agent/lib/tool-scope";
import { latestPointOf } from "@agent/lib/presence/live";
import { resolveTurnRouting } from "@agent/lib/turn-routing";
import {
  refreshAutomationCard,
  refreshAutomationCardSoon,
} from "@agent/lib/automations/card";
import { chooseRecap, recapNow } from "@agent/lib/automations/recap";
import { runClaimed } from "@agent/lib/automations/run";
import { automationCopyOf } from "@agent/lib/automations/switch";
import { topicsOnIn } from "@agent/lib/topics/route";
import {
  draftOfCard,
  keepOfferFor,
  keyboardOn,
  keyboardRows,
  offerButtonsOf,
} from "@agent/lib/errands/offers";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const automationsCreateWords = toolWords("tool/automations-create");
const automationsUpdateWords = toolWords("tool/automations-update");
const remindAtPlaceWords = toolWords("tool/remind-at-place");
const weekRecapWords = toolWords("tool/week-recap");

/**
 * Automations built by talking (wave 8, 8B; decisions AT1 to AT14; bet 14, A-10): "every Friday at
 * 6 pm, check Delhi to Goa flights for the next weekend under ₹6,000; if there's one show me the
 * card; if I tap Book, take it to the step before payment and put it on my calendar". The model
 * writes it once, as typed fields, and code checks it before it is kept (`checkSpec`): the
 * condition is compiled to code, each commit step fits what it follows and asks on its own when its
 * time comes, and nothing scarce is ever booked. A countdown counts down to an opening and rings;
 * a place reminder goes when they leave or reach a place of theirs, or at a time that stands in.
 */

const clock = z
  .string()
  .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u, "HH:MM, 24-hour.");
/**
 * The same clock without its regex in the schema, for a field whose words already say "24-hour:
 * '18:00'" (at and fallbackAt): the check is the same, and the turn keeps the room (R3CX2).
 */
const saidClock = clock.meta({ pattern: undefined });
const isoDate = formats.isoDate();
const weekdays = z.array(z.number().int().min(0).max(6)).min(1).max(7);

/**
 * An automation's fields, bare: what each accepts. automations-update takes them "as
 * automations-create takes them", and create, which is offered whenever update is, explains each
 * once below, so a request carries those words once rather than twice (decision EQ93).
 */
const bareSpecFields = {
  days: weekdays.optional(),
  at: saidClock.optional(),
  placeName: z.string().trim().min(1).max(40).optional(),
  on: z.enum(["arrive", "leave"]).optional(),
  here: z.boolean().optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  radiusM: z.number().int().min(50).max(2000).optional(),
  fallbackAt: saidClock.optional(),
  read: z
    .enum(["none", "fare", "price", "page", "slot", "weather", "code"])
    .optional(),
  recipe: z.string().trim().min(1).max(60).optional(),
  figure: z.string().trim().min(1).max(64).optional(),
  value: z.number().optional(),
  origin: z
    .string()
    .regex(/^[A-Za-z]{3}$/u)
    .optional(),
  destination: z
    .string()
    .regex(/^[A-Za-z]{3}$/u)
    .optional(),
  fareDatesKind: z.enum(["next_weekend", "weekday", "dates"]).optional(),
  oneWay: z.boolean().optional(),
  weekday: z.number().int().min(0).max(6).optional(),
  weeks: z.number().int().min(1).max(4).optional(),
  fareDates: z.array(isoDate).min(1).max(4).optional(),
  returnOn: isoDate.optional(),
  adults: z.number().int().min(1).max(9).optional(),
  cabin: z.enum(["economy", "premium_economy", "business", "first"]).optional(),
  maxStops: z.number().int().min(0).max(2).optional(),
  url: z.url().max(2000).optional(),
  watchFor: z.string().trim().min(2).max(80).optional(),
  times: z.array(clock).max(8).optional(),
  fromTime: clock.optional(),
  untilTime: clock.optional(),
  date: isoDate.optional(),
  party: z.number().int().min(1).max(30).optional(),
  city: z.string().trim().min(2).max(60).optional(),
  condition: z
    .enum([
      "always",
      "under",
      "drop",
      "moved",
      "new",
      "appears",
      "disappears",
      "rain",
      "hotter",
      "colder",
      "above",
      "below",
    ])
    .optional(),
  belowMinor: z.number().int().positive().optional(),
  percent: z.number().min(0.1).max(90).optional(),
  phrase: z.string().trim().min(2).max(80).optional(),
  chance: z.number().int().min(1).max(100).optional(),
  celsius: z.number().min(-40).max(60).optional(),
  say: z.string().trim().min(1).max(160).optional(),
  commit: z
    .array(z.enum(["checkout", "flight", "book", "calendar"]))
    .max(3)
    .optional(),
  calendarTitle: z.string().trim().min(1).max(80).optional(),
  forDays: z.number().int().min(1).max(automationLimits.maxDays).optional(),
};

/** The same fields, as automations-create explains them. */
const specFields = {
  ...bareSpecFields,
  days: bareSpecFields.days.describe(automationsCreateWords.parameter("days")),
  at: bareSpecFields.at.describe(automationsCreateWords.parameter("at")),
  placeName: bareSpecFields.placeName.describe(
    automationsCreateWords.parameter("placeName")
  ),
  here: bareSpecFields.here.describe(automationsCreateWords.parameter("here")),
  fallbackAt: bareSpecFields.fallbackAt.describe(
    automationsCreateWords.parameter("fallbackAt")
  ),
  read: bareSpecFields.read.describe(automationsCreateWords.parameter("read")),
  recipe: bareSpecFields.recipe.describe(
    automationsCreateWords.parameter("recipe")
  ),
  figure: bareSpecFields.figure.describe(
    automationsCreateWords.parameter("figure")
  ),
  value: bareSpecFields.value.describe(
    automationsCreateWords.parameter("value")
  ),
  origin: bareSpecFields.origin.describe(
    automationsCreateWords.parameter("origin")
  ),
  fareDatesKind: bareSpecFields.fareDatesKind.describe(
    automationsCreateWords.parameter("fareDatesKind")
  ),
  url: bareSpecFields.url.describe(automationsCreateWords.parameter("url")),
  city: bareSpecFields.city.describe(automationsCreateWords.parameter("city")),
  condition: bareSpecFields.condition.describe(
    automationsCreateWords.parameter("condition")
  ),
  belowMinor: bareSpecFields.belowMinor.describe(
    automationsCreateWords.parameter("belowMinor")
  ),
  say: bareSpecFields.say.describe(automationsCreateWords.parameter("say")),
  commit: bareSpecFields.commit.describe(
    automationsCreateWords.parameter("commit")
  ),
};

const createInputSchema = z.object({
  kind: z
    .enum(["standing", "countdown"])
    .default("standing")
    .describe(automationsCreateWords.parameter("kind")),
  label: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .describe(automationsCreateWords.parameter("label")),
  ...specFields,
  what: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .optional()
    .describe(automationsCreateWords.parameter("what")),
  opensAt: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u)
    .optional()
    .describe(automationsCreateWords.parameter("opensAt")),
  link: z
    .url()
    .max(2000)
    .optional()
    .describe(automationsCreateWords.parameter("link")),
  alarmMinutes: z
    .array(z.number().int().min(1).max(10_080))
    .min(1)
    .max(4)
    .optional(),
});
type CreateInput = z.infer<typeof createInputSchema>;

const refusals: Readonly<
  Record<SpecRefusal | "no_place" | "no_recipe" | "bad", string>
> = {
  condition_for_read:
    "That condition can't be read off what it looks at: a figure needs a fare or a price, words need a page, rain needs the weather. Ask what they meant.",
  commit_for_read:
    "That step can't follow what it reads: a fare goes to flight, a product to checkout, a booking page to book, and the calendar needs a day. Set it without that step, or ask.",
  commit_twice: "A step is named twice. Name each step once.",
  scarce:
    "Scarce things (Tatkal, ticket sales, visa or appointment slots) are never booked by us. Offer a countdown instead: kind countdown, with when it opens and the official link, and say you'll ping them just before.",
  no_dates: "Every date it would read has gone by. Ask which dates they mean.",
  say_needed: "A place reminder needs what to remind them of: say.",
  use_reminder:
    "Something said at a time with nothing to read is a reminder: use schedules-create.",
  countdown_time:
    "The opening must be ahead of now and within 120 days. Ask when it opens.",
  site_held_back:
    "Nothing automated reads that site: its terms bar it (LinkedIn among them). Tell them in a line that you can't watch it, and that they can open it themselves.",
  code_trigger:
    "A recipe runs at a time on their days, never at a place. Ask what time and which days.",
  no_place:
    "There's no place to go by yet. Ask them to share their location while they're there (ask_location), then call again with here true.",
  no_recipe:
    "They have no recipe by that name (recipes-list). A recipe is kept from a code job that worked, after their yes: offer to run the job and keep it.",
  bad: "That can't be set as asked: check the times, dates, airports and figures.",
};

function notSet(message: string) {
  return { set: false, message };
}

async function zoneOf(conversationId: string, now: number) {
  const row = await readConversationForProactive(db, conversationId);
  return (row && personZone(row, now).zone) ?? "UTC";
}

/** Where a place is: what they gave, where they are now, or a place of theirs we hold by its name. */
async function placeOf(input: {
  readonly name: string;
  readonly here: boolean;
  readonly latitude?: number | undefined;
  readonly longitude?: number | undefined;
  readonly radiusM?: number | undefined;
  readonly conversationId: string;
  readonly userId: string;
  readonly now: number;
}) {
  const radiusM = input.radiusM ?? placeLimits.defaultRadiusM;
  if (input.latitude !== undefined && input.longitude !== undefined) {
    return {
      name: input.name,
      latitude: input.latitude,
      longitude: input.longitude,
      radiusM,
    };
  }
  if (input.here) {
    const point = await latestPointOf(input.userId, input.now);
    if (point) {
      return {
        name: input.name,
        latitude: point.latitude,
        longitude: point.longitude,
        radiusM,
      };
    }
  }
  // A place of theirs already set by this name: its point and its size, as they were.
  const wanted = input.name.trim().toLowerCase();
  const [watches, automations] = await Promise.all([
    listMonitors(db, scopeFor(input.userId)).catch(() => []),
    automationsOfConversation(db, {
      conversationId: input.conversationId,
    }).catch(() => []),
  ]);
  for (const watch of watches) {
    if (
      watch.target.kind === "place" &&
      watch.target.place.name.toLowerCase() === wanted
    ) {
      return watch.target.place;
    }
  }
  for (const automation of automations) {
    const spec = automation.spec;
    if (
      spec.kind === "standing" &&
      spec.trigger.kind === "place" &&
      spec.trigger.place.name.toLowerCase() === wanted
    ) {
      return spec.trigger.place;
    }
  }
  return undefined;
}

/** The scope a monitor of theirs is kept under, from the person's own id. */
function scopeFor(userId: string) {
  return accessScopeForUser(`better-auth:${userId}`);
}

/** A recipe of theirs as a code read names it: by its name, with the figure a condition compares. */
interface CodeRecipeRead {
  readonly id: string;
  readonly name: string;
  readonly figure?: string | undefined;
  readonly figureLabel?: string | undefined;
}

/**
 * Their recipe by the name they call it, in this conversation, and its figure by its name or their
 * word for it (HX83). Undefined where they have none by that name.
 */
async function codeRecipeRead(input: {
  readonly conversationId: string;
  readonly name: string | undefined;
  readonly figure: string | undefined;
}): Promise<CodeRecipeRead | undefined> {
  if (input.name === undefined) return undefined;
  const recipe = await recipeNamed(db, {
    conversationId: input.conversationId,
    name: input.name,
  }).catch(() => undefined);
  if (!recipe) return undefined;
  const wanted = input.figure?.trim().toLowerCase();
  const figure =
    wanted === undefined
      ? undefined
      : recipe.spec.figures.find(
          (each) =>
            each.name.toLowerCase() === wanted ||
            each.label.toLowerCase() === wanted
        );
  return {
    id: recipe.id,
    name: recipe.name,
    figure: figure?.name,
    figureLabel: figure?.label,
  };
}

/** The figure each condition is compared against, by its field in the spec. */
const figuresOf = {
  always: [],
  new: [],
  under: ["minor"],
  drop: ["percent"],
  moved: ["percent"],
  appears: ["phrase"],
  disappears: ["phrase"],
  rain: ["chance"],
  hotter: ["celsius"],
  colder: ["celsius"],
  above: ["value"],
  below: ["value"],
} as const satisfies Readonly<Record<string, readonly string[]>>;

/** The spec the fields describe, built here and checked by its schema. Undefined where it can't be. */
function specOf(
  input: CreateInput,
  place:
    | { name: string; latitude: number; longitude: number; radiusM: number }
    | undefined,
  zone: string,
  /** Google Flights shows fares in the market's own currency (RR8). */
  currency: string,
  /** For a code read: their recipe, found by its name, and the figure it compares (HX83). */
  recipe?: CodeRecipeRead
): AutomationSpec | undefined {
  if (input.kind === "countdown") {
    const opensAt =
      input.opensAt === undefined
        ? undefined
        : localInstant(input.opensAt, zone);
    const parsed = automationSpecSchema.safeParse({
      kind: "countdown",
      what: input.what ?? input.label,
      opensAt,
      link: input.link,
      alarms: input.alarmMinutes,
    });
    return parsed.success ? parsed.data : undefined;
  }
  const trigger =
    input.placeName !== undefined && place !== undefined
      ? {
          kind: "place",
          place,
          on: input.on ?? "leave",
          fallbackAt: input.fallbackAt,
          days: input.days,
        }
      : { kind: "schedule", days: input.days, at: input.at };
  const readKind = input.read ?? "none";
  const read =
    readKind === "fare"
      ? {
          kind: "fare",
          from: input.origin,
          to: input.destination,
          dates:
            input.fareDatesKind === "weekday"
              ? {
                  kind: "weekday",
                  weekday: input.weekday,
                  weeks: input.weeks ?? 2,
                }
              : input.fareDatesKind === "dates" || input.fareDates !== undefined
                ? {
                    kind: "dates",
                    dates: input.fareDates,
                    returnOn: input.returnOn,
                  }
                : {
                    kind: "next_weekend",
                    outDay: 5,
                    back: input.oneWay !== true,
                  },
          adults: input.adults ?? 1,
          cabin: input.cabin ?? "economy",
          maxStops: input.maxStops,
          currency,
        }
      : readKind === "price"
        ? { kind: "price", url: input.url }
        : readKind === "page"
          ? { kind: "page", url: input.url, watchFor: input.watchFor }
          : readKind === "slot"
            ? {
                kind: "slot",
                url: input.url,
                times: input.times ?? [],
                from: input.fromTime,
                until: input.untilTime,
                date: input.date,
                party: input.party,
              }
            : readKind === "weather"
              ? { kind: "weather", city: input.city }
              : readKind === "code"
                ? {
                    kind: "code",
                    recipe: recipe?.id,
                    name: recipe?.name,
                    figure: recipe?.figure,
                    figureLabel: recipe?.figureLabel,
                  }
                : { kind: "none" };
  const conditionKind =
    input.condition ?? (input.belowMinor !== undefined ? "under" : "always");
  const condition = {
    kind: conditionKind,
    minor: input.belowMinor,
    percent: input.percent,
    phrase: input.phrase ?? input.watchFor,
    chance: input.chance,
    celsius: input.celsius,
    value: input.value,
  };
  const commit = (input.commit ?? []).map((kind): CommitStep =>
    kind === "calendar" ? { kind, title: input.calendarTitle } : { kind }
  );
  const parsed = automationSpecSchema.safeParse({
    kind: "standing",
    trigger,
    read,
    condition: Object.fromEntries(
      Object.entries(condition).filter(([key, value]) => {
        if (value === undefined) return false;
        if (key === "kind") return true;
        const figures: readonly string[] = figuresOf[conditionKind];
        return figures.includes(key);
      })
    ),
    offer: { say: input.say },
    commit,
    once:
      input.placeName !== undefined &&
      (input.days === undefined || input.days.length === 0),
  });
  return parsed.success ? parsed.data : undefined;
}

/** The first run's moment, where they are. */
function firstRunAt(
  spec: AutomationSpec,
  zone: string,
  now: number,
  expiresAt: number
) {
  if (spec.kind === "countdown")
    return nextCountdownAt({ spec, rung: [], now })?.at;
  return nextRunOf({ spec, state: {}, zone, now, expiresAt });
}

/** What the card says it is, for the model to say back in one line. */
function describe(
  spec: AutomationSpec,
  plane: Parameters<typeof automationCopyOf>[0]
) {
  const copy = automationCopyOf(plane);
  if (spec.kind === "countdown") {
    return { what: spec.what, opens: new Date(spec.opensAt).toISOString() };
  }
  return {
    when: whenText(spec.trigger, copy),
    looksAt: looksText(spec.read, copy),
    tells: tellsText(spec, copy),
    asksFirst: asksText(spec.commit, copy),
  };
}

/** Opens its topic where the founders' trial is on and the chat has topics (BD5). */
async function openItsTopic(input: {
  readonly automation: Automation;
  readonly conversation: NonNullable<
    ReturnType<typeof turnAttributes>
  >["conversation"];
  readonly market: string;
  readonly subject: string;
}) {
  try {
    if (!(await topicsOnIn(input.market))) return;
    const port = productionComposition.stackFor(input.market).channel;
    const ctl = {
      market: input.market,
      signal: AbortSignal.timeout(10_000),
      correlationHash: input.subject,
    };
    const capabilities = await port.capabilities(input.conversation, ctl);
    if (capabilities.threads !== "native") return;
    const opened = await port.openThread?.(
      input.conversation,
      input.automation.label,
      ctl
    );
    if (opened?.threadId === undefined) return;
    await setErrandThread(db, {
      conversationId: input.automation.conversationId,
      sourceId: input.automation.id,
      threadId: opened.threadId,
      now: Date.now(),
    });
  } catch (cause) {
    logFailure("automation topic", cause);
  }
}

const createSlots = slotApproval<CreateInput>("automations-create", {
  ask: (input, notes) => `Okay to set up ${input.label}? ${notes}`.trim(),
  // It only ever tells them, in our own words, so it sets with no question unless something in it
  // is not theirs (the same as a watch or a reminder).
  reach: () => "back_to_them",
});

export const createAutomationTool = registeredTool("tool/automations-create", {
  inputSchema: createInputSchema,
  approval: { request: createSlots.request, prompt: createSlots.prompt },
  async execute(input, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn || turn.inGroup === true) {
      return notSet("Automations are set from their own chat, not a group.");
    }
    const routing = await resolveTurnRouting(context.session.auth);
    const now = Date.now();
    const row = await readConversationForProactive(db, turn.conversationId);
    if (!row) return notSet(refusals.bad);
    const zone = personZone(row, now).zone ?? "UTC";
    const place =
      input.placeName === undefined
        ? undefined
        : await placeOf({
            name: input.placeName,
            here: input.here === true,
            latitude: input.latitude,
            longitude: input.longitude,
            radiusM: input.radiusM,
            conversationId: turn.conversationId,
            userId: row.userId,
            now,
          });
    if (input.placeName !== undefined && place === undefined)
      return notSet(refusals.no_place);
    const recipe =
      input.read === "code"
        ? await codeRecipeRead({
            conversationId: turn.conversationId,
            name: input.recipe,
            figure: input.figure,
          })
        : undefined;
    if (input.read === "code" && recipe === undefined) {
      return notSet(refusals.no_recipe);
    }
    const spec = specOf(
      input,
      place,
      zone,
      currencyOfCountry(routing.market) ?? "USD",
      recipe
    );
    if (!spec) return notSet(refusals.bad);
    const { plane } = await productionComposition.source.effective();
    const checked = checkSpec({
      spec,
      label: input.label,
      zone,
      now,
      sites: plane.browser,
    });
    if (!checked.ok) return notSet(refusals[checked.why]);
    const expiresAt =
      checked.spec.kind === "countdown"
        ? checked.spec.opensAt + 2 * 60 * 60_000
        : now + automationDays(input.forDays) * 24 * 60 * 60_000;
    const label =
      scanForCards(input.label).scrubbed.slice(0, 120) || "Automation";
    const made = await createAutomation(db, {
      id: randomUUID(),
      conversationId: turn.conversationId,
      userId: row.userId,
      market: routing.market,
      channel: turn.channel,
      subjectHash: turn.subjectHash,
      label,
      spec: checked.spec,
      nextRunAt: firstRunAt(checked.spec, zone, now, expiresAt),
      expiresAt,
      now,
    });
    if (made.outcome === "full") {
      return notSet(
        `They already have ${String(automationLimits.perPerson)} automations, the most at once. Ask which one to delete first (automations-list).`
      );
    }
    const { automation } = made;
    const errand = await createErrand(db, {
      conversationId: turn.conversationId,
      userId: row.userId,
      market: routing.market,
      channel: turn.channel,
      subjectHash: turn.subjectHash,
      kind: "automation",
      sourceId: automation.id,
      label,
      now,
    }).catch((cause: unknown) => {
      logFailure("automation errand", cause);
      return undefined;
    });
    // Their own instruction is the consent for it, as for a watch or a reminder.
    auditLater({
      type: "consent.recorded",
      actor: { kind: "user" },
      subject: routing.correlationHash,
      market: routing.market,
      channel: routing.channel,
      target: { kind: "automation", id: automation.id },
      traceId: routing.traceId,
      reasonCode: "automation_requested",
    });
    await openItsTopic({
      automation,
      conversation: turn.conversation,
      market: routing.market,
      subject: turn.subjectHash,
    });
    await refreshAutomationCard(automation.id, { mayStart: true });
    boardSoon(turn.conversationId);
    const next = automation.nextRunAt?.getTime();
    return {
      set: true,
      id: automation.id,
      handle: errand?.handle ?? null,
      ...describe(checked.spec, plane),
      firstRun: next === undefined ? null : momentShown(next, zone),
      runsUntil: new Date(expiresAt).toISOString(),
      sayBack:
        "Its card is in the chat now, with Run now, Pause, Edit and Delete. In your reply, say in one line what it does and when it first runs. Don't repeat the card.",
    };
  },
});

export const listAutomationsTool = registeredTool("tool/automations-list", {
  inputSchema: z.object({}),
  async execute(_input, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn) return { automations: [] };
    const now = Date.now();
    const zone = await zoneOf(turn.conversationId, now);
    const { plane } = await productionComposition.source.effective();
    const all = await automationsOfConversation(db, {
      conversationId: turn.conversationId,
      liveOnly: true,
    });
    const handles = await Promise.all(
      all.map((automation) =>
        errandOfSource(db, {
          kind: "automation",
          sourceId: automation.id,
        }).catch(() => undefined)
      )
    );
    return {
      automations: all.map((automation, index) =>
        Object.assign(
          {
            id: automation.id,
            handle: handles[index]?.handle ?? null,
            label: automation.label,
            status: automation.status,
            next:
              automation.nextRunAt === null
                ? null
                : momentShown(automation.nextRunAt.getTime(), zone),
          },
          describe(automation.spec, plane)
        )
      ),
    };
  },
});

const updateInputSchema = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .optional()
    .describe(automationsUpdateWords.parameter("id")),
  all: z.boolean().optional().describe(automationsUpdateWords.parameter("all")),
  action: z.enum(["pause", "resume", "delete", "run_now", "edit"]),
  label: z.string().trim().min(1).max(120).optional(),
  ...bareSpecFields,
});
type UpdateInput = z.infer<typeof updateInputSchema>;

const actionWords = {
  delete:
    /\b(?:stop|cancel|end|delete|remove|forget|drop|clear|no longer|don't need|dont need|hatao|band)\b|हटा|बंद/iu,
  pause: /\b(?:pause|hold|mute|snooze|stop for now|roko)\b|रोक/iu,
  resume:
    /\b(?:resume|restart|start|unpause|continue|back on|again|chalu)\b|चालू/iu,
} as const;

/** A spec's fields as the tools write them, so an edit changes only what it names. */
function fieldsOf(automation: Automation): Partial<CreateInput> {
  const spec = automation.spec;
  if (spec.kind === "countdown") {
    return {
      kind: "countdown",
      label: automation.label,
      what: spec.what,
      link: spec.link,
      alarmMinutes: spec.alarms,
    };
  }
  const { trigger, read, condition } = spec;
  const base: Partial<CreateInput> = {
    kind: "standing",
    label: automation.label,
    say: spec.offer.say,
    commit: spec.commit.map((step) => step.kind),
    calendarTitle: spec.commit.find((step) => step.kind === "calendar")?.title,
    condition: condition.kind,
    belowMinor: condition.kind === "under" ? condition.minor : undefined,
    percent:
      condition.kind === "drop" || condition.kind === "moved"
        ? condition.percent
        : undefined,
    phrase:
      condition.kind === "appears" || condition.kind === "disappears"
        ? condition.phrase
        : undefined,
    chance: condition.kind === "rain" ? condition.chance : undefined,
    celsius:
      condition.kind === "hotter" || condition.kind === "colder"
        ? condition.celsius
        : undefined,
    value:
      condition.kind === "above" || condition.kind === "below"
        ? condition.value
        : undefined,
    read: read.kind,
  };
  const when: Partial<CreateInput> =
    trigger.kind === "schedule"
      ? { days: trigger.days, at: trigger.at }
      : {
          placeName: trigger.place.name,
          latitude: trigger.place.latitude,
          longitude: trigger.place.longitude,
          radiusM: trigger.place.radiusM,
          on: trigger.on,
          fallbackAt: trigger.fallbackAt,
          days: trigger.days,
        };
  const what: Partial<CreateInput> =
    read.kind === "fare"
      ? {
          origin: read.from,
          destination: read.to,
          fareDatesKind: read.dates.kind,
          oneWay:
            read.dates.kind === "next_weekend" ? !read.dates.back : undefined,
          weekday:
            read.dates.kind === "weekday" ? read.dates.weekday : undefined,
          weeks: read.dates.kind === "weekday" ? read.dates.weeks : undefined,
          fareDates: read.dates.kind === "dates" ? read.dates.dates : undefined,
          returnOn:
            read.dates.kind === "dates" ? read.dates.returnOn : undefined,
          adults: read.adults,
          cabin: read.cabin,
          maxStops: read.maxStops,
        }
      : read.kind === "price"
        ? { url: read.url }
        : read.kind === "page"
          ? { url: read.url, watchFor: read.watchFor }
          : read.kind === "slot"
            ? {
                url: read.url,
                times: read.times,
                fromTime: read.from,
                untilTime: read.until,
                date: read.date,
                party: read.party,
              }
            : read.kind === "weather"
              ? { city: read.city }
              : read.kind === "code"
                ? { recipe: read.name, figure: read.figure }
                : {};
  return { ...base, ...when, ...what };
}

/** What a [Run now] from words says, where they asked. */
async function answerHere(
  turn: NonNullable<ReturnType<typeof turnAttributes>>,
  callId: string | undefined
) {
  const { plane } = await productionComposition.source.effective();
  let sent = 0;
  return async (answer: {
    readonly key: string;
    readonly text: string;
    readonly offer?: Parameters<typeof draftOfCard>[0] | undefined;
    readonly errandId?: string | undefined;
  }) => {
    sent += 1;
    const kept =
      answer.offer === undefined
        ? undefined
        : await keepOfferFor({
            conversationId: turn.conversationId,
            draft: draftOfCard(answer.offer, {
              source: "automation",
              line: answer.text,
              errandId: answer.errandId,
            }),
            messageKey: answer.key,
          });
    const body = fillName(plane, answer.text);
    const outcome = await sendOwed({
      conversationId: turn.conversationId,
      conversation: turn.conversation,
      market: turn.market,
      subjectHash: turn.subjectHash,
      turnKey: turn.turnKey,
      key:
        answer.key ||
        `${turn.turnKey}:automation:${callId ?? "run"}:${String(sent)}`,
      body,
      bubbles: [body],
      // Its buttons only under the words they answer (LQC11).
      buttons: keyboardRows(
        kept
          ? offerButtonsOf(kept, {
              buttonPick: plane.copy.tasks.buttonPick,
              buttonYes: plane.copy.errands.buttonYes,
              buttonNo: plane.copy.errands.buttonNo,
            })
          : undefined,
        keyboardOn({ bubbles: [body], hints: [plane.copy.overflowHint] }).rides
      ),
    });
    return outcome === "landed";
  };
}

export const updateAutomationTool = registeredTool("tool/automations-update", {
  inputSchema: updateInputSchema,
  // A real id does not show who decided to end it, so pausing and deleting have to be their word.
  approval: slotApproval<UpdateInput>("automations-update", {
    ask: (input, notes) =>
      `Okay to ${input.action === "run_now" ? "run" : input.action} ${input.all === true ? "all your automations" : "that automation"}? ${notes}`.trim(),
    theirVerb: ({ action }) =>
      action === "delete" || action === "pause" || action === "resume"
        ? actionWords[action]
        : undefined,
    reach: () => "back_to_them",
  }),
  async execute(input, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn)
      return { done: false, message: "There's no chat of theirs here." };
    const now = Date.now();
    const zone = await zoneOf(turn.conversationId, now);
    const { plane } = await productionComposition.source.effective();
    const copy = automationCopyOf(plane);
    if (input.all === true && input.action === "pause") {
      const paused = await pauseAutomationsOf(db, {
        conversationId: turn.conversationId,
        now,
      });
      for (const { id } of paused) refreshAutomationCardSoon(id);
      boardSoon(turn.conversationId);
      return { done: true, paused: paused.map(({ label }) => label) };
    }
    const all = await automationsOfConversation(db, {
      conversationId: turn.conversationId,
      liveOnly: true,
    });
    const automation = all.find(
      (each) =>
        each.id === input.id ||
        each.id
          .replaceAll("-", "")
          .startsWith((input.id ?? "").replaceAll("-", ""))
    );
    if (!automation || input.id === undefined) {
      return {
        done: false,
        message:
          "That automation isn't running. List them first (automations-list).",
      };
    }
    switch (input.action) {
      case "pause":
      case "resume":
      case "delete": {
        const status =
          input.action === "pause"
            ? "paused"
            : input.action === "resume"
              ? "active"
              : "deleted";
        const nextRunAt =
          input.action === "resume" && automation.spec.kind === "standing"
            ? nextRunOf({
                spec: automation.spec,
                state: automation.state,
                zone,
                now,
                expiresAt: automation.expiresAt.getTime(),
              })
            : undefined;
        const changed = await setAutomationStatus(db, {
          id: automation.id,
          conversationId: turn.conversationId,
          status,
          from:
            input.action === "resume"
              ? ["paused"]
              : input.action === "pause"
                ? ["active"]
                : undefined,
          nextRunAt,
          now,
        });
        refreshAutomationCardSoon(automation.id);
        boardSoon(turn.conversationId);
        return changed
          ? { done: true, status, label: automation.label }
          : { done: false, message: `It's already ${automation.status}.` };
      }
      case "run_now": {
        const last = automation.state.ranNowAt;
        if (last !== undefined && now - last < automationLimits.runNowGapMs) {
          return { done: false, message: copy.ranNowTooSoon };
        }
        const claim = await claimAutomationNow(db, {
          id: automation.id,
          now,
          leaseMs: automationLimits.leaseMs,
          evenPaused: true,
        });
        if (!claim?.automation)
          return { done: false, message: copy.ranNowTooSoon };
        const outcome = await runClaimed({
          claim: {
            automation: {
              ...claim.automation,
              state: { ...claim.automation.state, ranNowAt: now },
            },
            token: claim.token,
          },
          trigger: "manual",
          now,
          answer: await answerHere(turn, context.callId),
        });
        return {
          done: true,
          outcome,
          note: "What it found is in the chat now. Say nothing more about it unless they ask.",
        };
      }
      default: {
        const { id: _id, all: _all, action: _action, ...changes } = input;
        // A parsed call holds only the fields it gave, so an edit changes only what it names.
        const merged = { ...fieldsOf(automation), ...changes };
        const parsed = createInputSchema.safeParse(merged);
        if (!parsed.success) return { done: false, message: refusals.bad };
        const spec = specOf(
          parsed.data,
          parsed.data.placeName === undefined ||
            parsed.data.latitude === undefined ||
            parsed.data.longitude === undefined
            ? undefined
            : {
                name: parsed.data.placeName,
                latitude: parsed.data.latitude,
                longitude: parsed.data.longitude,
                radiusM: parsed.data.radiusM ?? placeLimits.defaultRadiusM,
              },
          zone,
          currencyOfCountry(turn.market) ?? "USD",
          parsed.data.read === "code"
            ? await codeRecipeRead({
                conversationId: turn.conversationId,
                name: parsed.data.recipe,
                figure: parsed.data.figure,
              })
            : undefined
        );
        if (!spec) return { done: false, message: refusals.bad };
        const checked = checkSpec({
          spec,
          label: parsed.data.label,
          zone,
          now,
          sites: plane.browser,
        });
        if (!checked.ok) return { done: false, message: refusals[checked.why] };
        const changed = await changeAutomation(db, {
          id: automation.id,
          conversationId: turn.conversationId,
          label: input.label,
          spec: checked.spec,
          // A new condition starts from what the next run reads.
          state: {},
          nextRunAt: firstRunAt(
            checked.spec,
            zone,
            now,
            automation.expiresAt.getTime()
          ),
          now,
        });
        refreshAutomationCardSoon(automation.id);
        boardSoon(turn.conversationId);
        return changed
          ? {
              done: true,
              ...describe(checked.spec, plane),
              sayBack:
                "Its card shows the change. Say in one line what changed.",
            }
          : { done: false, message: "That automation isn't running." };
      }
    }
  },
});

const placeInputSchema = z.object({
  say: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .describe(remindAtPlaceWords.parameter("say")),
  placeName: z
    .string()
    .trim()
    .min(1)
    .max(40)
    .describe(remindAtPlaceWords.parameter("placeName")),
  on: z.enum(["arrive", "leave"]).describe(remindAtPlaceWords.parameter("on")),
  here: z.boolean().optional().describe(remindAtPlaceWords.parameter("here")),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  radiusM: z.number().int().min(50).max(2000).optional(),
  fallbackAt: clock
    .optional()
    .describe(remindAtPlaceWords.parameter("fallbackAt")),
  days: weekdays.optional().describe(remindAtPlaceWords.parameter("days")),
});
type PlaceInput = z.infer<typeof placeInputSchema>;

const placeSlots = slotApproval<PlaceInput>("remind-at-place", {
  ask: (input, notes) =>
    `Okay to remind you ${input.on === "leave" ? "when you leave" : "when you get to"} ${input.placeName}? ${notes}`.trim(),
  reach: () => "back_to_them",
});

export const remindAtPlaceTool = registeredTool("tool/remind-at-place", {
  inputSchema: placeInputSchema,
  approval: { request: placeSlots.request, prompt: placeSlots.prompt },
  async execute(input, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn || turn.inGroup === true) {
      return notSet("A place reminder is set from their own chat.");
    }
    const owner = scheduleOwner(context);
    const routing = await resolveTurnRouting(context.session.auth);
    const now = Date.now();
    const row = await readConversationForProactive(db, turn.conversationId);
    if (!row) return notSet(refusals.bad);
    const zone = personZone(row, now).zone ?? "UTC";
    const place = await placeOf({
      name: input.placeName,
      here: input.here === true,
      latitude: input.latitude,
      longitude: input.longitude,
      radiusM: input.radiusM,
      conversationId: turn.conversationId,
      userId: row.userId,
      now,
    });
    if (!place) return notSet(refusals.no_place);
    const parsed = monitorTargetSchema.safeParse({
      kind: "place",
      place,
      on: input.on,
      say: scanForCards(input.say).scrubbed,
      fallbackAt: input.fallbackAt,
      days: input.days,
    });
    if (!parsed.success || parsed.data.kind !== "place")
      return notSet(refusals.bad);
    const target = parsed.data;
    const id = randomUUID();
    await ensureScope(owner.scope);
    const repeats = input.days !== undefined && input.days.length > 0;
    const fallback =
      input.fallbackAt === undefined
        ? undefined
        : localInstant(
            `${new Intl.DateTimeFormat("en-CA", { timeZone: zone }).format(now)}T${input.fallbackAt}`,
            zone
          );
    const made = await createMonitor(db, {
      id,
      scope: owner.scope,
      market: routing.market,
      conversationChannel: owner.conversation.conversationChannel,
      conversationId: owner.conversation.conversationId,
      label: scanForCards(
        `${input.on === "leave" ? "Leaving" : "At"} ${input.placeName}: ${input.say}`
      ).scrubbed.slice(0, 120),
      target,
      state: {},
      host: undefined,
      everyMinutes: monitorLimits.fastestWithYesMinutes,
      fasterAgreed: true,
      atNight: false,
      afterHit: repeats ? "keep" : "stop",
      offer: "none",
      nextCheckAt: Math.min(
        now + placeLimits.lookEveryMs,
        fallback !== undefined && fallback > now
          ? fallback
          : Number.MAX_SAFE_INTEGER
      ),
      expiresAt: now + (repeats ? 90 : 7) * 24 * 60 * 60_000,
      now,
    });
    if (made.outcome === "full") {
      return notSet(
        `They already have ${String(monitorLimits.perPerson)} things being watched, the most at once. Ask which one to stop first (monitors-list).`
      );
    }
    auditLater({
      type: "consent.recorded",
      actor: { kind: "user" },
      subject: routing.correlationHash,
      market: routing.market,
      channel: routing.channel,
      target: { kind: "monitor", id },
      traceId: routing.traceId,
      reasonCode: "place_reminder_requested",
    });
    boardSoon(turn.conversationId);
    const sharing = await latestPointOf(row.userId, now);
    return {
      set: true,
      id,
      when:
        input.on === "leave"
          ? `when they leave ${input.placeName}`
          : `when they get to ${input.placeName}`,
      fallback: input.fallbackAt ?? null,
      sharingNow: sharing !== undefined,
      sayBack:
        sharing === undefined
          ? "Say in one line when it goes. It needs their live location to know when they leave or arrive, so say that sharing it live from the chat does that, and that the fallback time stands in if they don't."
          : "Say in one line when it goes.",
    };
  },
});

const recapInputSchema = z.object({
  weekly: z
    .enum(["on", "off"])
    .optional()
    .describe(weekRecapWords.parameter("weekly")),
});

export const weekRecapTool = registeredTool("tool/week-recap", {
  inputSchema: recapInputSchema,
  approval: slotApproval<z.infer<typeof recapInputSchema>>("week-recap", {
    ask: (_input, notes) => `Okay to send this week's recap? ${notes}`.trim(),
    reach: () => "back_to_them",
  }),
  async execute(input, context) {
    const turn = turnAttributes(context.session.auth);
    if (!turn || turn.inGroup === true) {
      return { sent: false, note: "The recap goes to their own chat only." };
    }
    const row = await readConversationForProactive(db, turn.conversationId);
    if (!row) return { sent: false, note: "There's no chat of theirs here." };
    if (input.weekly !== undefined) {
      await chooseRecap({
        conversationId: turn.conversationId,
        off: input.weekly === "off",
      });
      return {
        sent: false,
        weekly: input.weekly,
        note: `Say in one line that the Sunday card is ${input.weekly} from now.`,
      };
    }
    const card = await recapNow({
      conversationId: turn.conversationId,
      userId: row.userId,
      market: turn.market,
      channel: turn.channel,
      subjectHash: turn.subjectHash,
    });
    const outcome = await sendOwed({
      conversationId: turn.conversationId,
      conversation: turn.conversation,
      market: turn.market,
      subjectHash: turn.subjectHash,
      turnKey: turn.turnKey,
      key: `${turn.turnKey}:recap:${context.callId}`,
      body: card.text,
      bubbles: [card.text],
      buttons: card.buttons,
    });
    return outcome === "landed"
      ? {
          sent: true,
          note: "The recap card is in the chat now. Say nothing more about it.",
        }
      : { sent: false, note: "It didn't go. Say so in a few words." };
  },
});

export default defineDynamic(async (context) => {
  const turn = turnAttributes(context.session.auth);
  const any =
    turn === undefined
      ? true
      : await context.memo(["automations", context.turn?.id ?? null], () =>
          holdsOrUnknown(
            async () =>
              (
                await automationsOfConversation(db, {
                  conversationId: turn.conversationId,
                  liveOnly: true,
                })
              ).length > 0
          )
        );
  const always = {
    "automations-create": createAutomationTool,
    "automations-list": listAutomationsTool,
    "remind-at-place": remindAtPlaceTool,
    "week-recap": weekRecapTool,
  };
  return resolveModeTools(context, {
    interactive: any
      ? { ...always, "automations-update": updateAutomationTool }
      : always,
    "scheduled-report": {},
  });
});
