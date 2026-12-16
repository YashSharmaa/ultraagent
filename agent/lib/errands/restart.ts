/**
 * A job started again in its own errand (decision ER8): "keep going" after a limit, "try again"
 * after a fault, "start it again" after a question nobody answered. Its plan was kept for this, so
 * the new tree gets the same kind, words and vouched hosts, and the errand keeps its #n. Keeping
 * going also hands the worker what the last try told them, as data, so it carries on rather than
 * starting over. Every word they read is code's.
 */
import { productionComposition } from "@compose/production";
import { ownEntry, toolEntryOf } from "@core/control-plane/decide";
import { channelIdSchema } from "@core/control-plane/types";
import { errandPlanSchema } from "@core/errands/model";
import { errandLine, siteList } from "@core/errands/words";
import { siteOf } from "@core/browser/domains";
import { browserProgressOf, resumePieces } from "@core/orchestration/recovery";
import { taskKindSchema, workerKinds } from "@core/orchestration/kinds";
import type { TaskKind } from "@core/orchestration/kinds";
import { grantTools } from "@core/orchestration/permissions";
import type { ConversationRef } from "@core/ports/channel";
import type { Ctl } from "@core/ports/common";
import {
  framedAsData,
  framedCut,
  framedFromPerson,
  framedFromRecord,
} from "@core/control-plane/registry/framed";
import type { FramedWords } from "@core/control-plane/registry/framed";
import { seedPiece } from "@core/control-plane/registry/pieces";
import type {
  JobWords,
  PieceSeparator,
  SeedEntry,
  WrittenWords,
} from "@core/control-plane/registry/pieces";
import type { BrowserProgress } from "@core/orchestration/recovery";
import { fillName, guardLinesFor } from "@core/turn/entry";
import { guardOutput } from "@core/turn/output-guard";
import { settleCase } from "@core/turn/style-guard";
import { db } from "@db";
import { planWordsOf, readErrand, stepsOfErrands } from "@db/services/errands";
import { outboundByKey } from "@db/services/living";
import { withdrawOffersOfErrand } from "@db/services/offers";
import { proactiveKeyPrefix } from "@db/services/proactive";
import { createTask, evidenceOfTask } from "@db/services/tasks";
import type { PartKind } from "@db/services/tasks";
import { tickSoon } from "../orchestration/control";
import { silenceLaterFor } from "../orchestration/status";
import { sendOwed } from "../messaging/delivery";
import { messagingAuth } from "../messaging/attributes";
import { sessionScreenHolds } from "../messaging/screen";
import { logFailure, newTraceId } from "../messaging/trace";
import { promptsFor } from "../registry/call";

type Stack = ReturnType<typeof productionComposition.stackFor>;

/** What this market lets a worker of a kind hold, tool by tool, through the same gate as a turn. */
export async function grantForKind(stack: Stack, ctl: Ctl, kind: string) {
  const parsed = taskKindSchema.safeParse(kind);
  if (!parsed.success) return [];
  const { plane } = await productionComposition.source.effective();
  const wanted: readonly string[] = workerKinds[parsed.data].tools;
  const offered = new Map(
    await Promise.all(
      wanted.map(async (tool) => {
        const entry = toolEntryOf(plane, tool);
        if (!entry) return [tool, false] as const;
        const decision = await stack.authorize(
          { tool, effectClass: entry.effectClass },
          ctl
        );
        const portOpen =
          entry.port === undefined || (await stack.available(entry.port, ctl));
        // The gate refuses a tool that is not irreversible on require_approval (AF5), so only an
        // allowed tool, or an irreversible one that asks its own question, is handed over (tools-1).
        const usable =
          decision.outcome === "allow" ||
          (decision.outcome === "require_approval" &&
            entry.effectClass === "irreversible");
        return [tool, usable && portOpen] as const;
      })
    )
  );
  return grantTools({ wanted, offered: (tool) => offered.get(tool) === true });
}

/**
 * What the last try told them, as the transcript keeps our message under its result's key (the
 * store's own read of it, `outboundByKey`), for the next one to carry on from.
 */
async function lastToldOf(conversationId: string, rootId: string) {
  const row = await outboundByKey(db, {
    conversationId,
    key: `${proactiveKeyPrefix}result:${rootId}`,
  }).catch(() => undefined);
  return row?.body;
}

