/**
 * A trip's expenses (decision TR8): its receipts as one album with what they came to, and a workbook
 * made by a code job over the whole pictures (the founders' rule of 2026-11-10: whole-file work goes
 * through the coding workspace, never hand-typed cells). The job is an ordinary code job of theirs,
 * with its own #n and card: its worker brings each receipt's picture into a machine of its own and
 * runs the expense skill's ready script (HX110, HX115), which reads every receipt, counts a duplicate
 * once, asks about the ones it cannot read, and writes a workbook and a PDF report whose totals our
 * own count works out again (HX20). Its result reaches them as every job's does.
 */
import { productionComposition } from "@compose/production";
import { currencyOfCountry } from "@core/browser/market-search";
import { ownEntry } from "@core/control-plane/decide";
import {
  framedFromRecord,
  framedUnquoted,
} from "@core/control-plane/registry/framed";
import type { FramedWords } from "@core/control-plane/registry/framed";
import { seedPiece } from "@core/control-plane/registry/pieces";
import { workerKinds } from "@core/orchestration/kinds";
import {
  dayPartsOf,
  fillTrip,
  receiptsWords,
  tripWords,
} from "@core/trips/words";
import { tripKey } from "@core/trips/itinerary";
import { db } from "@db";
import { taskOfOrigin } from "@db/services/chains";
import { createTask } from "@db/services/tasks";
import { receiptPicturesOf } from "@db/services/trips";
import type { TripRow } from "@db/services/trips";
import { landed, sendMadeAlbum } from "../documents/files";
import { grantForKind } from "../errands/restart";
import { sendOwed } from "../messaging/delivery";
import { logFailure, newTraceId, traceMetric } from "../messaging/trace";
import { tickSoon } from "../orchestration/control";
import { promptsFor } from "../registry/call";
import { ctlOf } from "./context";
import type { TripOwner } from "./context";
import { expensesOf } from "./pinned";

/** Telegram's albums hold ten. */
const perAlbum = 10;

/** What a trip's receipts are, in words: "3 receipts: A$187.20". */
async function summaryOf(trip: TripRow) {
  const receipts = await expensesOf(trip.id);
  return {
    count: receipts.rows.length,
    line:
      receipts.rows.length === 0
        ? fillTrip(tripWords.expensesNone, { title: trip.title })
        : fillTrip(tripWords.expensesShown, {
            title: trip.title,
            count: receiptsWords(receipts.rows.length),
            totals: receipts.totals === undefined ? "" : `: ${receipts.totals}`,
          }),
  };
}

