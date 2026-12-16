/**
 * The investor desk's reads of their own mailbox (8G): on a turn, through the turn's own gate and
 * grant, and off one, for a deck's job or a chase's watch, on the market's gated stack with their
 * grant renewed the same way. Nothing read is kept here.
 */
import type { ToolContext } from "eve/tools";
import { productionComposition } from "@compose/production";
import type { Ctl } from "@core/ports/common";
import type { ConnectorAbility } from "@core/ports/connector";
import {
  onConnectedAccount,
  withConnectedAccount,
} from "@agent/lib/google-workspace/client";

export type MailProvider = "google" | "microsoft";

export type InvestorCtx = Pick<
  ToolContext,
  "session" | "abortSignal" | "callId"
>;

type Execute<T> = Parameters<typeof withConnectedAccount<T>>[4];

/** One call on their mailbox, on this turn. */
export function onTheirMail<T>(
  ctx: InvestorCtx,
  provider: MailProvider,
  execute: Execute<T>,
  ability: ConnectorAbility = "mail.read"
) {
  return withConnectedAccount(ctx, provider, "mail", ability, execute);
}

/** The same with no turn running: a deck's own job, or the watch on a chase. */
export function offTurn<T>(
  input: {
    readonly userId: string;
    readonly market: string;
    readonly subjectHash: string;
    readonly provider: MailProvider;
    readonly ms: number;
  },
  execute: Execute<T>,
  ability: ConnectorAbility = "mail.read"
) {
  const ctl = (): Ctl => ({
    market: input.market,
    signal: AbortSignal.timeout(input.ms),
    correlationHash: input.subjectHash,
  });
  return onConnectedAccount<T>({
    userId: input.userId,
    provider: input.provider,
    stack: productionComposition.stackFor(input.market),
    ability,
    ctl,
    execute,
  });
}

/** Seconds since the epoch, as Gmail's `after:` takes them. */
export const afterSeconds = (ms: number) => String(Math.floor(ms / 1000));

/** "Rohan Das <rohan@startup.example>" as the name and the address. */
export function senderOf(from: string | undefined) {
  const raw = (from ?? "").trim();
  const address = (/<([^>]+)>/u.exec(raw)?.[1] ?? raw).trim().toLowerCase();
  const name = raw
    .replace(/<[^>]*>/u, "")
    .replaceAll('"', "")
    .trim();
  const domain = address.split("@")[1];
  return {
    address: address.includes("@") ? address : undefined,
    name: name === "" || name.includes("@") ? undefined : name,
    domain,
    /** As a card says it: "Rohan Das (startup.example)". */
    shown:
      name !== "" && !name.includes("@") && domain
        ? `${name} (${domain})`
        : address || "someone",
  };
}

export function receivedAt(date: string | undefined, fallback: number) {
  const at = Date.parse(date ?? "");
  return Number.isNaN(at) ? fallback : at;
}
