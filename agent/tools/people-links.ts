/**
 * People messaging's link tools (PX2, PX8, PX9, PX13): a name people find them by, a request to
 * connect by name, named groups, and block, mute and remove. Every answer is in fixed words from
 * code, sent to their own chat here; the model only asks for them. A request answers in the same
 * words whoever is behind the name, so this result tells the model nothing more than the person
 * hears. Offered only in a person's own interactive turn in their direct chat (review A4), never to
 * a scheduled run, a worker or a subagent. Behind `peopleMessaging` (on for the founders at
 * `internal`, FD1), block, mute and remove included (PXI3).
 */
import { defineDynamic } from "eve/tools";
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import type { ButtonRows } from "@core/ports/channel";
import { people as settings } from "@config/settings";
import {
  changeGroup,
  changePerson,
  peopleCopy,
  peopleSaidNote,
  requestPerson,
  setAtName,
} from "@agent/lib/circles/people";
import { chatOf, sayIn } from "@agent/lib/circles/reach";
import { buyerOf } from "@agent/lib/commerce/buyer";
import { messagingAuthenticator } from "@agent/lib/messaging/attributes";
import { slotApproval } from "@agent/lib/messaging/taint";
import { taskWorkerIdentity } from "@agent/lib/orchestration/identity";
import { scheduledRunIdentity } from "@agent/lib/schedules/identity";
import { resolveModeTools, withSwitchOn } from "@agent/lib/turn-tools";
import { registeredTool, toolWords } from "@agent/lib/registry/define";
import {
  bareHandleWritten,
  readsAsHandle,
  handlesShownIn,
  handleWritten,
} from "@core/circles/names";
import { handleTemplatesOf } from "@core/circles/people-copy";
import { ownWordsOfBody } from "@core/turn/inbound-body";
import { db } from "@db";
import { bodiesOfTurn } from "@db/services/messaging";
import { recentInbound, recentOwnLines } from "@db/services/circles";

const peopleNameWords = toolWords("tool/people-name");
const peopleRequestWords = toolWords("tool/people-request");
const peopleGroupWords = toolWords("tool/people-group");
const peopleChangeWords = toolWords("tool/people-change");

type Ctx = ToolContext;

const notHere = {
  done: false,
  note: "This only works in their own chat with you, not in a group or a scheduled run.",
};

/** The person this turn is for, in their own direct chat, as a chat a line can go to. */
async function whose(ctx: {
  readonly session: { readonly auth: Ctx["session"]["auth"] };
}) {
  const { auth } = ctx.session;
  // A person's own interactive turn only (A4): a worker's or a routine's run started from one is
  // not, though it carries the turn as its initiator (decision PXI4).
  if (auth.current?.authenticator !== messagingAuthenticator) return undefined;
  if (taskWorkerIdentity(auth) || scheduledRunIdentity(auth)) return undefined;
  const found = buyerOf(auth);
  if (!found || found.turn.inGroup === true) return undefined;
  const chat = await chatOf(found.turn.conversationId);
  return chat && chat.userId === found.userId
    ? { chat, turnKey: found.turn.turnKey }
    : undefined;
}

/** What the model is told once the fixed words went: add nothing (PX15), in the registry's words. */
function saidNote(who: NonNullable<Awaited<ReturnType<typeof whose>>>) {
  return peopleSaidNote({ turnKey: who.turnKey, market: who.chat.market });
}

/** The fixed words, in their chat, as this call's answer. */
async function said(
  who: NonNullable<Awaited<ReturnType<typeof whose>>>,
  ctx: Ctx,
  text: string,
  buttons?: ButtonRows
) {
  if (text === "") return;
  await sayIn(who.chat, `people:${ctx.callId}`, text, {
    buttons,
    turnKey: who.turnKey,
  });
}

const nameSchema = z.object({
  name: z.string().min(1).max(40).describe(peopleNameWords.parameter("name")),
});

export const peopleName = registeredTool("tool/people-name", {
  availableInSubagents: false,
  inputSchema: nameSchema,
  approval: slotApproval<z.infer<typeof nameSchema>>("people-name", {
    ask: (input, notes) => `${notes} Make your handle ${input.name}?`.trim(),
  }),
  async execute(input, context) {
    const who = await whose(context);
    if (!who) return notHere;
    const result = await setAtName({
      chat: who.chat,
      raw: input.name,
      now: Date.now(),
    });
    await said(who, context, result.text, result.buttons);
    return { done: result.outcome === "set", note: await saidNote(who) };
  },
});

