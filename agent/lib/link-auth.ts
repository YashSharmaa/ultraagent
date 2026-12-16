import {
  ConnectionAuthorizationFailedError,
  ConnectionAuthorizationRequiredError,
  defineInteractiveAuthorization,
  type ConnectionPrincipal,
} from "eve/connections";
import {
  consumeLinkAuthorization,
  getLinkToken,
  LinkConnectionRequiredError,
  startLinkAuthorization,
} from "@db/services/auth/link";
import controlPlane from "@config/control-plane";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import { mintWebGrant } from "@db/services/web-grants";
import { publicWalletOrigin } from "@shared/environment/origin";
import { scopeFromPrincipal } from "@agent/lib/principal-scope";

function accountUserId(principal: ConnectionPrincipal) {
  // Scheduled workers and delivery-only reports cannot acquire wallet access.
  if (
    principal.type !== "user" ||
    !principal.id.startsWith("better-auth:") ||
    principal.attributes?.scheduleId
  ) {
    throw new ConnectionAuthorizationFailedError("link", {
      reason: "principal_required",
      retryable: false,
    });
  }
  scopeFromPrincipal(principal);
  return principal.id.slice("better-auth:".length);
}

async function getToken(principal: ConnectionPrincipal) {
  try {
    return await getLinkToken(accountUserId(principal));
  } catch (error) {
    if (error instanceof LinkConnectionRequiredError)
      throw new ConnectionAuthorizationRequiredError("link");
    throw error;
  }
}

export const linkAuth = defineInteractiveAuthorization<{ attempt: string }>({
  displayName: "Link wallet",
  getToken: ({ principal }) => getToken(principal),
  async startAuthorization({ principal, callbackUrl }) {
    const userId = accountUserId(principal);
    // The link opens a page of the web app, then `/api/link` and the wallet's return, so it goes
    // only where a phone can open all three: never behind a development ingress, which passes
    // none of the last two. Anywhere else nothing is started, and no link that could not open is
    // handed over (decisions LK6, AF12).
    const origin = publicWalletOrigin();
    if (origin === undefined) {
      throw new ConnectionAuthorizationFailedError("link", {
        reason: "no_public_address",
        retryable: false,
      });
    }
    const { attempt, expiresAt } = await startLinkAuthorization(
      userId,
      callbackUrl
    );
    // Nobody has a browser session to start this from, so the link is what opens one.
    const { token } = await mintWebGrant(db, {
      userId,
      target: `/api/link?attempt=${attempt}`,
      now: Date.now(),
    });
    return {
      challenge: {
        url: `${origin}/grant/${token}`,
        // The one-time acknowledgement, at connect, in config's words (legal review 2026-11-06).
        instructions: `Connect your Link wallet to continue. ${fillName(controlPlane, controlPlane.copy.commerce.walletAcknowledgement)}`,
        expiresAt,
      },
      resume: { attempt },
    };
  },
  async completeAuthorization({ principal, callback, resume }) {
    if (
      !resume ||
      callback.params.attempt !== resume.attempt ||
      !(await consumeLinkAuthorization(
        accountUserId(principal),
        resume.attempt
      ))
    ) {
      throw new ConnectionAuthorizationFailedError("link", {
        reason: "invalid_state",
        retryable: false,
      });
    }
    if (callback.params.error) {
      throw new ConnectionAuthorizationFailedError("link", {
        reason: "access_denied",
        retryable: false,
      });
    }
    return getToken(principal);
  },
});
