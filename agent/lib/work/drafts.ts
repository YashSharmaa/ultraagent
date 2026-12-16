/**
 * Replies in the person's own voice (W-13, W-14): written by a larger model from what they want
 * said, held to their style note in code, saved in their own Drafts where they can read and change
 * it, and kept here two days so "send all the drafts from this morning" can show each one and send
 * exactly what the yes was to. Nothing here sends on its own: a send is `mail-send-drafts`, always
 * asked, with every recipient and the exact words.
 */
import type { ToolContext } from "eve/tools";
import { productionComposition } from "@compose/production";
import { outcomeUnknown } from "@core/ports/acting";
import { finishedText } from "@core/ports/llm";
import { connectorTextShown } from "@core/safety/connector-text";
import { asUntrustedData } from "@core/safety/untrusted";
import { addressOf, senderName } from "@core/work/triage";
import { firstNameOf, fitDraft, stockPhrases } from "@core/work/voice";
import type { StyleNote } from "@core/work/voice";
import {
  slotFromPerson,
  slotFromStore,
} from "@core/control-plane/registry/slot-text";
import type { SlotText } from "@core/control-plane/registry/slot-text";
import {
  latestWorkCard,
  markWorkDraftSent,
  readWorkDrafts,
  saveWorkDraft,
  unmarkWorkDraftSent,
} from "@db/services/work";
import type { WorkDraftRow } from "@db/services/work";
import { readUserProfile } from "@db/services/user-profile";
import {
  connectionOwner,
  heldConnectionOf,
  withConnectedAccount,
} from "@agent/lib/google-workspace/client";
import {
  draftGmail,
  readGmailThread,
  sendGmail,
} from "@agent/lib/google-workspace/gmail";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { asThirdPartyMessage } from "@agent/lib/messaging/third-party";
import { logFailure } from "@agent/lib/messaging/trace";
import { scopeFromPrincipal } from "@agent/lib/principal-scope";
import { resolveTurnRouting } from "@agent/lib/turn-routing";
import { readInboxCard, tickCardRow } from "./cards";
import { styleOf } from "./voice";
import { heldAsGroup } from "@agent/lib/messaging/group-calls";
import { callPrompts } from "@agent/lib/registry/call";
import { joinRegistered } from "@core/control-plane/registry/join";
import type { RegistryView } from "@core/control-plane/registry/snapshot";

type Ctx = Pick<ToolContext, "session" | "abortSignal" | "callId">;
type Provider = "google" | "microsoft";

const draftTokens = 900;
const draftMs = 30_000;

/** A note that holds nothing of theirs: stock lines still go, and nothing else is changed. */
const plainNote: StyleNote = {
  greeting: undefined,
  signOff: undefined,
  medianWords: undefined,
  exclamations: "sometimes",
  avoid: [...stockPhrases],
  asked: [],
  learntFrom: 0,
};

/**
 * The style note's words as the draft writer's trusted slots take them, each slot text made where
 * the note is read (`styleOf`, in `draftInTheirVoice`; the registry release, PRG210, moving batch
 * 3's sources there, PRG113 and PRG167): the greeting and the sign-off the store learned from their
 * sent mail, and what the person asked in chat.
 */
interface DraftStyle {
  readonly greeting?: SlotText | undefined;
  readonly signOff?: SlotText | undefined;
  /** A sign-off of several lines, its first and the rest, as the store kept it. */
  readonly signOffLines?:
    | { readonly first: SlotText; readonly rest: SlotText }
    | undefined;
  readonly asked: readonly SlotText[];
  /** The phrases a kept note says to avoid, each quoted, as the store kept them. */
  readonly avoid?: SlotText | undefined;
}

/** Each stock phrase's own seed, by its place in `stockPhrases` (PRG210). */
const stockPhraseArtifacts = [
  "system/work-draft.stock.1",
  "system/work-draft.stock.2",
  "system/work-draft.stock.3",
  "system/work-draft.stock.4",
  "system/work-draft.stock.5",
  "system/work-draft.stock.6",
  "system/work-draft.stock.7",
  "system/work-draft.stock.8",
  "system/work-draft.stock.9",
  "system/work-draft.stock.10",
  "system/work-draft.stock.11",
] as const satisfies readonly string[] & {
  readonly length: (typeof stockPhrases)["length"];
};

