/**
 * The after-sale desk (field round 2, C3; decisions AST1 to AST10): what the chat tools do with an
 * order the person bought anywhere. It follows an order from the store's own mail in their own
 * connected mailbox, keeping only the order's facts (`order-mail.ts`); tracks it through the
 * courier chain; cancels it before it ships and starts a return within the window, each only with
 * their yes to a question this file built, which for a return always names the window and any fee;
 * and chases a refund until it lands, when the chase stops. Nothing is called done without the
 * store's or courier's own proof (`proof.ts`). Every look is paced by where the order stands, and
 * bounded by the pacing the composition hands in. Pure apart from the world it is given.
 */
import type { RegistryView } from "../../control-plane/registry/snapshot";
import type { DecideAnswer, DecideQuestion } from "../../ports/llm";
import type { MailMessage, MailMessageSummary } from "../../ports/mail";
import type { RefundResult } from "../../ports/mandate-payments";
import type { Ctl } from "../../ports/common";
import type {
  ParcelQuery,
  ParcelReading,
  ParcelStage,
} from "../../ports/parcels";
import { PortError } from "../../ports/common";
import type {
  StoreAccess,
  StoreActionResult,
  StoreOrdersPort,
} from "../../ports/store-orders";
import {
  cancelQuestion,
  cancelTerms,
  foldOrder,
  moneyText,
  receiptOf,
  refundChase,
  returnQuestion,
  returnTerms,
  trackingUpdate,
} from "./follow-ups";
import type { OrderRecord, ReturnTerms } from "./follow-ups";
import {
  orderMailQuestions,
  orderMailSearch,
  orderMailState,
  readOrderMail,
  settleKind,
} from "./order-mail";
import type { OrderMailFacts } from "./order-mail";
import { proves } from "./proof";
import type { Evidence, ProofVerdict } from "./proof";
import {
  orderPageOf,
  returnPageOf,
  sameStatusHost,
  sameStore,
  storeById,
} from "./stores";

/** What a followed order's next look is for. */
export type LookFor = "track" | "refund";

/** One followed order as the book keeps it: the record, and where its looks stand. */
export interface FollowedOrder {
  readonly record: OrderRecord;
  /** The courier's stage at the last look, for an update only when it moves. */
  readonly parcelStage?: ParcelStage | undefined;
  /** The courier's estimate at the last look, YYYY-MM-DD. */
  readonly estimate?: string | undefined;
  /** ISO 8601. None: nothing more to look at. */
  readonly nextLookAt?: string | undefined;
  readonly lookFor?: LookFor | undefined;
  /** YYYY-MM-DD, where the mail stated a warranty's length. */
  readonly warrantyUntil?: string | undefined;
  /** A cancel or return was sent and its answer lost: never sent again before a read back. */
  readonly unclear?: "cancel" | "return" | undefined;
}

/** One person's followed orders. The composition binds it to them. */
export interface FollowedOrdersBook {
  find(store: string, orderId: string): Promise<FollowedOrder | undefined>;
  /** Their orders whose look is due by this instant, oldest first, at most `most`. */
  due(at: string, most: number): Promise<readonly FollowedOrder[]>;
  save(order: FollowedOrder): Promise<void>;
  /**
   * Marks a cancel or a return as on its way before anything is sent, in one step that only one
   * caller wins: false when one is already on its way, so one yes never reaches the store twice
   * (field round 2's verify, F2Y5). A save without `unclear` lets it go again.
   */
  claim(store: string, orderId: string, act: AfterSaleAct): Promise<boolean>;
}

/** How the looks pace themselves (`followedOrders` in `config/settings.ts`). */
export interface LookPacing {
  readonly mailsPerFollow: number;
  readonly lookFloorMinutes: number;
  readonly lookCeilingMinutes: number;
}

/** Their own connected mailbox, through the existing mail port, bound to their access. */
export interface OrderMailbox {
  search(text: string, most: number): Promise<readonly MailMessageSummary[]>;
  read(summary: MailMessageSummary): Promise<MailMessage | undefined>;
}

