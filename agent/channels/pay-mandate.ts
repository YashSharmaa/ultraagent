/**
 * A payment permission's own page (agent protocols, P6; AP2 v0.2's non-agentic trusted surface;
 * decisions AGP8, AGP9, AGB-p6-p7-3). With `ap2Mandates` on in the person's market, a drafted
 * permission is turned on here and nowhere else: its chat is sent a link by code, and this page,
 * which our code writes, shows its limits as the desk keeps them and takes the yes.
 *
 * - `GET /pay/mandate/<token>`: the permission's limits, in `mandateSummary`'s words, with "Turn it
 *   on" and "Not now". A link preview's GET turns nothing on.
 * - `POST /pay/mandate`: the answer, from our own page only. "Turn it on" confirms exactly the
 *   terms the link was signed for, once; a permission whose terms changed since is refused.
 *
 * The token is the desk's own signed link (`core/pay-mandates/page.ts`): it names a draft, its terms
 * hash, the market and an end, and nobody. The page sits behind the market's `paymentRails` and
 * `ap2Mandates` switches, and the desk itself answers "off" until the founders' settings turn it
 * on, in test mode (BK13). Nothing here logs a token, a payee or an amount.
 */
import { defineChannel, GET, HEAD, POST } from "eve/channels";
import { agentProtocols } from "@config/settings";
import {
  mandatePageCrypto,
  paymentDeskFor,
  productionComposition,
} from "@compose/production";
import { featureOnIn } from "@core/control-plane/decide";
import { mandateSummary } from "@core/pay-mandates/copy";
import { readMandatePageToken } from "@core/pay-mandates/page";
import { db } from "@db";
import { takeRequestSlot } from "@db/services/request-windows";
import { publicOrigin } from "@shared/environment/origin";
import { sourceOf } from "@shared/identity/request-source";
import { mandateEndScreen, mandateScreen } from "@agent/lib/account/pages";
import { logFailure } from "@agent/lib/messaging/trace";

const { payments } = agentProtocols;
const noStore = { "cache-control": "no-store", pragma: "no-cache" };
const ended = (end: End) => mandateEndScreen(end, payments.mandatePageMinutes);

/** The desk for the link's market, where its switches stand on now; none where they do not. */
async function deskFor(market: string) {
  const { plane } = await productionComposition.source.effective();
  if (
    !featureOnIn(plane, market, "paymentRails") ||
    !featureOnIn(plane, market, "ap2Mandates")
  ) {
    return undefined;
  }
  const ctl = { market, signal: AbortSignal.timeout(10_000) };
  const stack = productionComposition.stackFor(market, { asDeployment: true });
  const desk = await paymentDeskFor(stack, ctl);
  return desk === undefined ? undefined : { desk, ctl };
}

type End = Parameters<typeof mandateEndScreen>[0];

const stop = (end: End) => ({ open: false, end }) as const;

/** What a token opens: the draft as it is kept now, or why there is nothing to show. */
async function opened(token: string) {
  const crypto = mandatePageCrypto();
  if (crypto === undefined) return stop("not_here");
  const read = readMandatePageToken(crypto, token, Date.now());
  if (!read.ok) return stop("gone");
  const held = await deskFor(read.market);
  if (held === undefined) return stop("not_here");
  const mandate = await held.desk.mandateById(read.mandateId);
  if (mandate === undefined) return stop("gone");
  if (mandate.status === "active") return stop("already");
  if (mandate.status !== "draft") return stop("gone");
  if (mandate.termsHash !== read.termsHash) return stop("changed");
  return { open: true, read, mandate, desk: held.desk } as const;
}

async function show(token: string, withBody: boolean) {
  const found = await opened(token);
  const response = !found.open
    ? ended(found.end)
    : mandateScreen({ summary: mandateSummary(found.mandate), token });
  return withBody
    ? response
    : new Response(null, {
        status: response.status,
        headers: response.headers,
      });
}

function fromOurPage(request: Request, origin: string | undefined) {
  const site = request.headers.get("sec-fetch-site");
  if (site === "cross-site" || site === "same-site") return false;
  const from = request.headers.get("origin");
  if (from === null) return site === "same-origin";
  return origin !== undefined && from === origin;
}

async function formOf(request: Request, cap = 2048) {
  const type = request.headers.get("content-type") ?? "";
  if (!type.startsWith("application/x-www-form-urlencoded")) return undefined;
  const text = await request.text().catch(() => "");
  if (text.length > cap) return undefined;
  return new URLSearchParams(text);
}

async function answer(request: Request) {
  if (!fromOurPage(request, publicOrigin())) {
    return new Response(null, { status: 403, headers: noStore });
  }
  const allowed = await takeRequestSlot(db, {
    ...payments.mandatePageLimit,
    door: "pay_mandate_page",
    source: sourceOf(request, "pay_mandate_page"),
    now: Date.now(),
  }).catch(() => false);
  if (!allowed) return new Response(null, { status: 429, headers: noStore });
  const form = await formOf(request);
  const said = form?.get("answer");
  if (said !== "confirm" && said !== "decline") return ended("gone");
  const found = await opened(form?.get("token") ?? "");
  if (!found.open) return ended(found.end);
  if (said === "decline") return ended("declined");
  const confirmed = await found.desk.confirmMandate({
    personRef: found.mandate.personRef,
    mandateId: found.mandate.id,
    termsHash: found.read.termsHash,
  });
  if (confirmed.kind === "active") return ended("on");
  if (confirmed.kind === "off") return ended("not_here");
  return ended(confirmed.why === "terms_changed" ? "changed" : "gone");
}

function guarded(run: () => Promise<Response>) {
  return run().catch((cause: unknown) => {
    logFailure("mandate page", cause);
    return new Response(null, { status: 500, headers: noStore });
  });
}

export default defineChannel({
  routes: [
    GET("/pay/mandate/:token", (_request, { params }) =>
      guarded(() => show(params.token ?? "", true))
    ),
    HEAD("/pay/mandate/:token", (_request, { params }) =>
      guarded(() => show(params.token ?? "", false))
    ),
    POST("/pay/mandate", (request) => guarded(() => answer(request))),
  ],
});