/**
 * The phrases to avoid. A kept note's are the store's, quoted, in `system/work-draft.avoid`'s slot
 * as they always were; with no note kept they are the stock phrases, code's own, so each is a seed
 * of its own in quotes after `system/work-draft.avoid-stock`'s words, as the line read when the
 * list was one trusted slot (PRG210). A stock phrase that is not one of them is not said.
 */
function avoidLine(
  prompts: RegistryView,
  avoid: readonly string[],
  kept: SlotText | undefined
) {
  if (kept !== undefined) {
    return prompts.text("system/work-draft.avoid", { phrases: kept });
  }
  const items = avoid.flatMap((phrase) => {
    const at = stockPhrases.findIndex((stock) => stock === phrase);
    const id = stockPhraseArtifacts[at];
    return id === undefined ? [] : [prompts.text(id)];
  });
  const [first] = items;
  if (first === undefined) {
    throw new RangeError("A draft with no note kept has its stock phrases.");
  }
  return joinRegistered(
    [
      joinRegistered(
        [
          prompts.text("system/work-draft.avoid-stock"),
          ...items.map((item, index) =>
            index === items.length - 1
              ? item
              : joinRegistered([item, prompts.text("system/list.comma")], "")
          ),
        ],
        " "
      ),
      prompts.text("system/list.end"),
    ],
    ""
  );
}

/**
 * The draft writer's system text (`system/work-draft` and its style lines): which lines go in stays
 * code, every line is a seed, and they join by a new line as the literals did (registry batch 2).
 * The style note's words fill `trusted` slots, as they were written in before, but they are not
 * ours: what the person asked in chat and what was learned from their sent mail, each slot text
 * made where the note is read (`DraftStyle`, PRG101, PRG210). So this system text carries a
 * person's words, and the gate's card scrub reads it like any other part (PRG40).
 */
export function draftSystem(
  prompts: RegistryView,
  note: StyleNote,
  style: DraftStyle
) {
  const lines = style.signOffLines;
  return joinRegistered(
    [
      prompts.text("system/work-draft"),
      ...(style.greeting
        ? [
            prompts.text("system/work-draft.greeting", {
              greeting: style.greeting,
            }),
          ]
        : []),
      ...(lines !== undefined
        ? [
            prompts.text("system/work-draft.sign-off-lines", {
              first: lines.first,
              rest: lines.rest,
            }),
          ]
        : style.signOff
          ? [
              prompts.text("system/work-draft.sign-off", {
                sign_off: style.signOff,
              }),
            ]
          : []),
      note.medianWords === undefined
        ? prompts.text("system/work-draft.short")
        : prompts.text("system/work-draft.length", { words: note.medianWords }),
      ...(note.exclamations === "never"
        ? [prompts.text("system/work-draft.no-exclamations")]
        : []),
      avoidLine(prompts, note.avoid, style.avoid),
      ...style.asked.map((line) =>
        prompts.text("system/work-draft.asked", { line })
      ),
    ],
    "\n"
  );
}

/** The message a reply answers: the newest one somebody else wrote. */
async function answering(ctx: Ctx, provider: Provider, threadId: string) {
  const thread = await readGmailThread(ctx, threadId, provider);
  const theirs = [...thread.messages]
    .toReversed()
    .find((message) => !message.labels.includes("SENT"));
  const newest = theirs ?? thread.messages.at(-1);
  if (!newest) throw new Error("That thread has no messages to answer.");
  return newest;
}