export type RestartOutcome =
  | {
      readonly outcome: "started";
      readonly rootId: string;
      readonly line: string;
    }
  | {
      readonly outcome: "not_started";
      /** `held`: a code job on a conversation the content screen holds, sure to be refused (S18). */
      readonly reason: "no_plan" | "not_here" | "refused" | "held";
    };

/**
 * Whether the content screen holds code in this errand's conversation, read as a turn there reads
 * it (GU2, WGD6), so an older "try again" never starts a code job sure to be refused (S18's loop).
 * Saying nothing, the turn goes on to the coordinator, which is told why and makes the file. A read
 * that fails holds as unscreened, which refuses no code, and the code machine's own check still
 * refuses a held run as before: this only spares a job that cannot run.
 */
async function codeHeldIn(
  errand: NonNullable<Awaited<ReturnType<typeof readErrand>>>,
  input: {
    readonly conversation: ConversationRef;
    readonly turnKey?: string | undefined;
    readonly inboundId?: bigint | undefined;
  }
) {
  const channel = channelIdSchema.safeParse(errand.channel);
  if (!channel.success) return false;
  const holds = await sessionScreenHolds({
    current: messagingAuth({
      userId: errand.userId,
      channel: channel.data,
      conversationId: errand.conversationId,
      conversation: input.conversation,
      market: errand.market,
      route: "tools",
      turnKey: input.turnKey ?? `errand:${errand.id}`,
      inboundId: input.inboundId ?? 0n,
      subjectHash: errand.subjectHash,
    }),
    initiator: null,
  });
  return holds.sandboxRefuses;
}

/**
 * A plan's parts as their own kinds again (SXS2-P3b-1), each with its kind's grant, limits and
 * deadline from now, labelled as its errand's steps were. `no_plan` where the kinds kept do not
 * read as one a part, `not_here` where one of them cannot run for them now.
 */
async function planPartsAgain(
  input: Pick<
    Parameters<typeof restartErrand>[0],
    "errandId" | "stack" | "ctl"
  >,
  kinds: readonly string[],
  parts: readonly WrittenWords[],
  now: number
): Promise<readonly PartKind[] | "not_here" | "no_plan"> {
  if (kinds.length !== parts.length || kinds.length < 2) return "no_plan";
  const read = kinds.map((kind) => taskKindSchema.safeParse(kind));
  if (read.some((kind) => !kind.success || kind.data === "code")) {
    return "no_plan";
  }
  const steps = await stepsOfErrands(db, [input.errandId]).catch(() => []);
  const planned = await Promise.all(
    read.map(async (kind, at) => {
      const name = kind.success ? kind.data : "research";
      const row = workerKinds[name];
      const grantedTools = await grantForKind(input.stack, input.ctl, name);
      return {
        kind: name,
        label:
          steps.find((step) => step.place === at + 1)?.label ??
          `part ${String(at + 1)}`,
        grantedTools,
        readOnly: row.readOnly,
        stepLimit: row.stepLimit,
        deadlineAt: new Date(now + row.deadlineMs),
        askedMicros: row.budgetMicros,
        firstStepMicros: row.firstStepMicros,
      };
    })
  );
  return planned.some((part) => part.grantedTools.length <= 1)
    ? "not_here"
    : planned;
}

/**
 * A plan's parts as "keep going" starts them (decision SXS2-P3b-7): each its whole kept words, then
 * the registry's line to do its part again and hand all of it back, then what the last try told
 * them, as data, each a seed's (`message/errand.restart.part-carry-on` and
 * `message/errand.restart.told`; the registry release's merge, PRG297), a part's own words by the
 * pieces its errand keeps them by.
 */
export function partsCarryingOn(
  parts: readonly WrittenWords[],
  told: FramedWords<"record"> | undefined
): readonly WrittenWords[] {
  return parts.map((part): WrittenWords => [
    ...part,
    { seed: seedPiece("message/errand.restart.part-carry-on"), joined: "\n\n" },
    ...(told === undefined
      ? []
      : [
          {
            seed: seedPiece("message/errand.restart.told", {
              told: framedAsData(framedCut(told, 1500)),
            }),
            joined: "\n\n" as const,
          },
        ]),
  ]);
}

