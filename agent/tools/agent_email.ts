/**
 * The agent's own email address (decisions AM1 to AM14, AMH1 to AMH13). The person gets a
 * professional address on our domain, `<handle>.ua@`, only ever from the name they gave and read
 * by the decision model as theirs (AMH11, AMH12), which they can change in chat to another form of
 * that name and nothing else, to forward receipts, bookings and bills to, by hand or by a Gmail filter, says
 * which of their own addresses mail comes from, and can see and delete what was filed. The address
 * is guessable, so only the reading gate keeps strangers out (AMH5). Mail goes out from that
 * address only with their yes to the exact recipients and words, never to sell anything, always
 * with a line saying whose assistant sent it, and with a reply address of its own, so an answer
 * comes back to them in chat (AM12). What was filed came from other people's mail, replies
 * included, so reading it marks the turn.
 */
import { createHash } from "node:crypto";
import { defineDynamic } from "eve/tools";
import type { ToolContext } from "eve/tools";
import { z } from "zod";
import { formats } from "@core/ports/formats";
import { productionComposition } from "@compose/production";
import { promptsFor } from "@agent/lib/registry/call";
import controlPlane from "@config/control-plane";
import {
  isAddress,
  maskAddress,
  newReplyTag,
  normalizeAddress,
  replyAddress,
} from "@core/agent-mail/address";
import { ownEntry } from "@core/control-plane/decide";
import {
  filedFactsSchema,
  filedKinds,
  filedLine,
} from "@core/agent-mail/filing";
import { readsAsPromotion } from "@core/proactive/words";
import { thirdPartyAsk } from "@core/turn/disclosure";
import { fillName } from "@core/turn/entry";
import { localPartOfHandle, requestedHandle } from "@core/agent-mail/handle";
import { addressFor, handleChoicesOf } from "@agent/lib/agent-mail/handles";
import { recipientHashOf, senderHashOf } from "@agent/lib/agent-mail/inbound";
import { asConnectorRead } from "@agent/lib/google-workspace/read";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { slotApproval } from "@agent/lib/messaging/taint";
import {
  KeptOutError,
  KeptOutUnreadError,
  keptOutFirst,
  keptOutShown,
  keptOutStop,
  refuseKeptOut,
} from "@agent/lib/messaging/keep-out";
import { auditLater } from "@agent/lib/messaging/trace";
import { noteMeetSent } from "@agent/lib/a2a/find-time";
import { noteBusinessSent } from "@agent/lib/a2a/business";
import { scopeFromPrincipal } from "@agent/lib/principal-scope";
import { resolveTurnRouting } from "@agent/lib/turn-routing";
import { db } from "@db";
import {
  addSender,
  addressOfUser,
  claimAddress,
  deleteFiled,
  listFiled,
  listSenders,
  recordSent,
  removeSender,
} from "@db/services/agent-mail";
import { readUserProfile } from "@db/services/user-profile";
import { registeredTool } from "@agent/lib/registry/define";

async function personOf(ctx: Pick<ToolContext, "session">) {
  const auth = ctx.session.auth.current;
  if (!auth) throw new Error("An authenticated user is required.");
  const scope = scopeFromPrincipal(auth);
  const [{ market, correlationHash }, profile] = await Promise.all([
    resolveTurnRouting(ctx.session.auth),
    readUserProfile(scope),
  ]);
  return {
    // A contact belongs to an account, and a scope names a principal.
    userId: scope.userId.replace(/^better-auth:/u, ""),
    market,
    subject: correlationHash,
    firstName: profile.firstName ?? undefined,
    lastName: profile.lastName ?? undefined,
  };
}

async function domainNow() {
  const door = await productionComposition.openMailDoor();
  return door?.domain();
}

const addressSchema = z
  .string()
  .min(3)
  .max(254)
  .refine(isAddress, "Not an email address.");

