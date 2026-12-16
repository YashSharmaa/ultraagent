import { defineChannel, GET } from "eve/channels";
import { productionComposition } from "@compose/production";
import {
  adapterRecords,
  publicStatement,
} from "@core/compliance/public-record";
import type { PublicStatement } from "@core/compliance/public-record";
import type { PolicyWorld } from "@core/control-plane/decide";
import { errorTagOf } from "@core/telemetry/sanitize";
import { db } from "@db";
import { takeRequestSlot } from "@db/services/request-windows";
import { readCrisisCountReview } from "@db/services/telemetry";
import {
  holdsOperatorBearer,
  operatorToken,
} from "@shared/identity/operator-access";
import { sourceOf } from "@shared/identity/request-source";

/**
 * What the web app's public record and operator console ask this server, because adapters'
 * declarations live behind the composition root, and it is this process that is really running
 * them. Neither changes anything but a count of tries and the ledger. A server that cannot read
 * its plane says so, and a page never guesses.
 */
const noStore = { "cache-control": "no-store" };

/**
 * Anyone can try a token here, so this has a limit of its own, as signing in does. The console's
 * own reads count too, which is why it is higher than the limit on signing in.
 */
const bearerLimit = {
  door: "record_adapters",
  windowMs: 15 * 60 * 1000,
  perSource: 60,
  perEveryone: 120,
} as const;

async function answerFrom(
  work: (
    world: PolicyWorld
  ) => PublicStatement | ReturnType<typeof adapterRecords>
) {
  try {
    const world = await productionComposition.world();
    return Response.json(work(world), { headers: noStore });
  } catch (cause) {
    console.error(`[record] could not read the plane: ${errorTagOf(cause)}`);
    return new Response(null, { status: 503, headers: noStore });
  }
}

export default defineChannel({
  routes: [
    // Public, as what it says is published. Nothing on it is about anyone.
    GET("/record/statement", async () => answerFrom(publicStatement)),
    // How many crisis referrals went out in the last whole year, which some states ask to be
    // published. A state and a number each, so nothing on it is about anyone, and only what a
    // person has looked at: `pnpm ctl crisis-report --year <yyyy> --reviewed-by "..."`.
    GET("/record/crisis-counts", async () => {
      const year = new Date().getUTCFullYear() - 1;
      try {
        const review = await readCrisisCountReview(db, year);
        return Response.json(
          review
            ? {
                reviewed: true,
                year,
                total: review.total,
                states: review.states,
              }
            : { reviewed: false, year },
          { headers: noStore }
        );
      } catch (cause) {
        console.error(`[record] could not read counts: ${errorTagOf(cause)}`);
        return new Response(null, { status: 503, headers: noStore });
      }
    }),
    // For the console, which holds the token. With none set, this does not exist. Whoever
    // holds it can read this with no page in between, so this read goes on the ledger too.
    GET("/record/adapters", async (request) => {
      if (!operatorToken()) return new Response(null, { status: 404 });
      const authorization = request.headers.get("authorization");
      // Asking with nothing is no guess, so it costs nobody a try and writes nothing.
      if (authorization === null) return new Response(null, { status: 401 });
      const { ledger } = productionComposition;
      try {
        const allowed = await takeRequestSlot(db, {
          ...bearerLimit,
          source: sourceOf(request, bearerLimit.door),
          now: Date.now(),
        });
        if (!allowed) {
          return new Response(null, {
            status: 429,
            headers: {
              "retry-after": String(bearerLimit.windowMs / 1000),
              ...noStore,
            },
          });
        }
        if (!holdsOperatorBearer(authorization)) {
          await ledger.require({
            type: "operator.signin_failed",
            actor: { kind: "operator" },
            reasonCode: "ops.record_adapters",
          });
          return new Response(null, { status: 401 });
        }
        await ledger.require({
          type: "operator.audit_read",
          actor: { kind: "operator" },
          reasonCode: "ops.record_adapters",
        });
      } catch {
        return new Response(null, { status: 503, headers: noStore });
      }
      return answerFrom(adapterRecords);
    }),
  ],
});