async function writeBody(input: {
  readonly market: string;
  readonly subjectHash: string;
  readonly note: StyleNote;
  readonly style: DraftStyle;
  readonly says: string;
  readonly replyingTo:
    | { readonly from: string; readonly subject: string; readonly body: string }
    | undefined;
  readonly signal: AbortSignal;
  readonly inGroup: boolean;
}) {
  const result = await productionComposition
    .stackFor(input.market)
    .llm.complete(
      {
        route: "reply",
        maxOutputTokens: draftTokens,
        // That room was sized when the route did not think, and the cap counts the thinking (AB4),
        // so the writer still does not, whatever the route's reply does (SXS4-6).
        reasoning: "none",
        // Asked in a group, it stays on OpenAI alone (BV1, MFV3).
        inGroup: input.inGroup,
        messages: [
          {
            role: "system",
            content: [
              {
                type: "text",
                text: draftSystem(
                  await callPrompts({ market: input.market }),
                  input.note,
                  input.style
                ),
              },
            ],
          },
          {
            role: "user",
            content: [
              {
                type: "text",
                text: [
                  input.replyingTo
                    ? asUntrustedData(
                        `The email being answered:\nFrom: ${input.replyingTo.from}\nSubject: ${input.replyingTo.subject}\n\n${input.replyingTo.body}`
                      )
                    : "This is a new email, not a reply.",
                  `What they want it to say: ${input.says}`,
                ].join("\n\n"),
              },
            ],
          },
        ],
      },
      {
        market: input.market,
        signal: AbortSignal.any([input.signal, AbortSignal.timeout(draftMs)]),
        correlationHash: input.subjectHash,
      }
    );
  // A body cut at its cap, or ended any other way, is half an email: it never reaches their Drafts
  // or the chat as their draft (SXS4-7). A tool's note in code, as this file's others are.
  const text = finishedText(result)?.trim();
  if (text === undefined || text === "") {
    throw new Error(
      "The draft did not come back whole, so nothing was drafted or saved. Say so in one line, and offer a shorter one."
    );
  }
  return text;
}

export interface DraftAsk {
  readonly provider: Provider;
  readonly threadId?: string | undefined;
  /** A row on their newest inbox card, in place of a thread id. */
  readonly inboxRow?: number | undefined;
  /** A row on their newest quiet deals card that this nudge is for, so it ticks off. */
  readonly dealsRow?: number | undefined;
  readonly to?: readonly string[] | undefined;
  readonly cc?: readonly string[] | undefined;
  readonly subject?: string | undefined;
  readonly says: string;
  readonly save: boolean;
  /** They said to draft it without learning how they write. */
  readonly withoutStyle: boolean;
}

export type DraftOutcome =
  | {
      readonly drafted: false;
      readonly askFirst: string;
      /** The tool their yes runs, on the list for the turn that answers (WT16). */
      readonly brings_back: readonly string[];
    }
  | {
      readonly drafted: true;
      readonly to: readonly string[];
      readonly cc: readonly string[];
      readonly subject: string;
      readonly body: string;
      readonly threadId: string | undefined;
      readonly inReplyTo: string | undefined;
      readonly voice: "theirs" | "plain";
      readonly fixed: readonly string[];
      readonly saved: { readonly draftRef: string } | undefined;
    };