export const agentEmailAddress = registeredTool("tool/agent-email-address", {
  inputSchema: z.object({}),
  async execute(_input, ctx) {
    const person = await personOf(ctx);
    const domain = await domainNow();
    if (!domain) {
      return {
        ready: false,
        note: "The email address isn't set up here yet, so there's nothing to forward to.",
      };
    }
    const address = await addressFor(person);
    if (!address) {
      // The reading of their name did not run, so nothing was made (AMH12, fail closed).
      return {
        ready: false,
        note: "Their address couldn't be set up just now. Nothing was made. Say so in a few words, and that it will be ready if they ask again in a moment.",
      };
    }
    // Told is marked only when a reply that says it reaches them (AMH19), never here.
    const senders = await listSenders(db, person.userId);
    return {
      ready: true,
      address: `${address.localPart}@${domain}`,
      acceptsMailFrom: senders.map((row) => row.masked),
      // The ones they said yes to writing from, in their chat (EMC14); any other is only to forward
      // from, until agent-email-allow asks them again.
      writesFrom: senders
        .filter((row) => row.writesAt !== null)
        .map((row) => row.masked),
      turnedAwaySoFar: address.turnedAway,
      // That they can write to it as well, as a message from them (EMC8).
      writing: (await promptsFor({ market: person.market })).text(
        "system/agent-mail.write-to-it"
      ).text,
      note:
        senders.length === 0
          ? "No address of theirs is listed yet, so nothing they forward will be read. Ask which address they forward from, in their own words, and add it."
          : senders.every((row) => row.writesAt !== null)
            ? "Only mail from these addresses is read."
            : "Only mail from these addresses is read. One listed but not in writesFrom is only to forward from: what they write from it is filed, not read as their message, until they want it to and agent-email-allow asks them about it again.",
    };
  },
});

const handleSchema = z.object({
  handle: z.string().trim().min(1).max(80).optional(),
});

export const agentEmailHandle = registeredTool("tool/agent-email-handle", {
  inputSchema: handleSchema,
  approval: slotApproval<z.infer<typeof handleSchema>>("agent-email-handle", {
    ask: (input, notes) =>
      input.handle === undefined
        ? notes
        : `Okay to change your assistant email to ${localPartOfHandle(requestedHandle(input.handle))}? ${notes}`.trim(),
  }),
  async execute(input, ctx) {
    const person = await personOf(ctx);
    const domain = await domainNow();
    if (!domain) {
      return {
        changed: false,
        note: "The email address isn't set up here yet, so there's nothing to change.",
      };
    }
    const addressOf = (local: string) => `${local}@${domain}`;
    // Only a form of their own name, read as theirs for sure (AMH11, AMH12): never free text.
    const choices = await handleChoicesOf(person);
    if (choices === undefined) {
      return {
        changed: false,
        note: "The forms of their name couldn't be checked just now. Nothing changed. Say so in a few words, and that they can ask again in a moment.",
      };
    }
    const offered = choices.map((each) => addressOf(each.localPart));
    const handle =
      input.handle === undefined ? undefined : requestedHandle(input.handle);
    const held = await addressOfUser(db, person.userId);
    if (handle !== undefined && held?.localPart === localPartOfHandle(handle)) {
      return {
        changed: false,
        address: addressOf(held.localPart),
        offered,
        note: "That's already their address.",
      };
    }
    const picked = choices.find((each) => each.handle === handle);
    if (picked === undefined) {
      if (offered.length === 0) {
        return {
          changed: false,
          offered,
          note: "No other form of the name they signed up with is free for an address, so it can't change. Nothing changed.",
        };
      }
      return {
        changed: false,
        offered,
        note:
          handle === undefined
            ? "These are the addresses it can change to, all from the name they signed up with. Offer them, in this order, and change it only to the one they pick."
            : "It can only be another form of the name they signed up with, never something else, so that one isn't possible. Nothing changed. Offer these, in this order, and change it only to the one they pick.",
      };
    }
    const claimed = await claimAddress(db, {
      userId: person.userId,
      market: person.market,
      localPart: picked.localPart,
    });
    if (claimed.outcome === "too_soon") {
      // One change per 30 days (AMH9): nothing moved.
      return {
        changed: false,
        tooSoon: true,
        changesFrom: claimed.changesFrom.toISOString().slice(0, 10),
        note: "They changed it in the last 30 days, and it can change once every 30 days. Nothing changed. Say from which day they can change it again.",
      };
    }
    if (claimed.outcome === "taken") {
      // Taken by a claim since it was offered: what is on offer now, all from their own name.
      const now = await handleChoicesOf(person);
      return {
        changed: false,
        taken: true,
        offered: (now ?? []).map((each) => addressOf(each.localPart)),
        note: "That one was taken a moment ago. Nothing changed. Offer these, in this order, and change it only to the one they pick.",
      };
    }
    if (claimed.outcome === "same") {
      return {
        changed: false,
        address: addressOf(claimed.localPart),
        note: "That's already their address.",
      };
    }
    if (claimed.outcome === "made") {
      // Their first address: told once a reply that says it reaches them (AMH19).
      return { changed: true, address: addressOf(claimed.localPart) };
    }
    auditLater({
      type: "agent_mail.address_changed",
      actor: { kind: "user" },
      subject: person.subject,
      market: person.market,
      reasonCode: "changed",
    });
    return {
      changed: true,
      address: addressOf(claimed.localPart),
      previous: addressOf(claimed.previous),
      previousReceivesUntil: claimed.receivesUntil.toISOString().slice(0, 10),
      note: "Their old address keeps receiving until that day, then stops. Mail is read only from their own listed addresses, as before, so tell them to update any forwarding filter to the new address.",
    };
  },
});