/**
 * Starts the errand's job again and says so in one fixed line. "not_started" says nothing, so a
 * caller can say why in its own words.
 */
export async function restartErrand(input: {
  readonly errandId: string;
  readonly how: "keep_going" | "restart";
  readonly conversation: ConversationRef;
  readonly stack: Stack;
  readonly ctl: Ctl;
  /** Their yes, in their words, beside what it says yes to, for the judge to read. */
  readonly words?: string | undefined;
  readonly turnKey?: string | undefined;
  readonly inboundId?: bigint | undefined;
  /** The line goes out under this key, so a retry says it once. */
  readonly key: string;
  /**
   * A code job whose work needed the web its machine never has, handed once to a research job,
   * which has it, before they hear anything (decision ONP5): its plan must be a code job's, it starts
   * as research with only the job's own assignment (none of the code machine's lines of ours), and
   * no line goes out, since they hear the research job's result as the code job's. A research job
   * never ends for want of the network, so it is handed on once at most.
   */
  readonly toTheWeb?: true | undefined;
  /**
   * A held document's remake (SCP3): the sites it leaves out, kept on its plan with any it left out
   * before, so its workers read nothing of them (`leftOutSitesOf`), never vouched for, and its line
   * names them.
   */
  readonly leaveOut?: readonly string[] | undefined;
}): Promise<RestartOutcome> {
  const errand = await readErrand(db, input.errandId);
  // What was kept is read back through its schema before anything starts on it, and the plan is
  // the one its row keeps, whose words are kept words (PRG255): the schema checks its shape alone.
  const plan = errand?.plan;
  if (
    !errand ||
    plan === null ||
    plan === undefined ||
    !errandPlanSchema.safeParse(plan).success
  ) {
    return { outcome: "not_started", reason: "no_plan" };
  }
  // Its words by their pieces, as its row keeps them (registry batch 7b, PRG238): a plan kept
  // before the cutover holds a legacy row's words, which no new job may carry, so it does not start.
  const words = planWordsOf(plan);
  if (words === undefined) return { outcome: "not_started", reason: "no_plan" };
  const kept = taskKindSchema.safeParse(plan.kind);
  if (!kept.success) return { outcome: "not_started", reason: "no_plan" };
  if (input.toTheWeb === true && kept.data !== "code") {
    return { outcome: "not_started", reason: "no_plan" };
  }
  const kindName =
    input.toTheWeb === true
      ? taskKindSchema.safeParse("research" satisfies TaskKind)
      : kept;
  if (!kindName.success) return { outcome: "not_started", reason: "no_plan" };
  // Handed to the web, the job is told its own assignment alone: our lines about the code machine
  // (its money desk, an earlier file, a sealed password's handle) are no research job's (ONP5).
  const toldWords =
    input.toTheWeb === true ? framedPiecesOf(words.told) : words.told;
  if (toldWords === undefined) {
    return { outcome: "not_started", reason: "no_plan" };
  }
  const { plane } = await productionComposition.source.effective();
  const market = ownEntry(plane.markets, errand.market);
  if (!market) return { outcome: "not_started", reason: "not_here" };
  if (kindName.data === "code" && (await codeHeldIn(errand, input))) {
    return { outcome: "not_started", reason: "held" };
  }
  const grantedTools = await grantForKind(
    input.stack,
    input.ctl,
    kindName.data
  );
  if (grantedTools.length <= 1)
    return { outcome: "not_started", reason: "not_here" };
  const kind = workerKinds[kindName.data];
  // What a remake leaves out (SCP3), by site, and what an earlier remake of it left out.
  const leftOut = [
    ...new Set([...(plan.leftOut ?? []), ...(input.leaveOut ?? [])]),
  ];
  const leftOutSet = new Set(leftOut);
  const vouchedHosts = plan.vouchedHosts.filter(
    (host) => !leftOutSet.has(siteOf(host))
  );
  const told =
    input.how === "keep_going"
      ? await lastToldOf(errand.conversationId, errand.sourceId)
      : undefined;
  // What the last try told them, as our record of the conversation holds it: the record's words.
  const toldThem = told === undefined ? undefined : framedFromRecord(told);
  // A browser job whose last try may have pressed something that commits them is told so, and
  // presses nothing that commits again on a yes from before (NL2; finding 41).
  const progress =
    kindName.data === "browser" || kindName.data === "flight"
      ? browserProgressOf(
          await evidenceOfTask(db, errand.sourceId).catch(() => [])
        )
      : undefined;
  const mayHaveCommitted =
    progress !== undefined &&
    (progress.pressed !== undefined ||
      progress.stage?.stage === "confirmed" ||
      progress.stage?.stage === "unconfirmed");
  // The words of ours the new job is told, from this turn's view, or the deployed seeds (PRG47).
  const prompts = await promptsFor({
    market: errand.market,
    turnKey: input.turnKey,
  });
  const { asked, told: toldNow } = restartJobWords({
    asked: words.asked,
    told: toldWords,
    progress: progress && mayHaveCommitted ? progress : undefined,
    toldThem,
    // Their words with it, as their message holds them: theirs (PRG238).
    words: input.words ? framedFromPerson(input.words) : undefined,
  });
  const now = Date.now();
  // "Keep going" on a plan carries on in every part, each told what the last try told them and to
  // hand its part back whole: the plan's one answer is put together only from what its parts hand
  // back now (decision SXS2-P3b-7). Its lines went to the root alone, which no part reads. Each
  // part's words are its own pieces, as its errand keeps them, and the lines seeds' (PRG297).
  const parts =
    plan.partKinds === undefined ||
    words.parts === undefined ||
    input.how !== "keep_going"
      ? words.parts
      : partsCarryingOn(words.parts, toldThem);
  // A plan's parts start again as their own kinds, each with its kind's grant (SXS2-P3b-1); a plan
  // whose kinds no longer read, or one of whose kinds cannot run here, does not start at all.
  const partKinds =
    plan.partKinds === undefined
      ? undefined
      : await planPartsAgain(input, plan.partKinds, parts ?? [], now);
  if (partKinds === "not_here") {
    return { outcome: "not_started", reason: "not_here" };
  }
  if (partKinds === "no_plan") {
    return { outcome: "not_started", reason: "no_plan" };
  }
  const created = await createTask(db, {
    conversationId: errand.conversationId,
    userId: errand.userId,
    market: errand.market,
    channel: errand.channel,
    subjectHash: errand.subjectHash,
    originTurnKey: input.turnKey,
    originMessageId: errand.originMessageId ?? undefined,
    kind: kindName.data,
    label: plan.label,
    asked,
    vouchedHosts,
    told: toldNow,
    parts,
    prompts,
    partKinds,
    grantedTools,
    readOnly:
      partKinds === undefined
        ? kind.readOnly
        : partKinds.every((part) => part.readOnly),
    tainted: false,
    stepLimit: kind.stepLimit,
    deadlineAt:
      partKinds === undefined
        ? new Date(now + kind.deadlineMs)
        : new Date(
            Math.max(...partKinds.map((part) => part.deadlineAt.getTime()))
          ),
    askedMicros:
      partKinds === undefined
        ? kind.budgetMicros * Math.max(1, parts?.length ?? 1)
        : partKinds.reduce((sum, part) => sum + part.askedMicros, 0),
    // The person's own day, as the meter holds them to it (a tester's at `internal`, CBT4), so a
    // job is never granted money the meter would then cut it off from (PRG212, PRG214).
    ceiling: productionComposition.spendFor(errand.market, errand.subjectHash),
    limits: market.tasks,
    traceIdFor: newTraceId,
    now,
    errand: {
      label: errand.label,
      plan: {
        // A job handed to the web starts again as the research job it became (ONP5).
        kind: kindName.data,
        label: plan.label,
        vouchedHosts,
        afterPress: plan.afterPress,
        leftOut: leftOut.length === 0 ? undefined : leftOut,
        // A plan's parts start again as their own kinds, never as the root's (SXS2-P3b-1).
        partKinds: plan.partKinds,
      },
      // A plan's steps keep their parts' labels (SXS2-P3b-1).
      partLabels: partKinds?.map((part) => part.label),
      // The plan's words as its store made them again, which its plan keeps again: never the
      // row's plan whole (the cold check on batch 7b's fixes, R1), nor a part's carrying-on lines.
      restart: {
        errandId: errand.id,
        words: { ...words, told: toldWords },
        code: input.how === "keep_going" ? "kept_going" : "restarted",
      },
    },
  });
  if (created.outcome === "refused")
    return { outcome: "not_started", reason: "refused" };
  await withdrawOffersOfErrand(db, { errandId: errand.id, now }).catch(
    (cause: unknown) => {
      logFailure("errand offers", cause);
    }
  );
  // Handed to the web, it says nothing now: they hear its result (ONP5).
  if (input.toTheWeb === true) {
    silenceLaterFor(created.root.id);
    tickSoon();
    return { outcome: "started", rootId: created.root.id, line: "" };
  }
  const copy = plane.copy.errands;
  const line = fillName(
    plane,
    input.leaveOut !== undefined && input.leaveOut.length > 0
      ? errandLine(copy.remadeWithout, errand, {
          site: siteList(input.leaveOut),
        })
      : errandLine(
          input.how === "keep_going" ? copy.keptGoing : copy.restarted,
          errand
        )
  );
  const { text } = guardOutput(
    settleCase(line),
    guardLinesFor(plane, errand.market)
  );
  try {
    await sendOwed({
      conversationId: errand.conversationId,
      conversation: input.conversation,
      market: errand.market,
      subjectHash: errand.subjectHash,
      turnKey: input.turnKey,
      inboundId: input.inboundId,
      key: input.key,
      body: text,
      bubbles: [text],
      threadTo: errand.originMessageId ?? undefined,
    });
  } catch (cause) {
    // It is under way, and its card and its result still reach them.
    logFailure("errand restart line", cause);
  }
  silenceLaterFor(created.root.id);
  tickSoon();
  return { outcome: "started", rootId: created.root.id, line: text };
}