/**
 * The name a request is by, as the person wrote it (PX17): an "@" the model put in front of a plain
 * name ("add yash" called as "@yash") is not theirs, so the name is read as a plain one, which
 * reaches only someone already in their circle and is never a handle looked up (D1). Their own
 * words that hold the handle whole, "@" and all, keep it: this turn's, or their last few messages
 * here, so a "yes" to our offer to ask "@dhruv", or a typed answer to the approval, still asks by
 * the handle they gave (the cold check of 4 December 2026). Only ever their words, never ours: our
 * offer's "@" may be one the model added. A turn whose words cannot be read keeps the name as
 * called, as before.
 *
 * A handle typed as we show it, with no "@" (PX23), is a handle too: Telegram shows "yash.a" bare
 * (R5), so "add yash.a" asks by it where their own words hold it whole and it has a shape only a
 * handle has (`readsAsHandle`: a dot, an underscore or a digit), or our own lines in this chat
 * showed it as a handle (`handlesShownIn`). A plain first name is still not one.
 */
async function asTheyTyped(
  who: NonNullable<Awaited<ReturnType<typeof whose>>>,
  to: string
) {
  const called = to.trim();
  const bare = called.replace(/^@/u, "");
  const own = await ownWordsHere(who);
  if (own === undefined) return to;
  if (called.startsWith("@") && handleWritten(own, called)) return to;
  if (bare !== "" && bareHandleWritten(own, bare)) {
    if (
      readsAsHandle(bare, settings.names) ||
      (await shownHere(who)).has(bare.toLowerCase())
    ) {
      return `@${bare}`;
    }
  }
  return called.startsWith("@") ? bare : to;
}

/** Their own words this turn and in their last few messages here, or undefined where unread. */
async function ownWordsHere(
  who: NonNullable<Awaited<ReturnType<typeof whose>>>
) {
  const read = await Promise.all([
    bodiesOfTurn(db, who.turnKey),
    recentInbound(db, who.chat.conversationId),
  ]).catch(() => undefined);
  if (read === undefined) return undefined;
  const [turn, recent] = read;
  return [...turn, ...recent.map((row) => row.body)]
    .map(ownWordsOfBody)
    .join("\n");
}

/**
 * The name a request's approval judges (PX25): as they wrote it, so an "@" the model put before a
 * plain name, which the request drops (PX17), is not judged as a handle nobody here wrote. On a
 * session that has read something, "add asha" called as "@asha" asked "Ask @asha to connect?" and
 * a yes then got the not-found line: two messages, one naming a handle they never typed, for one
 * that says how connecting works. Only that "@" goes: an "@" their words hold stays, and a name
 * that is not in their words at all is held as before. A turn whose words cannot be read is judged
 * as called.
 */
async function judgedName(
  who: NonNullable<Awaited<ReturnType<typeof whose>>>,
  to: string
) {
  const called = to.trim();
  if (!called.startsWith("@")) return to;
  const own = await ownWordsHere(who);
  if (own === undefined || handleWritten(own, called)) return to;
  return called.replace(/^@/u, "");
}

/** The handles our own lines in this chat showed (PX23), read back by the copy that shows them. */
async function shownHere(who: NonNullable<Awaited<ReturnType<typeof whose>>>) {
  const [{ copy }, lines] = await Promise.all([
    peopleCopy(),
    recentOwnLines(db, who.chat.conversationId).catch(() => []),
  ]);
  return handlesShownIn(handleTemplatesOf(copy), lines);
}

const requestSchema = z.object({
  to: z.string().min(1).max(60).describe(peopleRequestWords.parameter("to")),
});

const slottedRequest = slotApproval<z.infer<typeof requestSchema>>(
  "people-request",
  {
    ask: (input, notes) => `${notes} Ask ${input.to} to connect?`.trim(),
  }
);

