import { NextResponse } from "next/server";
import { ledgerKeyring } from "@app/_lib/ledger-keyring";
import { cameFromOurOwnPage, readFormPost } from "@app/_lib/public-form";
import { promptSeeds } from "@config/prompts/seeds";
import {
  artifactIdPattern,
  consoleActorOf,
} from "@core/control-plane/registry/types";
import { errorTagOf } from "@core/telemetry/sanitize";
import { db } from "@db";
import {
  activatePromptChange,
  approvePromptChange,
  PromptChangeRefused,
  proposePromptChange,
  rollBackPromptChange,
} from "@db/services/registry-change";
import {
  founderChanges,
  isFounderFormToken,
} from "@shared/identity/founder-access";
import type { FounderChange } from "@shared/identity/founder-access";
import { operatorToken } from "@shared/identity/operator-access";
import { readConsoleFounder } from "../../../_lib/founder";
import { sealNotice } from "../../../_lib/notice";
import type { Notice } from "../../../_lib/notice";
import { readRunningRegistry } from "../../_lib/running";

/**
 * The prompt registry's changes from the operator console (the registry design's D1, step 2;
 * decisions PRG117 to PRG121): propose, approve, activate and roll back, on `/ops/prompts/<id>`'s own
 * forms, POST alone, and the console's only route that changes anything but a sign-in. In order, and
 * failing closed at each: the console exists; the artifact has a seed; the post came from our own
 * origin; the operator's sitting (`OPS_ACCESS_TOKEN`, as for every page); a founder signed in to
 * this sitting with the code their own chat was sent; the form's token, drawn for this sitting,
 * founder, artifact and change; the ledger's keys, so the change names the founder on it. The
 * change is then `db/services/registry-change.ts`'s, the same function `pnpm ctl prompt` calls, with
 * the founder's console name as its actor, its audit row and its `registry.*` ledger row in one
 * transaction. A kill stays a command. The answer is the page again, with what came of it sealed
 * into its address.
 */

/** A whole seed file, as a form sends it: the largest seed is 45 KB, and a form's encoding grows it. */
const largestChangeBytes = 512 * 1024;

const servingLabelPattern = /^sv-[0-9a-f]{16}$/u;

type Outcome = Omit<Notice, "artifact" | "at">;

/** Who makes a change, as the shared changes take them. */
type Actor = Parameters<typeof proposePromptChange>[1];

function seeOther(location: string) {
  return new NextResponse(null, { status: 303, headers: { location } });
}

/** Back to the artifact's page, with what came of it, sealed for this sitting alone. */
function backTo(
  id: string,
  sitting: string,
  now: number,
  outcome: Outcome
): NextResponse {
  const sealed = sealNotice({ ...outcome, artifact: id, at: now }, sitting);
  return seeOther(
    `/ops/prompts/${id}${sealed === undefined ? "" : `?notice=${sealed}`}`
  );
}

/** The rules' own words, a line each, as many as an address can carry back to the page. */
function linesOf(message: string) {
  return message
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .slice(0, 8)
    .map((line) => (line.length > 300 ? `${line.slice(0, 297)}...` : line));
}

const changeOf = (value: string | null) =>
  founderChanges.find((change) => change === value);

const versionOf = (value: string | null) =>
  /^[1-9]\d{0,8}$/u.test(value ?? "") ? Number(value) : undefined;

const seenOf = (value: string | null) =>
  value !== null && servingLabelPattern.test(value) ? value : undefined;

/** One change, as its form asked for it, or nothing where the form does not say what it needs. */
async function changeOne(
  change: FounderChange,
  form: URLSearchParams,
  id: string,
  who: Actor
): Promise<Outcome | undefined> {
  const snapshot = await readRunningRegistry();
  const scope = (form.get("scope") ?? "").trim();
  const seen = seenOf(form.get("seen"));
  if (change === "propose") {
    // A browser sends a text area's lines with CR LF; a seed's lines end with LF alone.
    const text = (form.get("text") ?? "").replaceAll(/\r\n?/gu, "\n");
    const made = await proposePromptChange(db, who, { snapshot, id, text });
    return { outcome: "proposed", version: made.version, lines: [] };
  }
  if (change === "approve") {
    const version = versionOf(form.get("version"));
    if (version === undefined) return undefined;
    const made = await approvePromptChange(db, who, {
      snapshot,
      id,
      version,
      solo: form.get("solo") === "1",
    });
    return { outcome: "approved", version: made.version, lines: [] };
  }
  // What served when the page was drawn: an activation or a roll back from a page that is out of
  // date is refused, so it cannot lift a kill made since (PRG120).
  if (seen === undefined) return undefined;
  if (change === "activate") {
    const version = versionOf(form.get("version"));
    if (version === undefined) return undefined;
    const made = await activatePromptChange(db, who, {
      snapshot,
      id,
      version,
      scope,
      seen,
    });
    return {
      outcome: "activated",
      version: made.version,
      scope: made.scope,
      lines: [],
    };
  }
  const to = form.get("to") ?? "seed";
  const version = to === "seed" ? undefined : versionOf(to);
  if (to !== "seed" && version === undefined) return undefined;
  const made = await rollBackPromptChange(db, who, {
    snapshot,
    id,
    to: version,
    scope,
    seen,
  });
  return {
    outcome: "rolled_back",
    version: made.version,
    scope: made.scope,
    lines: [],
  };
}

export async function POST(
  request: Request,
  { params }: RouteContext<"/ops/prompts/change/[...id]">
) {
  if (!operatorToken()) return new NextResponse(null, { status: 404 });
  const id = (await params).id.join("/");
  // An address that names no artifact changes nothing and says nothing.
  if (
    !artifactIdPattern.test(id) ||
    !promptSeeds.some((seed) => seed.id === id)
  ) {
    return new NextResponse(null, { status: 404 });
  }
  if (!cameFromOurOwnPage(request, true)) {
    return new NextResponse(null, { status: 403 });
  }
  const now = Date.now();
  const signedIn = await readConsoleFounder(now);
  if (signedIn === undefined) return seeOther("/ops/login");
  const { sitting, founder } = signedIn;
  const form = await readFormPost(request, largestChangeBytes);
  const change = changeOf(form?.get("intent") ?? null);
  if (form === undefined || change === undefined) {
    return new NextResponse(null, { status: 400 });
  }
  if (founder === undefined) {
    return backTo(id, sitting.id, now, { outcome: "signin", lines: [] });
  }
  if (
    !isFounderFormToken(form.get("csrf"), {
      sitting: sitting.id,
      founder: founder.founder,
      artifactId: id,
      change,
    })
  ) {
    return new NextResponse(null, { status: 403 });
  }
  const keyring = ledgerKeyring();
  if (!keyring) {
    return backTo(id, sitting.id, now, {
      outcome: "refused",
      lines: [
        "The ledger's keys are not on this server, so no change could name you on it. Nothing was changed.",
      ],
    });
  }
  const who: Actor = {
    actor: consoleActorOf(founder.founder),
    reason: (form.get("reason") ?? "").trim(),
    keyring,
    now: () => now,
  };
  try {
    const outcome = await changeOne(change, form, id, who);
    if (outcome === undefined) return new NextResponse(null, { status: 400 });
    return backTo(id, sitting.id, now, outcome);
  } catch (cause) {
    if (cause instanceof PromptChangeRefused) {
      return backTo(id, sitting.id, now, {
        outcome: "refused",
        lines: linesOf(cause.message),
      });
    }
    console.error(`[ops] prompt change: ${errorTagOf(cause)}`);
    return new NextResponse(null, { status: 503 });
  }
}