/** A job's words with only their framed pieces, a model's or a person's: none of our seeds. */
function framedPiecesOf(words: WrittenWords): WrittenWords | undefined {
  const [first, ...rest] = words.filter((piece) => !("seed" in piece));
  return first === undefined ? undefined : [first, ...rest];
}

/**
 * What a restarted errand's worker is told the last try said, as data, and to carry on from it:
 * seeds' words (registry batch 7, decision PRG221), the last try's words framed as data in its slot.
 */
export function restartToldPieces(
  told: FramedWords<"record">
): readonly [SeedEntry, ...SeedEntry[]] {
  return [
    {
      seed: seedPiece("message/errand.restart.told", {
        told: framedAsData(framedCut(told, 1500)),
      }),
    },
    { seed: seedPiece("message/errand.restart.carry-on"), joined: "\n\n" },
  ];
}

/**
 * What a restarted errand's new job is asked and told (registry batch 7b, decision PRG239): what
 * the plan told the last one, then, a blank line apart, how far the last try got where it may have
 * committed them and what it told them, each a seed's; and what they asked, with their words beside
 * it on a line of their own, for the judge to read.
 */
export function restartJobWords(input: {
  readonly asked: WrittenWords;
  readonly told: WrittenWords;
  /** How far the last try got, where it may have pressed something that commits them. */
  readonly progress: BrowserProgress | undefined;
  readonly toldThem: FramedWords<"record"> | undefined;
  readonly words: FramedWords<"person"> | undefined;
}): JobWords {
  return {
    told: [
      ...input.told,
      ...(input.progress === undefined
        ? []
        : leading(resumePieces(input.progress), "\n\n")),
      ...(input.toldThem === undefined
        ? []
        : leading(restartToldPieces(input.toldThem), "\n\n")),
    ],
    asked: [
      ...input.asked,
      ...(input.words === undefined
        ? []
        : [{ framed: input.words, read: "turn", joined: "\n" } as const]),
    ],
  };
}

/** Pieces joined on after what goes before them by this separator, the first of them at least. */
function leading(
  pieces: readonly [SeedEntry, ...SeedEntry[]],
  separator: PieceSeparator
): readonly SeedEntry[] {
  const [first, ...rest] = pieces;
  return [{ seed: first.seed, joined: separator }, ...rest];
}
