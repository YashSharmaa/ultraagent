import type { AgentMailPort } from "@core/ports/agent-mail";
import type { PortGate } from "../gate";

/**
 * The agent's own address, per market (decisions AM1 to AM8). Reading a forwarded mail and
 * sending one each answer to the market's `agentEmail` feature and its kills on every call. The
 * webhook itself is verified at the deployment's mail door, before any market is known.
 */
export function gatedAgentMailPort(
  gate: PortGate
): Omit<AgentMailPort, "receiveWebhook"> {
  return {
    // The domain says nothing about anyone, so it needs no market: it is only read here.
    domain: () => undefined,
    fetchInbound: (id, ctl) =>
      gate.call(
        "agent-mail",
        { features: ["agentEmail"] },
        ctl,
        (port, _adapter, watched) => port.fetchInbound(id, watched)
      ),
    proveAuthorship: (id, ctl) =>
      gate.call(
        "agent-mail",
        { features: ["agentEmail"] },
        ctl,
        (port, _adapter, watched) => port.proveAuthorship(id, watched)
      ),
    fetchAttachment: (request, ctl) =>
      gate.call(
        "agent-mail",
        { features: ["agentEmail"] },
        ctl,
        (port, _adapter, watched) => port.fetchAttachment(request, watched)
      ),
    send: (mail, ctl) =>
      gate.call(
        "agent-mail",
        { features: ["agentEmail"] },
        ctl,
        (port, _adapter, watched) => port.send(mail, watched)
      ),
  };
}