const senderSchema = z.object({ address: addressSchema });

export const agentEmailAllow = registeredTool("tool/agent-email-allow", {
  inputSchema: senderSchema,
  // It lets mail from that address speak to their agent as them, so it asks in their chat every
  // time, whatever the turn read or came from, a mail of theirs included (EMC14).
  approval: slotApproval<z.infer<typeof senderSchema>>("agent-email-allow", {
    always: true,
    ask: (input, notes) =>
      `Okay to treat ${normalizeAddress(input.address)} as your own address? I'll file what you forward from it, and anything you write to me from it will count as a message from you, with my answers emailed back to it. ${notes}`.trim(),
  }),
  async execute(input, ctx) {
    const person = await personOf(ctx);
    const added = await addSender(db, {
      userId: person.userId,
      senderHash: senderHashOf(input.address),
      masked: maskAddress(input.address),
    });
    if (added === "added" || added === "renewed") {
      auditLater({
        type: "agent_mail.sender_added",
        actor: { kind: "user" },
        subject: person.subject,
        market: person.market,
        reasonCode: added === "added" ? "listed" : "writes",
      });
    }
    return {
      result: added,
      note:
        added === "full"
          ? "Ten addresses is the most. One has to go first."
          : "That address is theirs now: what they forward from it is filed, and what they write to you from it is a message from them, answered here and by email back to it.",
    };
  },
});

export const agentEmailRemove = registeredTool("tool/agent-email-remove", {
  inputSchema: senderSchema,
  approval: slotApproval<z.infer<typeof senderSchema>>("agent-email-remove", {
    ask: (input, notes) =>
      `Okay to stop accepting mail from ${normalizeAddress(input.address)}, forwarded or written to me? ${notes}`.trim(),
  }),
  async execute(input, ctx) {
    const person = await personOf(ctx);
    const removed = await removeSender(
      db,
      person.userId,
      senderHashOf(input.address)
    );
    if (removed) {
      auditLater({
        type: "agent_mail.sender_removed",
        actor: { kind: "user" },
        subject: person.subject,
        market: person.market,
        reasonCode: "unlisted",
      });
    }
    return { removed };
  },
});

/**
 * What the model says of a reply's words, which are not kept (C3A3): where they went, and for a
 * reply told before its words came in the line (an old "Want the gist?"), the plain truth. Only
 * what happened to this one (C3V6): still to come while quiet hours or the cap hold it, and never
 * said where it was marked told with no line in the chat (dropped, as after a stop).
 */
