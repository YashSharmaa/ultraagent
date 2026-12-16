import { appCatalogue } from "@config/settings";
import type { AppCallPolicy, AppCatalogPort } from "@core/ports/apps";
import { appErrorCodes } from "@core/ports/apps";
import type { Ctl } from "@core/ports/common";
import { PortError } from "@core/ports/common";
import type { ConnectorProvider } from "@core/ports/connector";
import { connectorProviders } from "@core/ports/connector";
import type { PortGate } from "../gate";
import { connectorTermsOf, heldTerms } from "./connector-terms";

/** Every apps call needs the market's `appCatalogue` (deny by default; FD1 at `internal`). */
const action = { features: ["appCatalogue"] } as const;
/**
 * A tool run is a call on a person's own connected app, traced as one (RLY54): its span carries
 * its answer's size as an order of magnitude, as a read of their own mail does.
 */
const runAction = {
  features: ["appCatalogue"],
  span: "connector.call",
} as const;

const isProvider = (value: string): value is ConnectorProvider =>
  connectorProviders.some((provider) => provider === value);

/**
 * What one call may do in a market at this status (CMB1a): `founders-test` only at `internal`, the
 * strict mode everywhere else, an unknown status included. The adapter never reads the settings
 * file; this is the one place its policy is made, and a caller's own value is always replaced.
 */
export function appPolicyFor(status: string | undefined): AppCallPolicy {
  return {
    retention:
      status === "internal"
        ? appCatalogue.retention.byStatus.internal
        : appCatalogue.retention.byStatus.otherwise,
    injectionCheckOnResults: appCatalogue.hooks.injectionCheckOnResults,
    proof: appCatalogue.proof,
    maxResultChars: appCatalogue.maxResultChars,
    readScanBytes: appCatalogue.readScanBytes,
    relay: { checkTtlMs: appCatalogue.relay.checkTtlMs },
  };
}

const never: ReadonlySet<string> = new Set(appCatalogue.never);
const offered: ReadonlySet<string> = new Set(appCatalogue.offered);
const offeredAtInternal: ReadonlySet<string> = new Set(
  appCatalogue.offeredAtInternal
);
const ours: Readonly<Record<string, string>> = appCatalogue.ownAppsAtInternal;

/**
 * Apps whose connection here is read by our own adapters through the relay (OLK2): offered only
 * where that relay can serve, so a connection made here can do what we say it does once made.
 */
const relayedApps: ReadonlyMap<string, readonly ("mail" | "calendar")[]> =
  new Map([["outlook", ["mail", "calendar"]]]);

/**
 * Whether this app may be offered here now (CMB10, DCAT1, never Google): an app we have our own
 * connector for only at `internal`, and only while that connector cannot be used there; one our
 * own adapters read through the relay only while that relay can serve here (OLK2). Shared with the
 * connections gate, which serves an Outlook the catalogue holds only while this holds.
 */
export async function appOfferedHere(
  gate: Pick<PortGate, "marketStatus" | "available">,
  app: string,
  ctl: Ctl
) {
  if (never.has(app) || app.startsWith("google")) return false;
  const provider = ours[app];
  if (provider === undefined) {
    if (offered.has(app)) return true;
    // DCAT1: the wider list at `internal` alone, the founders' own testing (CMB1a).
    return (
      offeredAtInternal.has(app) && (await gate.marketStatus()) === "internal"
    );
  }
  if ((await gate.marketStatus()) !== "internal" || !isProvider(provider)) {
    return false;
  }
  // Ours first: the service's entry only while our own connector cannot be used here.
  if (await gate.available("connector", ctl, connectorTermsOf(provider))) {
    return false;
  }
  const relayed = relayedApps.get(app) ?? [];
  for (const port of relayed) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Two ports at most, and the first no says it.
    if (!(await gate.available(port, ctl, heldTerms(port, provider)))) {
      return false;
    }
  }
  return true;
}