export interface AfterSaleWorld {
  readonly book: FollowedOrdersBook;
  /** Absent: no mailbox is connected, so nothing can be followed from mail. */
  readonly mailbox?: OrderMailbox | undefined;
  /**
   * One typed question over one mail's subject and first words, worded by the registry's view the
   * world reads (decision PRG70). May reject or be late, as it does where the view cannot be read.
   */
  readonly decide: (
    questions: (prompts: RegistryView) => readonly DecideQuestion[],
    state: Readonly<Record<string, string>>
  ) => Promise<readonly DecideAnswer[]>;
  readonly parcels: {
    track(query: ParcelQuery, ctl: Ctl): Promise<ParcelReading>;
  };
  /** The store interfaces this market may use, built with their keys. */
  readonly storeOrders: readonly StoreOrdersPort[];
  /** The person's own grant at a store, when they connected one. */
  readonly storeAccess: (store: string) => Promise<StoreAccess | undefined>;
  /** A refund on our own rail for an order paid through us, where there is one (PU-12). */
  readonly railRefund?:
    | ((order: OrderRecord) => Promise<RefundResult | undefined>)
    | undefined;
  readonly ctl: Ctl;
  readonly now: () => number;
  readonly pacing: LookPacing;
}

const minuteMs = 60_000;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The facts a followed order keeps, by name: what the person is told is kept. */
export const keptFacts = [
  "store",
  "order id",
  "stage",
  "items",
  "total",
  "courier and tracking number",
  "dates",
  "return window and fee as stated",
  "refund amount",
  "the ids of the mails they came from",
] as const;

// Pacing ---------------------------------------------------------------------

/** How long until a parcel at this stage is looked at again, or none once it has arrived. */
const trackMinutes = (order: FollowedOrder) =>
  order.parcelStage === undefined
    ? 12 * 60
    : trackingUpdate(
        order.record,
        { stage: order.parcelStage, estimate: order.estimate },
        {
          carrier: order.record.carrier ?? "usps",
          trackingNumber: order.record.trackingNumber ?? "",
          stage: order.parcelStage,
          events: [],
          source: "pacing",
          estimatedDelivery: order.estimate,
        }
      ).nextLookMinutes;

/**
 * The next look for an order, paced by where it stands: a refund owed is chased on its due day and
 * every few days after; a parcel on its way is looked at by its stage; a refund that landed, or an
 * order with nothing moving, has no next look, so the schedule stops by itself.
 */
export function paced(
  order: FollowedOrder,
  now: number,
  pacing: LookPacing
): FollowedOrder {
  const clamp = (minutes: number) =>
    new Date(
      now +
        Math.min(
          Math.max(minutes, pacing.lookFloorMinutes),
          pacing.lookCeilingMinutes
        ) *
          minuteMs
    ).toISOString();
  const chase = refundChase(order.record, dayOf(now));
  const { record } = order;
  if (chase.state === "waiting" || chase.state === "late") {
    const minutes =
      (Date.parse(`${chase.nextLook}T09:00:00Z`) - now) / minuteMs;
    return { ...order, lookFor: "refund", nextLookAt: clamp(minutes) };
  }
  const onItsWay =
    record.stage === "placed" ||
    record.stage === "shipped" ||
    record.stage === "out_for_delivery";
  if (chase.state === "not_owed" && onItsWay && record.trackingNumber) {
    const minutes = trackMinutes(order);
    if (minutes !== undefined) {
      return { ...order, lookFor: "track", nextLookAt: clamp(minutes) };
    }
  }
  return { ...order, lookFor: undefined, nextLookAt: undefined };
}

// Follow -----------------------------------------------------------------------

