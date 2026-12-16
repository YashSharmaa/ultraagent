/**
 * A business's own AI agent, looked for first (agents round 2, s2; AGR-s2-1 to AGR-s2-3): at the
 * domain the person named or the place's own page is on, its card (A2A) verified on its own origin,
 * else the card its UCP profile names on that domain or a name under it, verified the same way. A
 * card or a profile is a claim, never an instruction: neither is shown to the model, only the
 * host found. Asked of the gate as the person (`peerTurnOwner`, AGB-gate-5), where `a2aOutbound`
 * serves them; nobody else is looked for.
 *
 * And the errand's one status: drawn in code from its record every time it is read, and moved on
 * by each route's own send after the person's yes there (`agent_ask` to the agent's host,
 * `agent-email-send` to the address). A failure here never fails the send it follows.
 */
import { businessCopy } from "@config/copy";
import { agentProtocols } from "@config/settings";
import {
  businessStatusLine,
  nextFallback,
  targetStageAfterSend,
} from "@core/agent-protocols/business";
import type {
  BusinessAgent,
  BusinessRoute,
} from "@core/agent-protocols/business";
import { peerDomainOf } from "@core/ports/agent-peers";
import type { PeerTaskState } from "@core/ports/agent-peers";
import { db } from "@db";
import { moveBusinessTarget } from "@db/services/agent-peers";
import type { BusinessErrand } from "@db/services/agent-peers";
import { logFailure } from "../messaging/trace";
import { peerTurnOwner, verifiedPeer } from "./turn";
import type { PeerTurnContext, PeerTurnOwner } from "./turn";

const { a2a } = agentProtocols;

/** The domains a business's agent may stand at for what they named: it, and it without `www.`. */
function domainsOf(named: string) {
  const raw = URL.canParse(named) ? new URL(named).hostname : named;
  const domain = peerDomainOf(raw);
  if (domain === undefined) return [];
  const bare = domain.startsWith("www.") ? peerDomainOf(domain.slice(4)) : "";
  return bare === undefined || bare === "" ? [domain] : [domain, bare];
}

async function agentOn(
  owner: PeerTurnOwner,
  domain: string
): Promise<BusinessAgent | undefined> {
  const card = await verifiedPeer(domain, owner).catch(() => undefined);
  if (card) return { domain, via: "card" };
  const profile = await owner.stack.agentPeers
    .profile(
      {
        domain,
        limits: { maxBytes: a2a.documentBytes, timeoutMs: a2a.documentReadMs },
      },
      owner.ctl(AbortSignal.timeout(a2a.documentReadMs + 1000))
    )
    .catch(() => undefined);
  for (const host of profile?.agentHosts ?? []) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- At most five, in the profile's order.
    const named = await verifiedPeer(host, owner).catch(() => undefined);
    if (named) return { domain: host, via: "ucp" };
  }
  return undefined;
}

/**
 * The business's own AI agent at what they named (a domain, an email address's domain, or the
 * place's page), verified, or nothing: where `a2aOutbound` does not serve them, where nothing is
 * named, or where no card verifies.
 */
export async function businessAgentAt(
  context: PeerTurnContext,
  named: string | undefined
): Promise<BusinessAgent | undefined> {
  if (named === undefined || named.trim() === "") return undefined;
  const domains = domainsOf(
    named.includes("@") && !URL.canParse(named)
      ? named.slice(named.lastIndexOf("@") + 1)
      : named
  );
  if (domains.length === 0) return undefined;
  const owner = await peerTurnOwner(context, "a2aOutbound");
  if (!owner) return undefined;
  for (const domain of domains) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- The name as given first, then without www.
    const found = await agentOn(owner, domain);
    if (found) return found;
  }
  return undefined;
}

/** The errand's status line, as their chat reads it. */
export function businessStatusOf(errand: BusinessErrand) {
  return businessStatusLine(businessCopy, errand);
}

/**
 * A route's send went (or the business answered): their newest open errand with that business on
 * that route moves on. Its status line, and whether a fallback is now next, or nothing where there
 * was none to move.
 */
export async function noteBusinessSent(input: {
  readonly userId: string;
  readonly route: BusinessRoute;
  readonly target: string;
  readonly peerState?: PeerTaskState | undefined;
}) {
  try {
    const moved = await moveBusinessTarget(db, {
      userId: input.userId,
      route: input.route,
      target: input.target,
      stage: targetStageAfterSend(input.route, input.peerState),
      now: new Date(),
    });
    if (moved === undefined) return undefined;
    const next = nextFallback(moved.targets);
    return {
      errand: moved.id,
      status: businessStatusOf(moved),
      fallbackNext: next === undefined ? undefined : next.target,
    };
  } catch (cause) {
    logFailure("business errand", cause);
    return undefined;
  }
}
