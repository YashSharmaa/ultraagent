/**
 * Everyone who stands at `internal` gets their own address, and is told it once (the founders,
 * 2026-11-25; AMH13, redone on positive proof by AMH19). This is the one-off backfill and the
 * acceptance step both, done the way this codebase does a step that needs the person: on their
 * next turn. A migration cannot do it, since a handle needs their name and the decision model's
 * reading of it (AMH11, AMH12). So on a turn of someone at `internal` who holds no address, one is
 * made from their own name; a tester the founders accepted (`pnpm ctl beta accept`) stands there
 * from the message that spends their place, so that turn is the first one it can be made on, and
 * the founders' first turn on this release is theirs.
 *
 * Telling it is the model's, in its own reply: while they have not been told, the turn's context
 * carries one short note asking it to mention the address once, naturally. No line of ours rides
 * the reply, so nothing here can go alone, go twice, stand for the turn's answer or change how a
 * turn ends. They count as told only on proof: words delivered to them that say that exact
 * address (`told.ts`, read on what landed). A turn that failed, said nothing, answered with a
 * reaction alone, or whose reply left it out keeps the note for the next turn; an answer of the
 * address tool's on the same turn is the same proof. Never in a group, a crisis, incognito or
 * before their age is known, never without a name to make it from, and nothing at all while the
 * reading of that name cannot run, so it is made on a later turn.
 */
import { productionComposition } from "@compose/production";
import { ownEntry } from "@core/control-plane/decide";
import { joinRegistered } from "@core/control-plane/registry/join";
import { slotFromStore } from "@core/control-plane/registry/slot-text";
import type { SlotText } from "@core/control-plane/registry/slot-text";
import type { RegistryView } from "@core/control-plane/registry/snapshot";
import { mailAddressOf } from "@core/turn/stored-forms";
import type { RegisteredText } from "@core/ports/registered-text";
import { db } from "@db";
import { addressOfUser } from "@db/services/agent-mail";
import { readUserProfile } from "@db/services/user-profile";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { logFailure, traceMetric } from "../messaging/trace";
import { addressFor, mailDoorDomain } from "./handles";

export interface AddressTurn {
  readonly userId: string;
  readonly market: string;
  readonly subjectHash: string;
  /** A room the agent is in: never there. */
  readonly inGroup: boolean;
  /** A crisis turn, held or referred: never then. */
  readonly crisis: boolean;
  /** Their age is not known yet, so the persona is off: never then. */
  readonly withoutPersona: boolean;
  /** Their chat is in incognito: never then. */
  readonly incognito: boolean;
  /** The turn's view of the prompt registry, which the note is filled from. */
  readonly prompts: RegistryView;
}

/** What the note's step came to, counted by code, never with the address. */
type Noted = "noted" | "no_name" | "unread";

/** Whether the address is on in this market: it stands at `internal` with `agentEmail` on (AMH10). */
async function onAtInternal(market: string) {
  const { plane } = await productionComposition.source.effective();
  const entry = ownEntry(plane.markets, market);
  return entry?.status === "internal" && entry.features.agentEmail === true;
}

/**
 * The note itself, for the model alone (`note/agent-mail.address`): the address, that it is theirs,
 * to say it once, and that mail is read only from their own addresses they name.
 */
export function addressNoteText(prompts: RegistryView, address: SlotText) {
  return prompts.text("note/agent-mail.address", { address });
}

/**
 * The note, with their address as slot text made where its parts were read, and that they can
 * write to it too, as a message (EMC8; `system/agent-mail.write-to-it`, joined as the registry's
 * words, PRG297).
 */
function noted(turn: AddressTurn, address: SlotText) {
  return {
    note: joinRegistered(
      [
        addressNoteText(turn.prompts, address),
        turn.prompts.text("system/agent-mail.write-to-it"),
      ],
      " "
    ),
    outcome: "noted" as const,
  };
}

async function noteFor(
  turn: AddressTurn
): Promise<{ readonly note?: RegisteredText; readonly outcome?: Noted }> {
  if (turn.inGroup || turn.crisis || turn.withoutPersona || turn.incognito) {
    return {};
  }
  if (!(await onAtInternal(turn.market))) return {};
  // Told already is the common turn, so it is read before the door is asked.
  const held = await addressOfUser(db, turn.userId);
  if (held?.toldAt) return {};
  const domain = await mailDoorDomain();
  if (domain === undefined) return {};
  // Their address as the store keeps its local part, at the door's own domain, in the one form an
  // address takes (`mailAddressOf`), made slot text where both are read (PRG210, PRG214): anything
  // else is no note, so nothing but an address fills the note's trusted slot.
  if (held !== undefined) {
    const kept = mailAddressOf(held.localPart, domain);
    return kept === undefined
      ? { outcome: "unread" }
      : noted(turn, slotFromStore(kept));
  }
  const profile = await readUserProfile(
    accessScopeForUser(`better-auth:${turn.userId}`)
  );
  // Made from their own name, so not before they have given one.
  if (!profile.firstName) return { outcome: "no_name" };
  const made = await addressFor({
    userId: turn.userId,
    market: turn.market,
    subject: turn.subjectHash,
    firstName: profile.firstName,
    lastName: profile.lastName ?? undefined,
  });
  if (made === undefined) return { outcome: "unread" };
  const address = mailAddressOf(made.localPart, domain);
  return address === undefined
    ? { outcome: "unread" }
    : noted(turn, slotFromStore(address));
}

/**
 * The note for this turn's context, while they hold an address they have not been told, making it
 * first where they hold none (AMH13, AMH19). Undefined on every other turn. Never throws: a step
 * that fails gives no note, and the next turn tries again.
 */
export async function addressNote(turn: AddressTurn) {
  try {
    const { note, outcome } = await noteFor(turn);
    if (outcome !== undefined) {
      traceMetric("agent_mail.address_told", 1, {
        market: turn.market,
        outcome,
      });
    }
    return note;
  } catch (cause) {
    logFailure("address note", cause);
    return undefined;
  }
}