/** One reply drafted in their voice, and saved in their Drafts when asked. */
export async function draftInTheirVoice(
  ctx: Ctx,
  ask: DraftAsk
): Promise<DraftOutcome> {
  const turn = turnAttributes(ctx.session.auth);
  const userId = connectionOwner(ctx.session.auth);
  if (!turn || !userId)
    throw new Error("This only works for the person themselves.");
  const style = await styleOf(ctx, ask.provider);
  if (style.state === "none" && !ask.withoutStyle) {
    return {
      drafted: false,
      askFirst:
        "Nothing is drafted yet. Ask them in one line whether you may learn how they write from their last 50 sent emails (style-note-learn), keeping only a short note they can read, change or delete. If they say no, draft it with withoutStyle true.",
      brings_back: ["style-note-learn"],
    };
  }
  const note = style.state === "kept" ? structuredClone(style.note) : plainNote;
  // The note's own words as slot text, made here where it was read (PRG210): what the store
  // learned from their sent mail and what they asked, and none of code's (the stock phrases are
  // the registry's own words, `avoidLine`).
  const keptNote = style.state === "kept" ? style.note : undefined;
  const [signOffFirst, ...signOffRest] = keptNote?.signOff?.split(", ") ?? [];
  const draftStyle: DraftStyle = {
    greeting: keptNote?.greeting ? slotFromStore(keptNote.greeting) : undefined,
    signOffLines:
      signOffFirst !== undefined && signOffRest.length > 0
        ? {
            first: slotFromStore(signOffFirst),
            rest: slotFromStore(signOffRest.join(", ")),
          }
        : undefined,
    signOff: keptNote?.signOff ? slotFromStore(keptNote.signOff) : undefined,
    asked: (keptNote?.asked ?? []).map((line) => slotFromPerson(line)),
    avoid:
      keptNote === undefined
        ? undefined
        : slotFromStore(
            keptNote.avoid.map((phrase) => `"${phrase}"`).join(", ")
          ),
  };
  const card =
    ask.inboxRow === undefined
      ? undefined
      : await latestWorkCard(turn.conversationId, "inbox");
  const row =
    card && ask.inboxRow !== undefined
      ? readInboxCard(card)?.rows[ask.inboxRow - 1]
      : undefined;
  if (ask.inboxRow !== undefined && !row) {
    throw new Error(
      `There is no row ${String(ask.inboxRow)} on their newest inbox card. Ask which email they mean.`
    );
  }
  const threadId = ask.threadId ?? row?.threadId;
  const replyingTo = threadId
    ? await answering(ctx, ask.provider, threadId)
    : undefined;
  const from = replyingTo?.from ?? "";
  const to = ask.to?.length
    ? [...ask.to]
    : [addressOf(from) ?? row?.address ?? ""].filter(Boolean);
  if (to.length === 0) throw new Error("Say who the email goes to.");
  const subjectSeen = replyingTo?.subject ?? row?.subject ?? "";
  const subject =
    ask.subject ??
    (subjectSeen === ""
      ? "Following up"
      : /^re:/iu.test(subjectSeen)
        ? subjectSeen
        : `Re: ${subjectSeen}`);
  const written = await writeBody({
    market: turn.market,
    subjectHash: turn.subjectHash,
    note,
    style: draftStyle,
    says: ask.says,
    replyingTo: replyingTo
      ? {
          from,
          subject: subjectSeen,
          body: connectorTextShown(replyingTo.body, 4000),
        }
      : undefined,
    signal: ctx.abortSignal,
    inGroup: await heldAsGroup(turn.conversationId),
  });
  const firstName =
    firstNameOf(ask.to?.length ? undefined : senderName(from)) ??
    firstNameOf(row?.who);
  const fitted = fitDraft(written, note, firstName);
  const inReplyTo = replyingTo?.messageId ?? undefined;
  let saved: { readonly draftRef: string } | undefined;
  if (ask.save) {
    const payload = {
      to: [...to],
      cc: [...(ask.cc ?? [])],
      bcc: [],
      subject,
      body: fitted.body,
      threadId,
      inReplyTo,
    };
    const made = await draftGmail(ctx, payload, ask.provider);
    const kept = await saveWorkDraft({
      userId,
      provider: ask.provider,
      // Our copy goes with the connection the draft was saved through: a grant of ours, or an
      // Outlook the connection service holds (OLK27).
      appConnectionId: await heldConnectionOf(userId, ask.provider),
      conversationId: turn.conversationId,
      providerDraftId: made.draftId,
      threadId: made.threadId ?? threadId,
      inReplyTo,
      to,
      cc: ask.cc ?? [],
      subject,
      body: fitted.body,
      cardRow:
        card && ask.inboxRow !== undefined
          ? `${card.tag}:${String(ask.inboxRow)}`
          : undefined,
    });
    saved = { draftRef: kept.id };
    if (ask.dealsRow !== undefined) {
      const deals = await latestWorkCard(turn.conversationId, "deals");
      if (deals) {
        await tickCardRow(deals, ask.dealsRow, "done").catch(
          (cause: unknown) => {
            logFailure("deals tick", cause);
          }
        );
      }
    }
    if (card && ask.inboxRow !== undefined) {
      await tickCardRow(card, ask.inboxRow, "drafted").catch(
        (cause: unknown) => {
          logFailure("inbox tick", cause);
        }
      );
    }
  }
  return {
    drafted: true,
    to,
    cc: ask.cc ?? [],
    subject,
    body: fitted.body,
    threadId,
    inReplyTo,
    voice: style.state === "kept" ? "theirs" : "plain",
    fixed: fitted.fixed,
    saved,
  };
}

