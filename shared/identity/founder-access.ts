import { createHmac } from "node:crypto";
import { readEnvironmentVariable } from "@shared/environment/env/control-plane";
import {
  operatorCookie,
  operatorToken,
  sameText,
} from "@shared/identity/operator-access";
import type { readOperatorSession } from "@shared/identity/operator-access";

/**
 * A founder's own say on the operator console (the registry design's D1, step 2; decisions PRG117
 * to PRG121 and PRG125). The console's one shared token opens it, as before; a change to the prompt
 * registry there also takes one of the founders, proved by a six-digit code sent to their own chat,
 * which only the agent's server can send (`/account/ops/*` in `agent/channels/account.ts`). Three
 * signed values carry that between the two halves of the app, each under its own key, derived from
 * both `OPS_ACCESS_TOKEN` and the server's own sign-in secret, `BETTER_AUTH_SECRET`, which the web
 * app and the agent's server both hold and the token never gives. So whoever holds the token, as
 * every sitting does, still signs none of them, and a new token or a new secret ends every one:
 *
 * - the sitting's ticket, which a console page puts in its founder sign-in form, so the agent sends
 *   a code only for a browser that holds a sitting, and binds what it makes to that sitting;
 * - the founder's cookie, which the agent sets on `/ops` once the right code is typed: the sitting it
 *   belongs to, the founder's reference, and when it ends, never after the sitting does;
 * - a form's token, bound to the sitting, the founder, the artifact and the change, so a form drawn
 *   for one change, one artifact or one sitting asks for no other (cross-site request forgery). A
 *   lead on the console's waitlist page is an artifact of its own, `waitlist-lead/<l-ref>` (WLM35),
 *   and its blocked domains one together, `waitlist-domains` (WLA9).
 *
 * Nothing here holds the token, the secret, a number, a code or a chat's id. There is no table: a
 * value proves itself or is nothing. "Off" below means the console is off, or this server has no
 * secret of its own to sign with.
 */

/** As long as a sitting, at most, and never past the one it belongs to. */
const founderMs = operatorCookie.maxAgeSeconds * 1000;

export const founderCookie = {
  name: "ops_founder",
  path: "/ops",
  maxAgeSeconds: operatorCookie.maxAgeSeconds,
} as const;

/** The changes a founder's form may ask for. A kill stays a command (`pnpm ctl prompt kill`). */
export const founderChanges = [
  "propose",
  "approve",
  "activate",
  "rollback",
] as const;
export type FounderChange = (typeof founderChanges)[number];

/**
 * The changes a founder's form on `/ops/waitlist` may ask for (WLM35, WLA8, WLA9): invite a lead,
 * take one off the list, block or unblock one, or block or unblock an email domain. A closed list of
 * its own, so the registry's code never switches over them. A lead's change is drawn for
 * `waitlist-lead/<l-ref>`, a domain's typed on the page for `waitlist-domains`.
 */
export const waitlistChanges = [
  "invite",
  "remove",
  "block",
  "unblock",
  "block-domain",
  "unblock-domain",
] as const;
export type WaitlistChange = (typeof waitlistChanges)[number];

/**
 * How a founder's sign-in stands, as the agent sends the browser back to the console page with it:
 * closed codes the page has its own words for, so an address can say nothing else.
 */
export const founderSignInStates = [
  "code",
  "wrong",
  "gone",
  "locked",
  "busy",
  "number",
  "expired",
  "refused",
  "in",
] as const;
export type FounderSignInState = (typeof founderSignInStates)[number];

/** A founder's reference, as the agent makes it from their chat's identity: 16 hex. */
const founderRefPattern = /^[0-9a-f]{16}$/u;

const ticketPattern = /^t1\.(\d{13,16})\.([a-f0-9]{32})\.([A-Za-z0-9_-]{43})$/u;
const accessPattern =
  /^f1\.(\d{13,16})\.([a-f0-9]{32})\.([0-9a-f]{16})\.([A-Za-z0-9_-]{43})$/u;
const sittingIdPattern = /^[a-f0-9]{32}$/u;

const purposes = {
  ticket: "operator-founder-ticket-v1",
  access: "operator-founder-access-v1",
  form: "operator-founder-form-v1",
} as const;

/** As production's boot asks of it (`shared/environment/deployment.ts`). */
const shortestServerSecret = 32;

/**
 * The server's own sign-in secret, which signs every web session: production does not start
 * without one, and the console's token never gives it. Nothing while it is unset or too short to be
 * one, and then no founder has a say on this server (PRG125).
 */