/** What chat is told about one followed order: facts only, and where they came from. */
export function orderSummary(order: FollowedOrder) {
  const { record } = order;
  const store = storeById(record.store);
  return {
    store: record.store,
    storeName: store?.name ?? record.store,
    orderId: record.orderId,
    stage: record.stage,
    item: record.items?.[0],
    total: record.total === undefined ? undefined : moneyText(record.total),
    tracking:
      record.trackingNumber === undefined
        ? undefined
        : { carrier: record.carrier, number: record.trackingNumber },
    returnBy: record.returnBy,
    refunded:
      record.refunded === undefined ? undefined : moneyText(record.refunded),
    warrantyUntil: order.warrantyUntil,
    nextLookAt: order.nextLookAt,
    lookFor: order.lookFor,
    /** The proof: the store's own mails these facts came from. */
    fromMails: record.mailIds,
  };
}

async function settled(
  world: AfterSaleWorld,
  facts: OrderMailFacts,
  mail: MailMessage
): Promise<OrderMailFacts> {
  if (facts.kindByWords === "unknown") return facts;
  try {
    return settleKind(
      facts,
      await world.decide(orderMailQuestions, orderMailState(mail))
    );
  } catch {
    // A late or failed answer leaves the kind unknown, which moves nothing (fail closed).
    return facts;
  }
}

export type FollowResult =
  | { readonly followed: false; readonly why: "no_mailbox" | "no_order_mail" }
  | {
      readonly followed: true;
      readonly orders: readonly ReturnType<typeof orderSummary>[];
      /** Every mail's facts, by order, for the proof of what follows. */
      readonly facts: readonly OrderMailFacts[];
    };

/**
 * Follow their orders from the store's own mail: one store, one order, or every store's recent
 * order mail. Each mail is read for its facts only, its kind settled by the words and the typed
 * question together, and folded into the order the book already holds.
 */