/** The slot approval, judging the name as the request will act on it (PX25, `judgedName`). */
export const requestApproval = {
  request: async (
    context: Parameters<(typeof slottedRequest)["request"]>[0]
  ): Promise<Awaited<ReturnType<(typeof slottedRequest)["request"]>>> => {
    const input = context.toolInput;
    const who = input === undefined ? undefined : await whose(context);
    if (input === undefined || who === undefined) {
      return slottedRequest.request(context);
    }
    const to = await judgedName(who, input.to);
    return slottedRequest.request(
      to === input.to ? context : { ...context, toolInput: { ...input, to } }
    );
  },
  prompt: slottedRequest.prompt,
};

export const peopleRequest = registeredTool("tool/people-request", {
  availableInSubagents: false,
  inputSchema: requestSchema,
  approval: requestApproval,
  async execute(input, context) {
    const who = await whose(context);
    if (!who) return notHere;
    const result = await requestPerson({
      chat: who.chat,
      words: await asTheyTyped(who, input.to),
      now: Date.now(),
    });
    await said(who, context, result.text, result.buttons);
    return { done: result.outcome === "sent", note: await saidNote(who) };
  },
});

const groupSchema = z.object({
  action: z
    .enum(["make", "add", "remove", "rename", "end", "leave"])
    .describe(peopleGroupWords.parameter("action")),
  group: z
    .string()
    .min(1)
    .max(40)
    .describe(peopleGroupWords.parameter("group")),
  members: z
    .array(z.string().min(1).max(60))
    .max(25)
    .optional()
    .describe(peopleGroupWords.parameter("members")),
  newName: z.string().min(1).max(40).optional(),
});

export const peopleGroup = registeredTool("tool/people-group", {
  availableInSubagents: false,
  inputSchema: groupSchema,
  approval: slotApproval<z.infer<typeof groupSchema>>("people-group", {
    ask: (input, notes) =>
      `${notes} ${input.action === "make" ? "Make" : "Change"} the group ${input.group}?`.trim(),
  }),
  async execute(input, context) {
    const who = await whose(context);
    if (!who) return notHere;
    const result = await changeGroup({
      chat: who.chat,
      action: input.action,
      group: input.group,
      members: input.members,
      newName: input.newName,
      now: Date.now(),
    });
    await said(who, context, result.text);
    return result.text === ""
      ? {
          done: false,
          note:
            result.note === "bad_name"
              ? "A group's name is letters, numbers and spaces, up to 40. Ask for another."
              : "Nothing was changed. Ask them which group or person they mean.",
        }
      : { done: result.done, note: await saidNote(who) };
  },
});

const changeSchema = z.object({
  person: z
    .string()
    .min(1)
    .max(60)
    .describe(peopleChangeWords.parameter("person")),
  action: z.enum(["block", "unblock", "mute", "unmute", "remove"]),
});

export const peopleChange = registeredTool("tool/people-change", {
  availableInSubagents: false,
  inputSchema: changeSchema,
  approval: slotApproval<z.infer<typeof changeSchema>>("people-change", {
    ask: (input, notes) =>
      `${notes} ${input.action[0]?.toUpperCase() ?? ""}${input.action.slice(1)} ${input.person}?`.trim(),
  }),
  async execute(input, context) {
    const who = await whose(context);
    if (!who) return notHere;
    const result = await changePerson({
      chat: who.chat,
      words: input.person,
      action: input.action,
      now: Date.now(),
    });
    await said(who, context, result.text, result.buttons);
    if (result.text !== "")
      return { done: result.done, note: await saidNote(who) };
    return {
      done: false,
      note:
        result.note?.startsWith("ask:") === true
          ? `More than one goes by that name: ${result.note.slice(4).replaceAll("|", ", ")}. Ask which one.`
          : `Nobody they're connected to is called ${input.person}. Ask who they mean.`,
    };
  },
});

/**
 * Offered where their market has people messaging on (`withSwitchOn`, every row carries the
 * switch). Where it is off, nothing is resolved, block and mute included: nothing travels there, so
 * there is nothing to block or mute (PXI3). Each call still runs only in their own turn (A4).
 */
export default defineDynamic((context) => {
  const found = buyerOf(context.session.auth);
  const tools = {
    "people-name": peopleName,
    "people-request": peopleRequest,
    "people-group": peopleGroup,
    "people-change": peopleChange,
  };
  return resolveModeTools(context, {
    interactive:
      found === undefined ? tools : withSwitchOn(found.turn.market, tools),
  });
});
