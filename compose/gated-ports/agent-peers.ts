import type { AgentPeersPort } from "@core/ports/agent-peers";
import type { PortGate } from "../gate";

/**
 * Other agents over A2A (agent protocols, P4 and P5). Finding an agent and sending it a message
 * run only where a market has `a2aOutbound` on, and proving an inbound caller's origin only where
 * the handle owner's market has `a2aInbound` on, each by the first adapter the market may use and
 * its data policy (AGP2).
 */
export function gatedAgentPeersPort(gate: PortGate): AgentPeersPort {
  return {
    find: (request, ctl) =>
      gate.call(
        "agent-peers",
        { features: ["a2aOutbound"] },
        ctl,
        (port, _adapter, watched) => port.find(request, watched)
      ),
    // A business's commerce profile is read only where finding an agent is (agents round 2, s2).
    profile: (request, ctl) =>
      gate.call(
        "agent-peers",
        { features: ["a2aOutbound"] },
        ctl,
        (port, _adapter, watched) => port.profile(request, watched)
      ),
    ask: (request, ctl) =>
      gate.call(
        "agent-peers",
        { features: ["a2aOutbound"] },
        ctl,
        (port, _adapter, watched) => port.ask(request, watched)
      ),
    verifyCaller: (request, ctl) =>
      gate.call(
        "agent-peers",
        { features: ["a2aInbound"] },
        ctl,
        (port, _adapter, watched) => port.verifyCaller(request, watched)
      ),
  };
}
