/**
 * "Keep me signed in" (decision BW14): a site's sign-in taken from the browser only when the
 * person ticked the box on the phone, sealed in their vault, and put back into a later browser on
 * that site. Only where the market keeps sign-ins, and never on a site held back. The state goes
 * from the port to the vault and back to the port: no model ever reads it.
 */
import { productionComposition } from "@compose/production";
import { browserPurposeRefusal } from "@core/browser/live-policy";
import type { BrowserPort, SignInState } from "@core/ports/browser";
import type { Ctl } from "@core/ports/common";
import { readSignInSession, saveSignInSession } from "@db/services/vault";
import type { AccessScope } from "@shared/identity/access-scope";
import { auditLater, logFailure } from "@agent/lib/messaging/trace";

function originOf(address: string) {
  try {
    const url = new URL(address);
    return /^https?:$/u.test(url.protocol) ? url.origin : undefined;
  } catch {
    return undefined;
  }
}

async function keepsSignIns(market: string, origin: string) {
  const { plane } = await productionComposition.source.effective();
  const config = plane.markets[market];
  return (
    config !== undefined &&
    browserPurposeRefusal({ plane, now: Date.now() }, market, config, {
      kind: "keep_signed_in",
      origin,
    }) === undefined
  );
}

/** Seal this site's sign-in. Says whether it was kept; never throws at the person. */
export async function keepSignIn(input: {
  readonly port: BrowserPort;
  readonly ctl: Ctl;
  readonly scope: AccessScope;
  readonly sessionId: string;
  readonly pageUrl: string;
}) {
  const origin = originOf(input.pageUrl);
  if (!origin || !(await keepsSignIns(input.ctl.market, origin))) return false;
  try {
    const state = await input.port.exportSignIn(
      input.sessionId,
      origin,
      input.ctl
    );
    await saveSignInSession(input.scope, {
      origin,
      state: {
        origin: state.origin,
        cookies: [...state.cookies],
        localStorage: [...state.localStorage],
      },
      now: Date.now(),
    });
    auditLater({
      type: "vault.item_saved",
      actor: { kind: "user" },
      market: input.ctl.market,
      reasonCode: "signin_session",
    });
    return true;
  } catch (cause) {
    logFailure("keep sign-in", cause);
    return false;
  }
}

/** The sign-in kept for where a new browser opens, where the market still keeps sign-ins. */
export async function keptSignIn(
  scope: AccessScope,
  market: string,
  startUrl: string | undefined
): Promise<SignInState | undefined> {
  const origin = startUrl === undefined ? undefined : originOf(startUrl);
  if (!origin || !(await keepsSignIns(market, origin))) return undefined;
  try {
    return await readSignInSession(scope, origin, Date.now());
  } catch (cause) {
    logFailure("kept sign-in", cause);
    return undefined;
  }
}
