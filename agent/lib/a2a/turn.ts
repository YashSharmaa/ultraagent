/**
 * The person's own turn, for the tools that reach other agents (agent protocols, P4 and P5; agents
 * round 2, s1): who it is, where the switch is on and the gate serves them, asked as them
 * (`personsTurnStack`, AGB-gate-5), and another agent found and verified at the domain they named.
 * Shared by `agent/tools/agent_peers.ts` and `agent/tools/find_time.ts`, so both hold the same
 * person in the same way.
 */
import { agentProtocols } from "@config/settings";
import { featureOn } from "../commerce/buyer";
import { connectionOwner } from "../google-workspace/client";
import { inGroupChat } from "../messaging/attributes";
import { personsOwnTurn } from "../mcp/approval";
import { personsTurnStack } from "../turn-stack";

const { a2a } = agentProtocols;

export type PeerTurnContext = Parameters<typeof personsTurnStack>[0];

/**
 * The person, on their own turn in their own chat, where the switch is on and the gate serves
 * them, asked as them: with the stack and `ctl` every call of the tool makes, each carrying their
 * subject (`personsTurnStack`, AGB-gate-5). At `internal` and `beta` that is a founder or an
 * accepted tester (FD2, CBT1); anyone else, or a turn with no subject, is nobody here.
 */
export async function peerTurnOwner(context: PeerTurnContext, feature: string) {
  const { auth } = context.session;
  const turn = personsOwnTurn(auth);
  if (turn === undefined || inGroupChat(auth)) return undefined;
  if (!featureOn(turn.market, feature)) return undefined;
  const userId = connectionOwner(auth);
  if (!userId) return undefined;
  const asThem = await personsTurnStack(context);
  if (asThem?.routing.market !== turn.market) return undefined;
  if (!(await asThem.serves(feature))) return undefined;
  return {
    userId,
    market: turn.market,
    stack: asThem.stack,
    ctl: asThem.ctl,
    serves: asThem.serves,
  };
}

export type PeerTurnOwner = NonNullable<
  Awaited<ReturnType<typeof peerTurnOwner>>
>;

/** How much one read of another agent's card or key set may take. */
const peerDocumentLimits = {
  maxBytes: a2a.documentBytes,
  timeoutMs: a2a.documentReadMs,
};

/** Another agent's card at a domain, verified against a key set on that origin, as them. */
export function verifiedPeer(domain: string, owner: PeerTurnOwner) {
  return owner.stack.agentPeers.find(
    { domain, limits: peerDocumentLimits },
    owner.ctl(AbortSignal.timeout(a2a.documentReadMs * 2 + 2000))
  );
}