/** The receipts as one album (ten to an album), then what they came to with [Make the workbook]. */
export async function sendExpenses(input: {
  readonly trip: TripRow;
  readonly owner: TripOwner;
  readonly key: string;
  readonly now: number;
}) {
  const { trip, owner } = input;
  const stack = productionComposition.stackFor(owner.market);
  const ctl = ctlOf(owner, 60_000);
  const pictures = await receiptPicturesOf(db, {
    tripId: trip.id,
    now: input.now,
  });
  const summary = await summaryOf(trip);
  /* oxlint-disable eslint/no-await-in-loop -- Albums in order, as their receipts came. */
  for (let at = 0; at < pictures.length; at += perAlbum) {
    const loaded = (
      await Promise.all(
        pictures.slice(at, at + perAlbum).map(async (picture) => {
          const bytes = await stack.blob
            .get(picture.blobKey, ctl)
            .catch(() => undefined);
          return bytes === undefined
            ? undefined
            : {
                id: picture.id,
                file: {
                  name: picture.name,
                  mediaType: picture.mediaType,
                  bytes,
                },
              };
        })
      )
    ).filter((each) => each !== undefined);
    if (loaded.length === 0) continue;
    const sent = await sendMadeAlbum({
      stack,
      ctl,
      conversation: owner.conversation,
      files: loaded.map(({ file }) => file),
      caption: at === 0 ? summary.line : undefined,
      idempotencyKey: `${input.key}:album:${String(at)}`,
      // Each receipt's picture is a made file: every message of the album is a copy of each, so a
      // forget of one takes the album back (FGT14).
      of: {
        madeFileIds: loaded.map(({ id }) => id),
        conversationId: owner.conversationId,
      },
    }).catch((cause: unknown) => {
      logFailure("trip album", cause);
      return "unsupported" as const;
    });
    if (sent === "unsupported" || !landed(sent)) break;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  await sendOwed({
    conversationId: owner.conversationId,
    conversation: owner.conversation,
    market: owner.market,
    subjectHash: owner.subjectHash,
    key: `${input.key}:line`,
    body: summary.line,
    bubbles: [summary.line],
    buttons:
      summary.count === 0
        ? undefined
        : [
            [
              {
                kind: "callback",
                label: tripWords.workbookButton,
                value: tripKey(trip.id, "workbook"),
              },
            ],
          ],
  });
  traceMetric("trip.said", 1, { kind: "expenses", outcome: "sent" });
  return summary;
}

/**
 * The workbook, as a code job of theirs over the receipts' pictures: started once for a set of
 * receipts, and said in one line. Where code cannot run here, it says so and keeps the receipts.
 */
export async function startExpensesWorkbook(input: {
  readonly trip: TripRow;
  readonly owner: TripOwner;
  readonly now: number;
}): Promise<{
  readonly started: boolean;
  readonly line: string;
  readonly taskId?: string;
}> {
  const { trip, owner, now } = input;
  const pictures = await receiptPicturesOf(db, { tripId: trip.id, now });
  if (pictures.length === 0) {
    return {
      started: false,
      line: fillTrip(tripWords.expensesNone, { title: trip.title }),
    };
  }
  const stack = productionComposition.stackFor(owner.market);
  const ctl = ctlOf(owner, 10_000);
  const { plane } = await productionComposition.source.effective();
  const market = ownEntry(plane.markets, owner.market);
  const computeOpen = await stack.available("compute", ctl).catch(() => false);
  const granted =
    market?.features.codeExecution === true && computeOpen
      ? await grantForKind(stack, ctl, "code")
      : [];
  if (!market || !granted.includes("run_code")) {
    traceMetric("trip.said", 1, { kind: "workbook", outcome: "refused" });
    return { started: false, line: tripWords.workbookNoCode };
  }
  const origin = `trip:${trip.id}:workbook:${String(pictures.length)}`;
  const existing = await taskOfOrigin(db, origin);
  const count = receiptsWords(pictures.length);
  const line = fillTrip(tripWords.workbookStarted, {
    title: trip.title,
    count,
  });
  if (existing) return { started: true, line, taskId: existing.id };
  const currency = currencyOfCountry(owner.market) ?? "USD";
  const label = `${trip.title} expenses`.slice(0, 60);
  // The trip's title and each receipt's, as the trip's record keeps them: the record's words.
  const words = tripWorkbookWords({
    title: framedFromRecord(trip.title),
    startsAt: trip.startsAt,
    endsAt: trip.endsAt,
    pictures: pictures.map((picture) => ({
      title: framedFromRecord(picture.title),
      id: picture.id,
    })),
    currency,
  });
  const kind = workerKinds.code;
  const created = await createTask(db, {
    conversationId: owner.conversationId,
    userId: owner.userId,
    market: owner.market,
    channel: owner.conversation.channel,
    subjectHash: owner.subjectHash,
    originTurnKey: origin,
    kind: "code",
    label,
    asked: words.asked,
    vouchedHosts: [],
    told: words.told,
    prompts: await promptsFor({ market: owner.market }),
    grantedTools: granted,
    readOnly: kind.readOnly,
    tainted: false,
    stepLimit: kind.stepLimit,
    deadlineAt: new Date(now + kind.deadlineMs),
    askedMicros: kind.budgetMicros,
    // The person's own day, as the meter holds them to it (a tester's at `internal`, CBT4), so a
    // job is never granted money the meter would then cut it off from (PRG212, PRG214).
    ceiling: productionComposition.spendFor(owner.market, owner.subjectHash),
    limits: market.tasks,
    traceIdFor: newTraceId,
    now,
    errand: { label, plan: { kind: "code", label, vouchedHosts: [] } },
  });
  if (created.outcome === "refused") {
    traceMetric("trip.said", 1, { kind: "workbook", outcome: "refused" });
    return { started: false, line: tripWords.workbookNoBudget };
  }
  tickSoon();
  traceMetric("trip.said", 1, { kind: "workbook", outcome: "started" });
  return { started: true, line, taskId: created.root.id };
}

/**
 * What the workbook's code job is asked and told (registry batch 7b, decision PRG239): every
 * sentence a seed's, a line apart, and the trip's title and each receipt's as the trip's record
 * keeps them, framed as the record's words where the trip is read; the script's title with no
 * double quote in it, as it always stood there.
 */
export function tripWorkbookWords(input: {
  readonly title: FramedWords<"record">;
  readonly startsAt: Date;
  readonly endsAt: Date;
  readonly pictures: readonly {
    readonly title: FramedWords<"record">;
    readonly id: string;
  }[];
  readonly currency: string;
}) {
  const from = dayPartsOf(input.startsAt);
  const to = dayPartsOf(input.endsAt);
  const count = input.pictures.length;
  return {
    asked: [
      {
        seed: seedPiece("message/trip-workbook.asked", { title: input.title }),
      },
    ] as const,
    told: [
      {
        seed: seedPiece("message/trip-workbook.open", {
          title: input.title,
          from_day: from.day,
          from_date: from.date,
          from_month: from.month,
          to_day: to.day,
          to_date: to.date,
          to_month: to.month,
          count,
          receipts: count === 1 ? "receipt" : "receipts",
        }),
      },
      ...input.pictures.map((picture) => ({
        seed: seedPiece("message/trip-workbook.picture", {
          title: picture.title,
          id: picture.id,
        }),
        joined: "\n" as const,
      })),
      { seed: seedPiece("message/trip-workbook.script-head"), joined: "\n" },
      {
        seed: seedPiece("message/trip-workbook.script", {
          currency: input.currency,
          title: framedUnquoted(input.title),
        }),
        joined: "\n",
      },
      { seed: seedPiece("message/trip-workbook.check"), joined: "\n" },
      // The script always prints India's GST, which only someone who files it there needs to hear.
      ...(input.currency === "INR"
        ? []
        : [
            {
              seed: seedPiece("message/trip-workbook.no-gst"),
              joined: "\n" as const,
            },
          ]),
    ] as const,
  };
}