function replyNote(
  plane: Awaited<
    ReturnType<typeof productionComposition.source.effective>
  >["plane"],
  row: {
    readonly facts: {
      readonly sender?: string | undefined;
      readonly subject?: string | undefined;
    };
    readonly notifiedAt: Date | null;
    readonly relayed: boolean;
  }
) {
  if (row.notifiedAt === null) {
    return "This reply has not reached them yet: it comes to them in the chat, with its words, once quiet hours or today's limit let it, within two days of arriving. Its words are not read back from here.";
  }
  const notKept = fillName(
    plane,
    plane.copy.agentMail.repliedNotKept
      .replaceAll("{{who}}", row.facts.sender ?? "Someone")
      .replaceAll("{{subject}}", row.facts.subject ?? "your email")
  );
  return row.relayed
    ? `Its words went to them in the chat when it came and are not kept here. If they ask what it said, point them to that message, or, if it came before replies were sent that way, say: ${notKept}`
    : `Its words never reached them in the chat and are not kept here. If they ask what it said, say: ${notKept}`;
}

export const filedList = registeredTool("tool/filed-list", {
  inputSchema: z.object({
    kind: z.enum(filedKinds).optional(),
    limit: z.number().int().min(1).max(25).default(10),
  }),
  async execute(input, ctx) {
    const person = await personOf(ctx);
    const [rows, { plane }] = await Promise.all([
      listFiled(db, {
        userId: person.userId,
        kind: input.kind,
        limit: input.limit,
      }),
      productionComposition.source.effective(),
    ]);
    const items = rows.flatMap((row) => {
      const parsed = filedFactsSchema.safeParse(row.facts);
      if (!parsed.success) return [];
      // A reply's words went to them in the chat and are kept only until then (C3A3, ruling R2),
      // so even one still waiting to be told is never read back from here.
      const { words: _words, ...facts } = parsed.data;
      return [
        {
          id: row.id,
          kind: row.kind,
          line: filedLine(row.kind, facts),
          ...facts,
          received: row.receivedAt.toISOString().slice(0, 10),
          note:
            row.kind === "reply"
              ? replyNote(plane, {
                  facts,
                  notifiedAt: row.notifiedAt,
                  relayed: row.relayed,
                })
              : undefined,
        },
      ];
    });
    return asConnectorRead(ctx, JSON.stringify({ items }), {
      issued: items.map((item) => item.id),
    });
  },
});

export const filedDelete = registeredTool("tool/filed-delete", {
  inputSchema: z.object({ id: formats.uuid() }),
  approval: slotApproval<{ readonly id: string }>("filed-delete", {
    ask: (_input, notes) =>
      `Okay to delete that from what I filed? ${notes}`.trim(),
  }),
  async execute(input, ctx) {
    const person = await personOf(ctx);
    return { deleted: await deleteFiled(db, person.userId, input.id) };
  },
});

/** How long a reply to a sent mail is taken: a host or a shop answers within days. */
const replyDays = 30;

const sendSchema = z.object({
  to: z.array(addressSchema).min(1).max(5),
  subject: z.string().min(1).max(200),
  body: z.string().min(1).max(10_000),
});
type Outgoing = z.infer<typeof sendSchema>;

/** The exact thing a yes was a yes to, and the key the vendor dedupes a retry on. */
function sendHash(callId: string, mail: Outgoing) {
  return createHash("sha256")
    .update(
      JSON.stringify({
        callId,
        to: mail.to.map(normalizeAddress).toSorted(),
        subject: mail.subject,
        body: mail.body,
      })
    )
    .digest("hex");
}

/** The line every mail from the address ends with, from config copy. */
function signatureFor(firstName: string | undefined) {
  const copy = controlPlane.copy.agentMail;
  return fillName(
    controlPlane,
    firstName
      ? copy.signature.replaceAll("{{user}}", firstName)
      : copy.signatureNoName
  );
}

