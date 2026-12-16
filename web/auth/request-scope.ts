import { headers } from "next/headers";
import { cache } from "react";
import { db } from "@db";
import { getAuthSession } from "@db/services/auth/session";
import { sessionConfirmed } from "@db/services/confirmations";
import {
  accessScopeForUser,
  type AccessScope,
} from "@shared/identity/access-scope";

/** The cookie that carries the code a just-opened session shows, until its owner sends it. */
export const confirmCodeCookie = "oi_confirm_code";

/**
 * Who this browser is, from a session a one-time link opened. A link can be forwarded, so a
 * session counts only once the code it showed has arrived in its owner's own chat. Until then it
 * is `UnconfirmedError`, which a page shows the code for and anything else treats as signed out.
 */
export const requireRequestScope = cache(async (): Promise<AccessScope> => {
  const session = await getAuthSession(await headers());
  if (!session) throw new UnauthenticatedError();
  if (!(await sessionConfirmed(db, session.session.id))) {
    throw new UnconfirmedError(session.user.id);
  }
  return accessScopeForUser(`better-auth:${session.user.id}`);
});

export class UnauthenticatedError extends Error {
  constructor() {
    super("Sign in to continue.");
    this.name = "UnauthenticatedError";
  }
}

/** A session a link opened, still waiting for its code to arrive in its owner's chat. */
export class UnconfirmedError extends UnauthenticatedError {
  readonly userId: string;

  constructor(userId: string) {
    super();
    this.name = "UnconfirmedError";
    this.userId = userId;
  }
}
