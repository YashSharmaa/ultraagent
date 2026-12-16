/**
 * A person's handle, only ever from their own name (AMH11), with the decision model as the
 * decision layer (AMH12): the forms their name gives go through the fixed lists, which only
 * pre-filter, and then one typed question each, all in one request; only a sure no is claimed, in
 * order, then the first of those with the smallest free number, and a word pair from our own list
 * when none is sure. A reading that fails or states no chance makes nothing, and the caller says so
 * or tries again later (fail closed). Used by the address tool, the change tool and the line that
 * tells someone their address the first time (AMH13).
 */
import { randomBytes } from "node:crypto";
import { turnPrompts } from "@agent/lib/registry/turn";
import { productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import {
  localPartOfHandle,
  nameForms,
  wordPairHandle,
} from "@core/agent-mail/handle";
import {
  handleReading,
  handleReadingMs,
} from "@core/agent-mail/handle-reading";
import { db } from "@db";
import {
  addressOfUser,
  ensureAddress,
  handlesOnOffer,
} from "@db/services/agent-mail";
import { logFailure } from "../messaging/trace";

/**
 * A readable word pair, for a name that gives no handle (AMH1). The pure module takes its
 * randomness from here: which two words, never random characters.
 */
function newWordPair() {
  return wordPairHandle(randomBytes(2));
}

export interface HandlePerson {
  readonly userId: string;
  readonly market: string;
  /** Their correlation hash, for the call's records, where the turn has one. */
  readonly subject?: string | undefined;
  readonly firstName?: string | undefined;
  readonly lastName?: string | undefined;
}

/**
 * The forms of their name read as one person's for sure, in order (AMH12): the lists' pre-filter,
 * then one question per form. Undefined where the reading did not run or stated no chance.
 */
async function namedHandlesOf(
  person: HandlePerson
): Promise<readonly string[] | undefined> {
  const forms = nameForms(
    { first: person.firstName, last: person.lastName },
    controlPlane.product.name
  );
  if (forms.length === 0) return [];
  // The whole name is asked beside its forms, in the same request (AMH22), as the words its forms
  // are built from alone (AMH24).
  try {
    // A registry this process cannot read is a reading that did not run: nothing is made.
    const prompts = await turnPrompts({ market: person.market });
    const reading = handleReading(prompts, forms, controlPlane.product.name, {
      first: person.firstName,
      last: person.lastName,
    });
    const result = await productionComposition
      .stackFor(person.market)
      .llm.decide(reading.request, {
        market: person.market,
        signal: AbortSignal.timeout(handleReadingMs),
        correlationHash: person.subject,
      });
    return reading.read(result.answers);
  } catch (cause) {
    logFailure("address reading", cause);
    return undefined;
  }
}

/**
 * The mail door's own domain, as the deployment set it up, the one the agent's own addresses are
 * at; nothing where the door is shut. A read for the address note's trusted slot (the registry
 * release's fix, decision PRG214), so the domain there is the door's, never a word of code's own.
 */
export async function mailDoorDomain() {
  return (await productionComposition.openMailDoor())?.domain();
}

/**
 * Their address, made the first time from their own name (AMH11, AMH12), or the one they hold.
 * Undefined only where none is held and the reading did not run: nothing is made then.
 */
export async function addressFor(person: HandlePerson) {
  const held = await addressOfUser(db, person.userId);
  if (held) return held;
  const named = await namedHandlesOf(person);
  if (named === undefined) return undefined;
  return ensureAddress(db, {
    userId: person.userId,
    market: person.market,
    name: { preferred: named, base: named[0] },
    wordPair: newWordPair,
    productName: controlPlane.product.name,
  });
}

/**
 * What they may change their handle to (AMH11): each form of their own name read as theirs for
 * sure and free now, and where the first of them is someone else's, it with the smallest free
 * number. Never free text, so a change to anything else is refused. Undefined where the reading did
 * not run.
 */
export async function handleChoicesOf(person: HandlePerson) {
  const named = await namedHandlesOf(person);
  if (named === undefined) return undefined;
  const held = await addressOfUser(db, person.userId);
  const offered = await handlesOnOffer(db, {
    forms: named,
    current: held?.localPart,
    productName: controlPlane.product.name,
  });
  return offered.map((handle) => ({
    handle,
    localPart: localPartOfHandle(handle),
  }));
}