/**
 * The apps port behind the gate (the apps plan 3.2). Every call is one chain call on the market's
 * `appCatalogue`; the app must be one this market may offer now (`offerable`), whatever the caller
 * named; and the call's policy comes from the market's status, never from the caller.
 */
export function gatedAppsPort(
  gate: Pick<PortGate, "call" | "marketStatus" | "available" | "releaseListed">
): AppCatalogPort {
  const policy = async () => appPolicyFor(await gate.marketStatus());
  const call = <T>(
    ctl: Ctl,
    invoke: (port: AppCatalogPort, watched: Ctl) => Promise<T>,
    how: typeof action | typeof runAction = action
  ) =>
    gate.call("apps", how, ctl, (port, _adapter, watched) =>
      invoke(port, watched)
    );

  /** Whether this app may be offered here now (CMB10, DCAT1, never Google). */
  const offerable = (app: string, ctl: Ctl) => appOfferedHere(gate, app, ctl);
  const mustOffer = async (app: string, ctl: Ctl) => {
    if (!(await offerable(app, ctl))) {
      throw new PortError(
        appErrorCodes.notOffered,
        "That app is not offered here."
      );
    }
  };

  return {
    listApps: async (ctl) => {
      const all = await call(ctl, (port, watched) => port.listApps(watched));
      const shown = await Promise.all(
        all.map((entry) => offerable(entry.app, ctl))
      );
      return all.filter((_entry, index) => shown[index] === true);
    },
    actionsOf: async (request, ctl) => {
      await mustOffer(request.app, ctl);
      return call(ctl, (port, watched) => port.actionsOf(request, watched));
    },
    describe: async (request, ctl) => {
      await mustOffer(request.app, ctl);
      return call(ctl, (port, watched) => port.describe(request, watched));
    },
    keyFields: async (request, ctl) => {
      await mustOffer(request.app, ctl);
      return call(ctl, (port, watched) => port.keyFields(request, watched));
    },
    // Under the market's own policy, as a press is, so a way the press would refuse is never one
    // a link is made for (SXSF-13). Only apps this market may offer now are asked about; any other
    // is left out of the answer, as the service leaves out one not on its list.
    connectWays: async (request, ctl) => {
      const shown = await Promise.all(
        request.apps.map((app) => offerable(app, ctl))
      );
      const apps = request.apps.filter((_app, index) => shown[index] === true);
      if (apps.length === 0) return [];
      const set = await policy();
      return call(ctl, (port, watched) =>
        port.connectWays({ apps, policy: set }, watched)
      );
    },
    startConnect: async (request, ctl) => {
      await mustOffer(request.app, ctl);
      const set = await policy();
      return call(ctl, (port, watched) =>
        port.startConnect({ ...request, policy: set }, watched)
      );
    },
    connectWithKey: async (request, ctl) => {
      await mustOffer(request.app, ctl);
      const set = await policy();
      return call(ctl, (port, watched) =>
        port.connectWithKey({ ...request, policy: set }, watched)
      );
    },
    completeConnect: (request, ctl) =>
      call(ctl, (port, watched) => port.completeConnect(request, watched)),
    shownAs: (request, ctl) =>
      call(ctl, (port, watched) => port.shownAs(request, watched)),
    run: async (request, ctl) => {
      await mustOffer(request.app, ctl);
      const set = await policy();
      return call(
        ctl,
        (port, watched) => port.run({ ...request, policy: set }, watched),
        runAction
      );
    },
    // Taking an account away and forgetting someone only take away, so they reach the listed
    // adapter whatever the market now allows, as a deletion from a store does (finding 83).
    disconnect: (request, ctl) =>
      gate.releaseListed("apps", ctl, (port) => port.disconnect(request, ctl)),
    forgetOwner: (request, ctl) =>
      gate.releaseListed("apps", ctl, (port) => port.forgetOwner(request, ctl)),
    retentionProof: async (_request, ctl) => {
      const set = await policy();
      return call(ctl, (port, watched) =>
        port.retentionProof({ policy: set }, watched)
      );
    },
  };
}