export async function followFromMail(
  world: AfterSaleWorld,
  ask: { readonly store?: string | undefined; readonly orderId?: string }
): Promise<FollowResult> {
  if (!world.mailbox) return { followed: false, why: "no_mailbox" };
  const profile = ask.store === undefined ? undefined : storeById(ask.store);
  const text = `${orderMailSearch(profile)}${ask.orderId === undefined ? "" : ` "${ask.orderId.replaceAll('"', "")}"`}`;
  const found = await world.mailbox.search(text, world.pacing.mailsPerFollow);
  const facts: OrderMailFacts[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One mail at a time, through their own mailbox. */
  for (const summary of found.slice(0, world.pacing.mailsPerFollow)) {
    const mail = await world.mailbox.read(summary);
    if (!mail) continue;
    const read = readOrderMail(mail);
    if ("none" in read) continue;
    // A store asked by its id takes every one of its keys; one Shopify shop asked by its own key
    // takes that shop's mail alone (cold audit 103).
    if (
      profile &&
      read.store !== ask.store &&
      (ask.store !== profile.id || storeById(read.store) !== profile)
    )
      continue;
    if (ask.orderId !== undefined && read.orderId !== ask.orderId) continue;
    facts.push(await settled(world, read, mail));
  }
  if (facts.length === 0) return { followed: false, why: "no_order_mail" };
  const keys = [
    ...new Set(facts.map((each) => `${each.store}\n${each.orderId}`)),
  ];
  const orders: FollowedOrder[] = [];
  for (const key of keys) {
    const [store = "", orderId = ""] = key.split("\n");
    const own = facts.filter(
      (each) => each.store === store && each.orderId === orderId
    );
    const before =
      (await world.book.find(store, orderId)) ??
      (await keptBeforeShopKeys(world, store, orderId, own));
    const record = foldOrder(own, before?.record);
    if (!record) continue;
    const receipt = receiptOf(record);
    const order = paced(
      { ...before, record, warrantyUntil: receipt.warrantyUntil },
      world.now(),
      world.pacing
    );
    await world.book.save(order);
    orders.push(order);
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { followed: true, orders: orders.map(orderSummary), facts };
}

/**
 * An order kept as "shopify" before keys named the shop (cold audit 103, A2D6): it goes on taking
 * its own shop's mail under its old key, so no order is kept twice. Another shop's #1001 is not it.
 */
async function keptBeforeShopKeys(
  world: AfterSaleWorld,
  store: string,
  orderId: string,
  facts: readonly OrderMailFacts[]
) {
  if (store === "shopify" || !sameStore("shopify", store)) return undefined;
  const kept = await world.book.find("shopify", orderId);
  const page = facts.find((each) => each.statusPage !== undefined)?.statusPage;
  return kept?.record.statusPage !== undefined &&
    page !== undefined &&
    sameStatusHost(kept.record.statusPage, page)
    ? kept
    : undefined;
}

// Track ------------------------------------------------------------------------

const notFollowed = {
  done: false,
  why: "not_followed",
  say: "I'm not following that order yet. I can find it in their order mail first.",
} as const;

/** The stage a courier's reading moves an order to, forward only. */
function withParcel(record: OrderRecord, reading: ParcelReading, now: number) {
  if (
    record.stage !== "placed" &&
    record.stage !== "shipped" &&
    record.stage !== "out_for_delivery"
  ) {
    return record;
  }
  if (reading.stage === "delivered") {
    return {
      ...record,
      stage: "delivered" as const,
      deliveredAt:
        record.deliveredAt ?? reading.deliveredAt?.slice(0, 10) ?? dayOf(now),
    };
  }
  if (reading.stage === "out_for_delivery") {
    return { ...record, stage: "out_for_delivery" as const };
  }
  if (reading.stage === "in_transit" && record.stage === "placed") {
    return { ...record, stage: "shipped" as const };
  }
  return record;
}

/**
 * Where the parcel is, from the courier chain. `quiet` is a scheduled look: it says something only
 * when the stage or the estimate moved. Proven only by the courier's own reading of this parcel;
 * a link reads nothing, so it is handed over as a link.
 */
export async function trackOrder(
  world: AfterSaleWorld,
  ask: {
    readonly store: string;
    readonly orderId: string;
    readonly quiet?: boolean;
  }
) {
  const order = await world.book.find(ask.store, ask.orderId);
  if (!order) return notFollowed;
  const { record } = order;
  const store = storeById(record.store);
  if (record.trackingNumber === undefined || record.carrier === undefined) {
    return {
      done: false,
      why: "no_tracking",
      say: "Their order mail has no tracking number yet, so there's nothing to track.",
      link: store
        ? orderPageOf(store, record.country, record.orderId, record.statusPage)
        : undefined,
    } as const;
  }
  const reading = await world.parcels.track(
    { carrier: record.carrier, trackingNumber: record.trackingNumber },
    world.ctl
  );
  const verdict = proves("track", record, { kind: "parcel", reading });
  const update = trackingUpdate(
    record,
    ask.quiet === true
      ? { stage: order.parcelStage, estimate: order.estimate }
      : undefined,
    reading
  );
  const proven = verdict.proven === "done";
  const next = paced(
    {
      ...order,
      record: proven ? withParcel(record, reading, world.now()) : record,
      parcelStage: proven ? reading.stage : order.parcelStage,
      estimate: proven
        ? (reading.estimatedDelivery?.slice(0, 10) ?? order.estimate)
        : order.estimate,
    },
    world.now(),
    world.pacing
  );
  await world.book.save(next);
  return proven
    ? ({
        done: true,
        say: update.say,
        proof: verdict.proof,
        link: reading.link,
        stage: reading.stage,
        nextLookAt: next.nextLookAt,
      } as const)
    : ({
        done: false,
        why: verdict.proven === "no" ? verdict.why : "not_proven",
        say: "The courier has nothing to read on it from here, so here's its own tracking page.",
        link: reading.link,
        nextLookAt: next.nextLookAt,
      } as const);
}

// Cancel and return --------------------------------------------------------------

export type AfterSaleAct = "cancel" | "return";

/** A store interface's refusals that leave before any request does. */
const unsentCodes: ReadonlySet<string> = new Set([
  "store_orders.no_grant",
  "store_orders.missing_item",
]);

/** How a cancel or return would go: the store's own interface with their grant, or its page. */
async function routeOf(
  world: AfterSaleWorld,
  record: OrderRecord,
  act: AfterSaleAct
) {
  const port = world.storeOrders.find(
    (each) =>
      each.store === record.store &&
      (act === "cancel" ? each.abilities.cancel : each.abilities.startReturn)
  );
  if (!port) return { kind: "link" as const };
  const access = await world.storeAccess(record.store);
  return access === undefined
    ? { kind: "link" as const }
    : { kind: "api" as const, port, access };
}

function pageFor(record: OrderRecord, act: AfterSaleAct) {
  const store = storeById(record.store);
  if (!store) return undefined;
  return act === "return"
    ? returnPageOf(store, record.country, record.orderId, record.statusPage)
    : orderPageOf(store, record.country, record.orderId, record.statusPage);
}

export type TermsAnswer =
  | {
      readonly open: false;
      readonly why: string;
      readonly say: string;
      readonly link?: string | undefined;
    }
  | {
      /** Only their own tap on the store's page can do it: nothing here needs a yes. */
      readonly open: true;
      readonly route: "link";
      readonly link: string | undefined;
      readonly window?: ReturnTerms | undefined;
      readonly say: string;
    }
  | {
      readonly open: true;
      readonly route: "api";
      /** The exact question their yes is bound to. The tool asks it, word for word. */
      readonly question: string;
      readonly window?: ReturnTerms | undefined;
    };

const closedWords = {
  shipped:
    "It has shipped, so it can't be cancelled now; a return is the way once it arrives.",
  already_closed: "It's already cancelled or refunded.",
  unknown_store: "I don't know that store's own terms, so here's its page.",
  closed: "The return window has closed.",
  not_delivered:
    "It hasn't been delivered yet, so a return can't start; a cancel might, before it ships.",
  already_started: "A return or cancel is already under way for it.",
} as const;

/**
 * The terms for a cancel or a return, read before any yes: whether it is open, the route, and the
 * question. A return's question always names the window and any fee (`returnQuestion`).
 */
export async function afterSaleTerms(
  world: AfterSaleWorld,
  ask: {
    readonly store: string;
    readonly orderId: string;
    readonly act: AfterSaleAct;
    readonly reason: string;
  }
): Promise<TermsAnswer> {
  const order = await world.book.find(ask.store, ask.orderId);
  if (!order)
    return { open: false, why: notFollowed.why, say: notFollowed.say };
  const { record } = order;
  const store = storeById(record.store);
  const link = pageFor(record, ask.act);
  if (!store) {
    return {
      open: false,
      why: "unknown_store",
      say: closedWords.unknown_store,
      link,
    };
  }
  const today = dayOf(world.now());
  const window = ask.act === "return" ? returnTerms(record, today) : undefined;
  if (ask.act === "cancel") {
    const terms = cancelTerms(record);
    if (!terms.open) {
      return { open: false, why: terms.why, say: closedWords[terms.why], link };
    }
    const route = await routeOf(world, record, "cancel");
    if (route.kind === "link") {
      return {
        open: true,
        route: "link",
        link,
        say: `${store.name} takes a cancel on its own page, in their own account: ${cancelQuestion(record, store, terms).split("\n").slice(1).join("; ")}.`,
      };
    }
    return {
      open: true,
      route: "api",
      question: cancelQuestion(record, store, terms),
    };
  }
  if (window === undefined || !window.open) {
    const why = window?.why ?? "closed";
    return { open: false, why, say: closedWords[why], link };
  }
  const question = returnQuestion(record, store, window, ask.reason);
  const route = await routeOf(world, record, "return");
  if (route.kind === "link") {
    return {
      open: true,
      route: "link",
      link,
      window,
      say: question.split("\n").slice(1, 3).join("; "),
    };
  }
  return { open: true, route: "api", question, window };
}

export type ActResult =
  | {
      readonly done: false;
      /** Nothing was sent to the store. */
      readonly sent: false;
      readonly why: string;
      readonly say: string;
      readonly question?: string | undefined;
      readonly link?: string | undefined;
    }
  | {
      readonly done: boolean;
      readonly sent: true;
      readonly requested: boolean;
      readonly proof?: string | undefined;
      readonly why?: string | undefined;
      readonly say: string;
    };

/**
 * Cancel or start a return, with their yes. `yes` is the question they said yes to, word for word:
 * the terms are read again here, and any change (a new day, a fee, a stage) sends nothing and asks
 * again with what is true now. Done only on the store's own id for it.
 */
export async function actOnOrder(
  world: AfterSaleWorld,
  ask: {
    readonly store: string;
    readonly orderId: string;
    readonly act: AfterSaleAct;
    readonly reason: string;
    readonly yes: string;
    readonly idempotencyKey: string;
  }
): Promise<ActResult> {
  const terms = await afterSaleTerms(world, ask);
  if (!terms.open) {
    return {
      done: false,
      sent: false,
      why: terms.why,
      say: terms.say,
      link: terms.link,
    };
  }
  if (terms.route === "link") {
    return {
      done: false,
      sent: false,
      why: "own_page",
      say: terms.say,
      link: terms.link,
    };
  }
  if (terms.question !== ask.yes.trim()) {
    return {
      done: false,
      sent: false,
      why: "terms_changed",
      say: "The terms changed since they were asked, so nothing was sent. Ask again with this.",
      question: terms.question,
    };
  }
  const order = await world.book.find(ask.store, ask.orderId);
  const route = order ? await routeOf(world, order.record, ask.act) : undefined;
  if (!order || route?.kind !== "api") {
    return {
      done: false,
      sent: false,
      why: "own_page",
      say: "Nothing was sent.",
    };
  }
  const { record } = order;
  if (order.unclear === ask.act) {
    // Read the order back from their mail before anything is sent again (the driver's rule).
    await followFromMail(world, ask).catch(() => undefined);
    const now = (await world.book.find(ask.store, ask.orderId)) ?? order;
    await world.book.save({ ...now, unclear: undefined });
    return {
      done: false,
      sent: false,
      why: "read_back",
      say:
        now.record.stage === record.stage
          ? "The last try had no answer and their mail shows nothing since, so nothing was sent now. Ask again to send it."
          : `Their mail now says the order is ${now.record.stage.replaceAll("_", " ")}, so nothing was sent again.`,
    };
  }
  // Claimed before it leaves, so the same yes run twice at once sends once (F2Y5).
  if (!(await world.book.claim(ask.store, ask.orderId, ask.act))) {
    return {
      done: false,
      sent: false,
      why: "already_started",
      say: "That is already on its way to the store, so nothing more was sent.",
    };
  }
  const request = {
    access: route.access,
    order: { orderId: record.orderId },
    reason: ask.reason,
    idempotencyKey: ask.idempotencyKey,
  };
  let result: StoreActionResult;
  try {
    result =
      ask.act === "cancel"
        ? await route.port.cancel(request, world.ctl)
        : await route.port.startReturn({ ...request, quantity: 1 }, world.ctl);
  } catch (cause) {
    // Refused before any request left (no grant, or ids the store needs): nothing was sent, and
    // the claim goes with it.
    if (cause instanceof PortError && unsentCodes.has(cause.code)) {
      await world.book.save({ ...order, unclear: undefined });
      return {
        done: false,
        sent: false,
        why: cause.code,
        say: "That has to be done on the store's own page, so nothing was sent.",
        link: pageFor(record, ask.act),
      };
    }
    // Sent, with no answer: never sent again before the order is read back.
    await world.book.save({ ...order, unclear: ask.act });
    return {
      done: false,
      sent: true,
      requested: false,
      why: "no_answer",
      say: "The store didn't answer, so I can't tell whether it went. I'll read the order back before anything is sent again.",
    };
  }
  const verdict = proves(ask.act, record, { kind: "store_api", result });
  const today = dayOf(world.now());
  const moved: OrderRecord =
    verdict.proven === "done"
      ? ask.act === "cancel"
        ? {
            ...record,
            stage: "cancelled",
            refundOwedSince: record.refundOwedSince ?? today,
          }
        : {
            ...record,
            stage: "return_started",
            returnId: result.storeRef ?? record.returnId,
            refundOwedSince: record.refundOwedSince ?? today,
          }
      : verdict.proven === "requested"
        ? {
            ...record,
            stage:
              ask.act === "cancel" ? "cancel_requested" : "return_requested",
          }
        : record;
  await world.book.save(
    paced({ ...order, record: moved }, world.now(), world.pacing)
  );
  const fee =
    ask.act === "return" &&
    result.fee !== undefined &&
    terms.window?.fee?.amountMinor !== result.fee.amountMinor
      ? ` The store now states a return fee of ${moneyText(result.fee)}, which wasn't in the question.`
      : "";
  return verdict.proven === "no"
    ? {
        done: false,
        sent: true,
        requested: false,
        why: verdict.why,
        say: `${storeById(record.store)?.name ?? "The store"} didn't take it: ${verdict.why}.`,
      }
    : {
        done: verdict.proven === "done",
        sent: true,
        requested: verdict.proven === "requested",
        proof: verdict.proof,
        say:
          verdict.proven === "done"
            ? `${ask.act === "cancel" ? "Cancelled" : "Return started"}, on the store's own word (${verdict.proof}). I'll chase the refund until it lands.${fee}`
            : `Sent; the seller still has to accept it (${verdict.proof}). I'll look again.${fee}`,
      };
}

// Refund chase -------------------------------------------------------------------

async function refundEvidence(
  world: AfterSaleWorld,
  record: OrderRecord,
  facts: readonly OrderMailFacts[]
): Promise<readonly Evidence[]> {
  const evidence: Evidence[] = facts
    .filter(
      (each) =>
        sameStore(record.store, each.store) &&
        sameStatusHost(record.statusPage, each.statusPage) &&
        each.orderId === record.orderId &&
        each.kind === "refund_issued"
    )
    .map((each) => ({ kind: "mail", facts: each }));
  const port = world.storeOrders.find(
    (each) => each.store === record.store && each.abilities.refund
  );
  const access = port ? await world.storeAccess(record.store) : undefined;
  if (port && access) {
    evidence.push({
      kind: "refund_api",
      reading: await port.refund(
        {
          access,
          order: { orderId: record.orderId },
          returnId: record.returnId,
        },
        world.ctl
      ),
    });
  }
  const rail = await world.railRefund?.(record);
  if (rail) evidence.push({ kind: "rail_refund", result: rail });
  return evidence;
}

/** The first evidence that proves the refund, with the amount and day it shows. */
function landedBy(
  record: OrderRecord,
  evidence: readonly Evidence[],
  today: string
) {
  for (const each of evidence) {
    const verdict: ProofVerdict = proves("refund", record, each);
    if (verdict.proven !== "done") continue;
    const amount =
      each.kind === "mail"
        ? each.facts.refundAmount
        : each.kind === "refund_api"
          ? each.reading.amount
          : each.kind === "rail_refund"
            ? {
                amountMinor: each.result.amount.amountMinor,
                currency: each.result.amount.currency,
              }
            : undefined;
    const on =
      each.kind === "mail"
        ? each.facts.sentAt?.slice(0, 10)
        : each.kind === "refund_api"
          ? each.reading.issuedAt?.slice(0, 10)
          : undefined;
    return { proof: verdict.proof, amount, on: on ?? today };
  }
  return undefined;
}

/**
 * Where a refund stands, chased: their mail again for the store's refund mail, the store's own
 * interface where they connected it, and our own rail. Proven, it lands and the chase stops (no
 * next look). Late, the chase counts and says so, with the next step.
 */
export async function chaseRefund(
  world: AfterSaleWorld,
  ask: {
    readonly store: string;
    readonly orderId: string;
    readonly quiet?: boolean;
  }
) {
  const first = await world.book.find(ask.store, ask.orderId);
  if (!first) return notFollowed;
  // Their mail first: a refund mail since the last look settles it.
  const followed = await followFromMail(world, ask).catch(() => undefined);
  const order = (await world.book.find(ask.store, ask.orderId)) ?? first;
  const facts = followed?.followed === true ? followed.facts : [];
  const today = dayOf(world.now());
  const landed = landedBy(
    order.record,
    await refundEvidence(world, order.record, facts),
    today
  );
  if (landed) {
    const record: OrderRecord = {
      ...order.record,
      stage: "refunded",
      refunded: order.record.refunded ?? landed.amount,
      refundedAt: order.record.refundedAt ?? landed.on,
    };
    await world.book.save(
      paced({ ...order, record }, world.now(), world.pacing)
    );
    return {
      done: true,
      state: "landed",
      proof: landed.proof,
      say: `The refund landed${record.refunded ? `: ${moneyText(record.refunded)}` : ""}, on the store's own word. I've stopped chasing it.`,
      nextLookAt: undefined,
    } as const;
  }
  const chase = refundChase(order.record, today);
  if (chase.state === "landed") {
    await world.book.save(paced(order, world.now(), world.pacing));
    return {
      done: true,
      state: "landed",
      proof: order.record.mailIds.at(-1),
      say: "The refund already landed.",
      nextLookAt: undefined,
    } as const;
  }
  if (chase.state === "not_owed") {
    return {
      done: false,
      state: "not_owed",
      say: "No refund is owed on it yet: nothing was cancelled or returned.",
      nextLookAt: undefined,
    } as const;
  }
  const record: OrderRecord =
    chase.state === "late"
      ? { ...order.record, chases: order.record.chases + 1 }
      : order.record;
  const next = paced({ ...order, record }, world.now(), world.pacing);
  await world.book.save(next);
  const store = storeById(order.record.store);
  return chase.state === "late"
    ? ({
        done: false,
        state: "late",
        step: chase.step,
        say: chase.say,
        // For a line nobody's turn asked for: the same facts with no offer in it (KA4).
        notice: `The refund for your ${store?.name ?? ""} order ${order.record.orderId} was due by ${chase.expectedBy} and I can't see it yet. ${chase.step === "escalate" ? `Next step: ${store?.escalation ?? "the store's help team"}.` : `Next step: ask ${store?.name ?? "the store"} about it.`} I'll keep looking.`,
        nextLookAt: next.nextLookAt,
      } as const)
    : ({
        done: false,
        state: "waiting",
        say:
          ask.quiet === true
            ? undefined
            : `The refund isn't due until ${chase.expectedBy}; I'll look then.`,
        nextLookAt: next.nextLookAt,
      } as const);
}

// Scheduled looks ----------------------------------------------------------------

/**
 * Every look that is due, one at a time: a parcel's, said only when it moved, and a refund's, said
 * when it landed or is late. What is returned is what to send them; the rest stays quiet.
 */
export async function lookDue(world: AfterSaleWorld, most: number) {
  const due = await world.book.due(new Date(world.now()).toISOString(), most);
  const say: string[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One order at a time, each its own calls. */
  for (const order of due) {
    const ask = {
      store: order.record.store,
      orderId: order.record.orderId,
      quiet: true,
    };
    try {
      if (order.lookFor === "refund") {
        const chased = await chaseRefund(world, ask);
        const line = "notice" in chased ? chased.notice : chased.say;
        if (line !== undefined) say.push(line);
      } else {
        // A parcel's look says something only on the courier's own reading, when it moved.
        const tracked = await trackOrder(world, ask);
        if (tracked.done && tracked.say !== undefined) say.push(tracked.say);
      }
    } catch {
      // A look that failed is tried again at the floor, never dropped.
      await world.book.save({
        ...order,
        nextLookAt: new Date(
          world.now() + world.pacing.lookFloorMinutes * minuteMs
        ).toISOString(),
      });
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { looked: due.length, say };
}
