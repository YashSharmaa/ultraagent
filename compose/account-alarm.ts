/**
 * The vendor account alarm's wiring (decisions BAL1 to BAL6, RAP1 to RAP4): which vendor account
 * an adapter calls on, from `config/costs.ts`, by the host where it spends more than one; which
 * ports the running plane uses that account for; and the one mail, through the same mail door the
 * operators' pages use (`alerts@<domain>`, the status page's own mail port), to the one address
 * `accountAlarm.mailTo` holds. The alarm itself, its bound and its words, is
 * `core/proactive/account-alarm.ts`; which mail went is claimed in the database (RAP4).
 */
import { costs } from "@config/costs";
import { chainCandidates } from "@core/control-plane/decide";
import type { ControlPlane, PortId } from "@core/control-plane/types";
import type { AgentMailPort } from "@core/ports/agent-mail";
import { createAccountAlarm } from "@core/proactive/account-alarm";
import type { AccountAlarmClaims } from "@core/proactive/account-alarm";

const mailMs = 15_000;

function costOf(adapter: string) {
  return Object.hasOwn(costs.adapters, adapter)
    ? costs.adapters[adapter]
    : undefined;
}

/**
 * The vendor account an adapter calls on, only where it is the deployment's own key: the one whose
 * key a call to `host` spends, where the adapter names that host as another vendor's (RAP3).
 */
export function vendorAccountOf(adapter: string, host?: string) {
  const entry = costOf(adapter);
  if (entry?.credential !== "deployment") return undefined;
  const accounts = entry.accounts ?? {};
  return host !== undefined && Object.hasOwn(accounts, host)
    ? accounts[host]
    : entry.vendor;
}

/** Every vendor account an adapter spends: its own, and each other host's it names (RAP3). */
function accountsOf(adapter: string) {
  const entry = costOf(adapter);
  if (entry?.credential !== "deployment") return [];
  return [entry.vendor, ...Object.values(entry.accounts ?? {})];
}

/** The ports some market's chain on this plane reaches that vendor's account through. */
export function vendorPortsOn(
  plane: ControlPlane | undefined,
  registry: readonly { readonly id: string; readonly port: PortId }[],
  vendor: string
): readonly PortId[] {
  if (plane === undefined) return [];
  const markets = Object.keys(plane.markets);
  const ports = new Set<PortId>();
  for (const definition of registry) {
    if (ports.has(definition.port)) continue;
    if (!accountsOf(definition.id).includes(vendor)) continue;
    const listed = markets.some((market) =>
      chainCandidates(plane, market, definition.port).some(
        (candidate) => candidate.adapter === definition.id
      )
    );
    if (listed) ports.add(definition.port);
  }
  return [...ports];
}

/** The alarm for this process, mailing through the operators' mail door. */
export function operatorAccountAlarm(input: {
  readonly mailTo: string;
  readonly quietMinutes: number;
  readonly registry: readonly { readonly id: string; readonly port: PortId }[];
  readonly plane: () => ControlPlane | undefined;
  readonly mail: () => Promise<
    { readonly port: Pick<AgentMailPort, "send" | "domain"> } | undefined
  >;
  readonly productName: string;
  readonly now: () => number;
  /** Which mail went, in the database every process reads (`accountAlarmClaims`, RAP4). */
  readonly claims: AccountAlarmClaims;
  readonly log?: ((line: string) => void) | undefined;
}) {
  return createAccountAlarm({
    mailTo: input.mailTo,
    claims: input.claims,
    quietMs: input.quietMinutes * 60_000,
    vendorOf: vendorAccountOf,
    portsOf: (vendor) => vendorPortsOn(input.plane(), input.registry, vendor),
    now: input.now,
    log: input.log,
    send: async (to, mail) => {
      const door = await input.mail();
      const domain = door?.port.domain();
      if (!door || !domain) {
        throw new Error("No mail door serves this deployment.");
      }
      await door.port.send(
        {
          from: {
            address: `alerts@${domain}`,
            name: `${input.productName} alerts`,
          },
          to: [to],
          subject: mail.subject,
          text: mail.text,
          idempotencyKey: mail.idempotencyKey,
        },
        { market: "deployment", signal: AbortSignal.timeout(mailMs) }
      );
    },
  });
}