/** Their unsent drafts this asks about: by ref, or all of them since a time. */
export async function draftsFor(
  ctx: Pick<Ctx, "session">,
  input: {
    readonly refs?: readonly string[];
    readonly since?: Date | undefined;
  }
) {
  const turn = turnAttributes(ctx.session.auth);
  const userId = connectionOwner(ctx.session.auth);
  if (!turn || !userId) return [];
  return readWorkDrafts({
    userId,
    conversationId: turn.conversationId,
    ids: input.refs,
    since: input.since,
  });
}

/** The list a batch send asks about: each draft's recipients and its exact words. */
export function draftsListed(drafts: readonly WorkDraftRow[]) {
  return drafts
    .map((draft, at) =>
      [
        `${String(at + 1)}. To ${[...draft.to, ...draft.cc].join(", ")}`,
        `Subject: ${draft.subject}`,
        draft.body,
      ].join("\n")
    )
    .join("\n\n");
}

/** A draft whose send lost its answer (ONP10): it may have gone. */
const draftSendUnknownNote =
  "no answer came back to say whether this one went, so it may have; never say it was or was not sent, tell them to check their sent mail, and never send it again unless they ask after hearing this";

/** Each approved draft sent once, in its thread, its saved draft taken out after. */
export async function sendTheseDrafts(
  ctx: Ctx,
  drafts: readonly WorkDraftRow[]
) {
  const auth = ctx.session.auth.current;
  const userId = connectionOwner(ctx.session.auth);
  if (!auth || !userId)
    throw new Error("This only works for the person themselves.");
  const scope = scopeFromPrincipal(auth);
  const [{ market }, profile] = await Promise.all([
    resolveTurnRouting(ctx.session.auth),
    readUserProfile(scope),
  ]);
  const results: {
    readonly draftRef: string;
    readonly to: readonly string[];
    readonly sent: boolean;
    readonly note?: string;
  }[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- One at a time, so each is sent once and in order. */
  for (const draft of drafts) {
    if (!(await markWorkDraftSent(draft.id))) {
      results.push({
        draftRef: draft.id,
        to: draft.to,
        sent: false,
        note: "already sent",
      });
      continue;
    }
    const provider = draft.provider === "microsoft" ? "microsoft" : "google";
    try {
      const labelled = await asThirdPartyMessage({
        market,
        userId,
        recipients: [...draft.to, ...draft.cc],
        body: draft.body,
        userName: profile.firstName,
      });
      await sendGmail(
        ctx,
        {
          to: [...draft.to],
          cc: [...draft.cc],
          bcc: [],
          subject: draft.subject,
          body: labelled.body,
          threadId: draft.threadId ?? undefined,
          inReplyTo: draft.inReplyTo ?? undefined,
        },
        provider
      );
      await labelled.delivered();
      results.push({ draftRef: draft.id, to: draft.to, sent: true });
      if (draft.providerDraftId) {
        await withConnectedAccount(
          ctx,
          provider,
          "mail",
          "mail.draft",
          (stack, access, ctl) =>
            stack.mail.discardDraft
              ? stack.mail.discardDraft(
                  { access, draftId: draft.providerDraftId ?? "" },
                  ctl
                )
              : Promise.resolve()
        ).catch((cause: unknown) => {
          logFailure("draft discard", cause);
        });
      }
    } catch (cause) {
      logFailure("draft send", cause);
      // Unmarked either way, so their own next ask is what sends it: nothing of ours sends a draft
      // by itself. A lost answer (ONP10) may have sent it, and is said so.
      await unmarkWorkDraftSent(draft.id).catch(() => undefined);
      results.push({
        draftRef: draft.id,
        to: draft.to,
        sent: false,
        note: outcomeUnknown(cause)
          ? draftSendUnknownNote
          : "it did not go; nothing was sent for this one",
      });
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return results;
}