function serverSecret() {
  const secret = readEnvironmentVariable("BETTER_AUTH_SECRET");
  return secret !== undefined && secret.trim().length >= shortestServerSecret
    ? secret
    : undefined;
}

/**
 * A signature over `body` under a key for one purpose alone, which takes the console's token and the
 * server's own secret both: the token, so a new one ends every value with the sittings; the secret,
 * so the token alone signs none (the cold check's forgery, PRG125). Nothing while either is missing.
 */
function macOf(purpose: keyof typeof purposes, body: string) {
  const token = operatorToken();
  const secret = serverSecret();
  if (token === undefined || secret === undefined) return undefined;
  const byToken = createHmac("sha256", token)
    .update(purposes[purpose])
    .digest();
  const key = createHmac("sha256", secret)
    .update(`${purposes[purpose]}\u0000`)
    .update(byToken)
    .digest();
  return createHmac("sha256", key).update(body).digest("base64url");
}

/** A sitting, as the operator session's cookie proves one. */
type Sitting = NonNullable<ReturnType<typeof readOperatorSession>>;

/** The ticket a console page hands its founder sign-in form, or nothing while it is off. */
export function sittingTicketOf(sitting: Sitting) {
  if (!sittingIdPattern.test(sitting.id)) return undefined;
  const body = `t1.${String(sitting.expiresAt)}.${sitting.id}`;
  const mac = macOf("ticket", body);
  return mac === undefined ? undefined : `${body}.${mac}`;
}

/** The sitting a ticket stands for, while it lasts, or nothing. */
export function readSittingTicket(
  value: string | null | undefined,
  now: number
): Sitting | undefined {
  const [, expires, id, given] = ticketPattern.exec(value ?? "") ?? [];
  if (expires === undefined || id === undefined || given === undefined) {
    return undefined;
  }
  const mac = macOf("ticket", `t1.${expires}.${id}`);
  if (mac === undefined || !sameText(given, mac)) return undefined;
  const expiresAt = Number(expires);
  return expiresAt > now && expiresAt <= now + founderMs
    ? { id, expiresAt }
    : undefined;
}

/**
 * The founder's cookie for this sitting: theirs for 30 minutes at most and never past the sitting.
 * Nothing while it is off, for a reference that is not one, or for a sitting that ended.
 */
export function mintFounderAccess(input: {
  readonly sitting: Sitting;
  readonly founder: string;
  readonly now: number;
}) {
  if (
    !founderRefPattern.test(input.founder) ||
    !sittingIdPattern.test(input.sitting.id)
  ) {
    return undefined;
  }
  const expiresAt = Math.min(input.now + founderMs, input.sitting.expiresAt);
  if (expiresAt <= input.now) return undefined;
  const body = `f1.${String(expiresAt)}.${input.sitting.id}.${input.founder}`;
  const mac = macOf("access", body);
  return mac === undefined
    ? undefined
    : {
        value: `${body}.${mac}`,
        expiresAt,
        maxAgeSeconds: Math.ceil((expiresAt - input.now) / 1000),
      };
}

/** The founder this cookie proves for this sitting, while it lasts, or nothing. */
export function readFounderAccess(
  value: string | undefined,
  sittingId: string,
  now: number
) {
  const [, expires, sitting, founder, given] =
    accessPattern.exec(value ?? "") ?? [];
  if (
    expires === undefined ||
    sitting === undefined ||
    founder === undefined ||
    given === undefined
  ) {
    return undefined;
  }
  const mac = macOf("access", `f1.${expires}.${sitting}.${founder}`);
  if (mac === undefined || !sameText(given, mac)) return undefined;
  // Another sitting's cookie is nobody's here, even with the same token behind both.
  if (!sameText(sitting, sittingId)) return undefined;
  const expiresAt = Number(expires);
  return expiresAt > now && expiresAt <= now + founderMs
    ? { founder, expiresAt }
    : undefined;
}

/** What a form's token is bound to. */
interface FormBinding {
  readonly sitting: string;
  readonly founder: string;
  readonly artifactId: string;
  readonly change: FounderChange | WaitlistChange;
}

/** The token a founder's form carries, or nothing while it is off. */
export function founderFormTokenOf(binding: FormBinding) {
  return macOf(
    "form",
    [binding.sitting, binding.founder, binding.artifactId, binding.change].join(
      "\u0000"
    )
  );
}

/** Whether a form's token is the one drawn for exactly this sitting, founder, artifact and change. */
export function isFounderFormToken(
  given: string | null | undefined,
  binding: FormBinding
) {
  const expected = founderFormTokenOf(binding);
  return (
    expected !== undefined &&
    given !== null &&
    given !== undefined &&
    sameText(given, expected)
  );
}