export const agentEmailSend = registeredTool("tool/agent-email-send", {
  availableInSubagents: false,
  inputSchema: sendSchema,
  // It never passes `asThirdPartyMessage`, so their terms are read here, on the card and as it
  // goes (AE46).
  approval: keptOutFirst(
    slotApproval<Outgoing>("agent-email-send", {
      always: true,
      ask: (input, notes) =>
        [
          notes,
          thirdPartyAsk(
            { to: input.to, subject: input.subject, body: input.body },
            controlPlane.copy.thirdPartyAsk
          ),
        ]
          .filter((part) => part !== "")
          .join("\n\n"),
    }),
    (input) => ({
      subject: input.subject,
      body: input.body,
      fromTheirAddress: false,
      namesThem: "when_known",
    })
  ),
  async execute(input, ctx) {
    // Non-commercial only: an advert never goes from here, whoever asked (decision AM7).
    if (readsAsPromotion(`${input.subject}\n${input.body}`, "report")) {
      return {
        sent: false,
        note: "That reads as an advert or a promotion, and mail from this address is only ever personal. Nothing was sent.",
      };
    }
    const person = await personOf(ctx);
    try {
      await refuseKeptOut({
        userId: person.userId,
        outgoing: { subject: input.subject, body: input.body },
        shown: keptOutShown(ctx.callId),
      });
    } catch (error) {
      // Their terms unread holds the send as a stop note too, never a tool error (SAF33).
      if (
        error instanceof KeptOutError ||
        error instanceof KeptOutUnreadError
      ) {
        return keptOutStop(error);
      }
      throw error;
    }
    const [domain, address] = await Promise.all([
      domainNow(),
      addressOfUser(db, person.userId),
    ]);
    if (!domain || !address) {
      return {
        sent: false,
        note: "There's no assistant address to send from yet. Nothing was sent.",
      };
    }
    const key = sendHash(ctx.callId, input);
    const signature = signatureFor(person.firstName);
    // Its own reply address, the same on a retry of the same yes, so an answer finds them (AM12).
    const tag = newReplyTag(
      createHash("sha256").update(`reply:${key}`).digest()
    );
    const { plane } = await productionComposition.source.effective();
    const keptDays = Math.min(
      replyDays,
      ownEntry(plane.markets, person.market)?.retention.messagesDays ??
        replyDays
    );
    await recordSent(db, {
      userId: person.userId,
      tag,
      recipients: input.to.map(recipientHashOf),
      subject: input.subject.slice(0, 200),
      expiresAt: new Date(Date.now() + keptDays * 24 * 60 * 60 * 1000),
    });
    const sent = await productionComposition
      .stackFor(person.market)
      .agentMail.send(
        {
          from: {
            address: `${address.localPart}@${domain}`,
            name: person.firstName
              ? `${person.firstName}'s assistant`
              : `${controlPlane.product.name} assistant`,
          },
          to: input.to.map(normalizeAddress),
          subject: input.subject,
          text: `${input.body.trimEnd()}\n\n--\n${signature}`,
          replyTo: replyAddress(address.localPart, tag, domain),
          idempotencyKey: key,
        },
        {
          market: person.market,
          signal: AbortSignal.timeout(15_000),
          correlationHash: person.subject,
        }
      );
    // A find-time errand by email to one of these addresses moves on (AGR-s1-2).
    const moved = await Promise.all(
      input.to.map((to) =>
        noteMeetSent({
          userId: person.userId,
          route: "email",
          target: normalizeAddress(to),
        })
      )
    );
    const findTime = moved.find((line) => line !== undefined);
    // So does an errand with a business by email to one of them (AGR-s2-2).
    const errands = await Promise.all(
      input.to.map((to) =>
        noteBusinessSent({
          userId: person.userId,
          route: "email",
          target: normalizeAddress(to),
        })
      )
    );
    const business = errands.find((errand) => errand !== undefined);
    const done = { sent: true, id: sent.id, approvedAs: key.slice(0, 16) };
    const withMeet = findTime === undefined ? done : { ...done, findTime };
    return business === undefined ? withMeet : { ...withMeet, business };
  },
});

export default defineDynamic((context) =>
  resolveModeTools(context, {
    interactive: {
      "agent-email-address": agentEmailAddress,
      "agent-email-handle": agentEmailHandle,
      "agent-email-allow": agentEmailAllow,
      "agent-email-remove": agentEmailRemove,
      "agent-email-send": agentEmailSend,
      "filed-list": filedList,
      "filed-delete": filedDelete,
    },
    "scheduled-worker": {
      "filed-list": filedList,
    },
  })
);
