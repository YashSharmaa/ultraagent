import { registeredTool } from "../lib/tool-results";
import type { ApprovalPolicy } from "eve/tools/approval";
import { z } from "zod";
import { hostOfAddress, siteOf } from "@core/browser/domains";
import type { PersonalKind } from "@core/browser/steps";
import { readVaultItem } from "@db/services/vault";
import {
  currentPageOrigin,
  fillWithNativeAutofill,
  nativeAutofillTokens,
} from "../lib/autofill/native";
import type { AutofillClaim } from "../lib/autofill/protocol";
import { answeredHolding, askedHolding } from "../lib/commit";
import { browserWork, runOf } from "../lib/session";
import type { ownedBrowser } from "../lib/session";
import { standingBrowser } from "../lib/standing";
import { vaultAutofillProvider } from "../lib/autofill/provider";
import { materializeAutofillClaims } from "../lib/autofill/service";

const inputSchema = z.object({
  browserSessionId: z.string().trim().min(1).max(500),
  candidateId: z.string().trim().min(1).max(500),
});

const outputSchema = z.object({
  filledClaims: z.number().int().nonnegative(),
  kind: z.enum(["address", "contact", "login"]),
  origin: z.string(),
  success: z.literal(true),
});

type FillInput = z.infer<typeof inputSchema>;

/**
 * Which of their details a filled autofill token is, as share_details names them: a saved
 * contact's or address's fields are their name, email, phone, birthday and address. A login's are
 * not here: a login keeps its own question.
 */
const detailOfToken = new Map<string, PersonalKind>([
  ["name", "name"],
  ["email", "email"],
  ["tel", "phone"],
  ["bday-day", "birthday"],
  ["bday-month", "birthday"],
  ["bday-year", "birthday"],
  ["street-address", "address"],
  ["address-line1", "address"],
  ["address-line2", "address"],
  ["address-level1", "address"],
  ["address-level2", "address"],
  ["postal-code", "address"],
  ["country", "address"],
  ["country-name", "address"],
]);

/**
 * What this fill would put into the page, read the same way before the question and at the fill:
 * the saved item's kind, the page's origin now, and the values it would fill there.
 */
async function plannedFill(
  context: Parameters<typeof ownedBrowser>[0],
  input: FillInput,
  signal: AbortSignal | undefined
) {
  // Where the browser stands, checked before the page is read or filled (BW40).
  const { scope, port, ctl } = await standingBrowser(
    context,
    input.browserSessionId
  );
  const item = await readVaultItem(scope, input.candidateId);
  if (!item) throw new Error("The selected vault item was not found.");
  if (
    item.kind !== "address" &&
    item.kind !== "contact" &&
    item.kind !== "login"
  ) {
    throw new Error(
      "Native browser autofill supports only logins, contacts, and addresses."
    );
  }
  const kind = item.kind;
  const debugEndpoint = await port.debugEndpoint(input.browserSessionId, ctl);
  const origin = await currentPageOrigin({
    debugEndpoint,
    signal: signal ?? ctl.signal,
  });
  const surfaceKind =
    kind === "login"
      ? "credentials"
      : kind === "contact"
        ? "contact"
        : "postal-address";
  const tokens = nativeAutofillTokens[kind];
  const surface = {
    fields: tokens.map((token) => ({ score: 100, token })),
    id: surfaceKind,
    kind: surfaceKind,
  };
  const claims =
    kind === "login"
      ? undefined
      : await materializeAutofillClaims(
          scope,
          input.candidateId,
          { availableTokens: new Set(tokens), origin, surface },
          vaultAutofillProvider
        );
  return { scope, kind, origin, debugEndpoint, tokens, surface, claims };
}

/**
 * A saved contact or address goes into a site only under their yes to giving that site every
 * detail it would fill, through share_details' per-site question (C3F10, finding 236). Undefined
 * when that yes covers it; otherwise the site and the details share_details must ask for.
 */
function notShared(
  sessionId: string,
  origin: string,
  claims: readonly AutofillClaim[]
) {
  const site = siteOf(hostOfAddress(origin) ?? "");
  const needed = [
    ...new Set(
      claims.flatMap(({ token }) => {
        const detail = detailOfToken.get(token);
        // A token with no detail of theirs named for it is treated as their address: never
        // filled unasked.
        return [detail ?? "address"];
      })
    ),
  ];
  const shared = runOf(sessionId).shared[site] ?? [];
  return site !== "" && needed.every((detail) => shared.includes(detail))
    ? undefined
    : { site, needed };
}

const refusedWords = (missing: {
  site: string;
  needed: readonly PersonalKind[];
}) =>
  `Call share_details for ${missing.site} with details ${JSON.stringify(missing.needed)} first, then this again. Nothing was filled.`;

/** Asked, holding the browser for the answer (BA-HOLD-TIMEOUT). */
const askedHere = askedHolding<FillInput>((input) => input.browserSessionId);

/**
 * Every fill is irreversible, so it is asked every time (decision N1, tool-chokepoints). A saved
 * contact or address is refused before the question until share_details has their yes for this
 * page's site with every detail it would fill (C3F10, finding 236); with that yes it is asked as a
 * login is. A call, page or item that cannot be read here is asked about, and the fill checks the
 * share yes again itself, at the page it fills.
 */
const fillGate: ApprovalPolicy<FillInput> = async (context) => {
  const input = inputSchema.safeParse(context.toolInput);
  if (!input.success) return askedHere(context);
  const planned = await plannedFill(context, input.data, undefined).catch(
    () => undefined
  );
  if (planned?.claims === undefined) return askedHere(context);
  const missing = notShared(
    input.data.browserSessionId,
    planned.origin,
    planned.claims
  );
  return missing === undefined
    ? askedHere(context)
    : { type: "denied", reason: refusedWords(missing) };
};

export default registeredTool("tool/fill-from-vault", {
  inputSchema,
  outputSchema,
  // It puts what they saved into a site, in their name, so they say yes to each one; a contact or
  // an address also needs their share_details yes for that site first (C3F10).
  approval: {
    request: fillGate,
    prompt: () => "Okay to fill in your saved details on this page?",
  },
  execute(input, context) {
    return browserWork(async () => {
      // Its question held the browser for their answer, whatever the item, so the hold goes now
      // (BA-HOLD-TIMEOUT, KF7).
      await answeredHolding(context, input.browserSessionId);
      const planned = await plannedFill(context, input, context.abortSignal);
      // Read again at the fill: a page that moved to another site since is not covered (C3F10).
      const missing =
        planned.claims === undefined
          ? undefined
          : notShared(input.browserSessionId, planned.origin, planned.claims);
      if (missing !== undefined) throw new Error(refusedWords(missing));
      const claims =
        planned.claims ??
        (await materializeAutofillClaims(
          planned.scope,
          input.candidateId,
          {
            availableTokens: new Set(planned.tokens),
            origin: planned.origin,
            surface: planned.surface,
          },
          vaultAutofillProvider
        ));
      const result = await fillWithNativeAutofill({
        debugEndpoint: planned.debugEndpoint,
        claims,
        expectedOrigin: planned.origin,
        kind: planned.kind,
        signal: context.abortSignal,
      });

      return {
        filledClaims: result.filledClaims,
        kind: planned.kind,
        origin: result.origin,
        success: true as const,
      };
    });
  },
});
