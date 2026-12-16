import { NextResponse } from "next/server";
import { ledgerKeyring } from "@app/_lib/ledger-keyring";
import { cameFromOurOwnPage, readFormPost } from "@app/_lib/public-form";
import { errorTagOf } from "@core/telemetry/sanitize";
import { db } from "@db";
import { appendAuditEvent } from "@db/services/audit/ledger";
import { takeRequestSlot } from "@db/services/request-windows";
import { founderCookie } from "@shared/identity/founder-access";
import {
  isOperatorToken,
  mintOperatorSession,
  operatorCookie,
  operatorToken,
} from "@shared/identity/operator-access";
import { sourceOf } from "@shared/identity/request-source";

/**
 * Signing in to the operator console and out of it. It changes no data: it sets a cookie, counts a
 * try and writes a row. A token anyone can guess at has a limit in front of it for one source and
 * for everyone, and only a try inside the limit writes a row, so a flood cannot fill the ledger.
 * Signing out ends a founder's say on the sitting too (decision PRG117). The console's two other
 * routes that are not a read are a founder's change to the prompt registry, on
 * `/ops/prompts/change/`, and a founder's invite or removal of a waitlist lead, on
 * `/ops/waitlist/change` (WLM35).
 */
const tryLimit = {
  windowMs: 15 * 60 * 1000,
  perSource: 5,
  perEveryone: 30,
} as const;

function seeOther(location: string) {
  return new NextResponse(null, { status: 303, headers: { location } });
}

async function record(
  type: "operator.signin" | "operator.signin_failed",
  sessionId: string | undefined,
  now: number
) {
  const keyring = ledgerKeyring();
  await appendAuditEvent(
    db,
    {
      type,
      // Without the ledger's key a row can still say this happened, and not which sitting.
      actor:
        keyring && sessionId !== undefined
          ? { kind: "operator", id: `ops:${sessionId}` }
          : { kind: "operator" },
    },
    { keyring, now: () => now }
  );
}

function signedOut() {
  const response = seeOther("/ops/login");
  for (const cookie of [operatorCookie, founderCookie]) {
    response.cookies.set({
      name: cookie.name,
      value: "",
      path: cookie.path,
      httpOnly: true,
      secure: true,
      sameSite: "strict",
      maxAge: 0,
    });
  }
  return response;
}

export async function POST(request: Request) {
  if (!operatorToken()) return new NextResponse(null, { status: 404 });
  if (!cameFromOurOwnPage(request)) {
    return new NextResponse(null, { status: 403 });
  }
  const form = await readFormPost(request);
  if (!form) return new NextResponse(null, { status: 400 });
  if (form.get("intent") === "sign_out") return signedOut();
  const now = Date.now();
  try {
    const allowed = await takeRequestSlot(db, {
      ...tryLimit,
      door: "ops_login",
      source: sourceOf(request, "ops_login"),
      now,
    });
    if (!allowed) {
      return new NextResponse("Too many tries. Wait a while and try again.", {
        status: 429,
        headers: { "retry-after": String(tryLimit.windowMs / 1000) },
      });
    }
    if (!isOperatorToken(form.get("token") ?? "")) {
      await record("operator.signin_failed", undefined, now);
      return seeOther("/ops/login?error=denied");
    }
    const session = mintOperatorSession(now);
    if (!session) return new NextResponse(null, { status: 404 });
    // No row, no session: every sitting has to be on the record from its first moment.
    await record("operator.signin", session.id, now);
    const response = seeOther("/ops");
    response.cookies.set({
      name: operatorCookie.name,
      value: session.value,
      path: operatorCookie.path,
      httpOnly: true,
      secure: true,
      sameSite: "strict",
      maxAge: operatorCookie.maxAgeSeconds,
    });
    return response;
  } catch (cause) {
    console.error(`[ops] could not sign in: ${errorTagOf(cause)}`);
    return new NextResponse(null, { status: 503 });
  }
}
