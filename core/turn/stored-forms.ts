/**
 * What a store kept, in the one form a trusted slot of a turn's note takes each (the registry
 * release, decision PRG210): a tool's name as an identifier, an address as an address, an account's
 * abilities as their closed codes. A value in any other form reads as nothing. A form is not where
 * words come from, so each is applied where the store is read (`offeredToolOf` in
 * `db/services/offers.ts`), or held by the lint to arguments that are reads themselves
 * (`mailAddressOf`, a shaper in `slotSourceReads`); only the closed codes stand as a read on their
 * own (its fix, PRG214). Pure.
 */
import { connectorAbilities } from "../ports/connector";

/** A tool's name, as the tools table writes one: lower-case letters, digits, `_` and `-`. */
const toolName = /^[a-z0-9][a-z0-9_-]{0,63}$/u;

/** An email address with no space or line in it, as the agent's own address is written. */
const mailAddress = /^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,189}$/u;

/** The tool an offer that the store kept names, or nothing where its name is not one. */
export function toolNameOf(offer: {
  readonly tool?: string | null | undefined;
}) {
  const tool = offer.tool ?? undefined;
  return tool !== undefined && toolName.test(tool) ? tool : undefined;
}

/** The agent's own address, its local part as the store keeps it at the mail door's domain. */
export function mailAddressOf(localPart: string, domain: string) {
  const address = `${localPart}@${domain}`;
  return mailAddress.test(address) ? address : undefined;
}

/**
 * What an account allows, as the store keeps it: the closed codes of `connectorAbilities`, joined
 * as the resume note says them. A code that is not one is left out, so only codes come out.
 */
export function abilityCodesOf(abilities: readonly string[]) {
  return abilities
    .filter((code) => connectorAbilities.some((known) => known === code))
    .join(", ");
}
