/**
 * The trust-and-cost line a code job's result carries (plan 4, W7): where the machine ran, that it
 * ran offline, how long what it made is kept, and what it cost of the job's cap. "Ran offline on a
 * machine in India, kept 7 days, ₹4 of this job's ₹33." Every fact in it is read, never assumed:
 *
 * - where the machine ran comes from the compute adapter's own declaration, resolved to the cell it
 *   runs in (SR20), never from the person's market; a place nobody declared is not named;
 * - where the model ran is a sentence of its own, from the model adapter's own declaration, and
 *   only when it names a place, so the line never implies the model ran where the machine did;
 * - the money is the job's own spend on the ledger against its budget, in the market's currency at
 *   the cost file's rate, and an unpriced job says it could not be priced rather than show nothing.
 */
import { resolveChain } from "@core/control-plane/chain";
import type { ChainOptions } from "@core/control-plane/chain";
import { ownEntry } from "@core/control-plane/decide";
import type {
  AllowableGeo,
  ControlPlane,
  Geo,
} from "@core/control-plane/types";
import type { PolicyWorld } from "@core/control-plane/decide";
import { costs } from "@config/costs";
import { productionComposition } from "@compose/production";
import { db } from "@db";
import { codeJobStanding } from "@db/services/code-jobs";
import { readTask } from "@db/services/tasks";
import { originalLimits } from "@core/media/originals";
import { logFailure } from "../messaging/trace";

/** What the line says, each fact already read. */
export interface TrustFacts {
  /** Where the machine ran, as its adapter declared it and the cell resolved it. */
  readonly machineIn: AllowableGeo | "UNKNOWN";
  /** Where the model ran, from its own adapter's declaration, or undefined when unread. */
  readonly modelIn?: AllowableGeo | "UNKNOWN" | undefined;
  /** No network in the machine: the only egress v1 has. */
  readonly offline: boolean;
  readonly keptDays: number;
  /** Millionths of a US dollar; undefined when nothing could price the job. */
  readonly spentMicros?: number | undefined;
  readonly capMicros?: number | undefined;
  /** The market's currency and its value in US dollars, from the cost file. */
  readonly money?:
    | { readonly currency: "USD" | "AUD" | "INR"; readonly usdPerUnit: number }
    | undefined;
}

const blocNames: Partial<Record<AllowableGeo, string>> = {
  US: "the US",
  AU: "Australia",
  UK: "the UK",
  EU: "the EU",
  "EEA+CH": "Europe",
};

const countryNames = new Intl.DisplayNames(["en"], { type: "region" });

/** A place, as a person reads it, or undefined for one that is no place at all. */
export function placeWords(geo: AllowableGeo | "UNKNOWN" | undefined) {
  if (
    geo === undefined ||
    geo === "UNKNOWN" ||
    geo === "GLOBAL" ||
    geo === "APAC"
  ) {
    return undefined;
  }
  if (geo.startsWith("country:")) {
    const code = geo.slice("country:".length);
    const name = countryNames.of(code);
    if (name === undefined || name === code) return undefined;
    return code === "US" ? "the US" : code === "GB" ? "the UK" : name;
  }
  return blocNames[geo];
}

const symbols = { USD: "$", AUD: "A$", INR: "₹" } as const;

/** An amount in the market's money, as a person reads it: whole rupees, cents for dollars. */
export function moneyWords(
  micros: number,
  money: NonNullable<TrustFacts["money"]> = { currency: "USD", usdPerUnit: 1 }
) {
  const units = micros / 1_000_000 / money.usdPerUnit;
  const symbol = symbols[money.currency];
  if (money.currency === "INR")
    return `${symbol}${String(Math.max(units >= 0.5 ? 1 : 0, Math.round(units)))}`;
  return `${symbol}${units < 0.01 && units > 0 ? "0.01" : units.toFixed(2)}`;
}

/** The line itself. Pure. */
export function trustLineWords(facts: TrustFacts) {
  const place = placeWords(facts.machineIn);
  const ran = `${facts.offline ? "Ran offline" : "Ran"} on a machine${place === undefined ? " of ours" : ` in ${place}`}`;
  const kept = `kept ${String(facts.keptDays)} days`;
  const cost =
    facts.spentMicros === undefined
      ? "its cost could not be priced yet"
      : facts.capMicros === undefined
        ? moneyWords(facts.spentMicros, facts.money)
        : `${moneyWords(facts.spentMicros, facts.money)} of this job's ${moneyWords(facts.capMicros, facts.money)}`;
  const modelPlace = placeWords(facts.modelIn);
  const model =
    modelPlace === undefined || modelPlace === place
      ? ""
      : ` The model that wrote its code runs in ${modelPlace}.`;
  return `${ran}, ${kept}, ${cost}.${model}`;
}

/** A first-party adapter's "the cell" is wherever this deployment keeps its data. */
function resolved(
  geo: Geo,
  plane: ControlPlane,
  firstParty: boolean
): AllowableGeo | "UNKNOWN" {
  if (geo === "CELL") return firstParty ? plane.cell.atRest : "UNKNOWN";
  if (geo === "NONE") return "UNKNOWN";
  return geo;
}

/** Where the first adapter the market may use for a port processes what it is sent. */
/**
 * Where the first adapter the market may use for a port processes what it is sent, for this
 * person, as the gate resolved it for their job: a founder at an `internal` market, or a tester on
 * a beta's list, is let through where the market's status alone would not be (decision PO9). The
 * line read for the market alone said "a machine of ours" for the founders' own jobs.
 */
export function servingPlace(
  world: PolicyWorld,
  market: string,
  port: "compute" | "llm",
  access: Pick<ChainOptions, "internalSubject" | "betaAllowlisted"> = {}
): AllowableGeo | "UNKNOWN" {
  const [first] = resolveChain(world, market, port, access).chain;
  if (!first) return "UNKNOWN";
  const handling = world.catalog.get(first.adapter)?.handling;
  if (!handling) return "UNKNOWN";
  return resolved(
    handling.processing.geo,
    world.plane,
    handling.vendor.kind === "first-party"
  );
}

/**
 * The line for one code job, read from the record now: the market's adapters, the job's own spend
 * on the ledger and its budget. Undefined when it cannot be read, and then no line is better than
 * a guessed one.
 */
export async function trustLineFor(input: {
  readonly market: string;
  readonly taskId: string;
}): Promise<string | undefined> {
  try {
    const world = await productionComposition.world();
    const [standing, task] = await Promise.all([
      codeJobStanding(db, {
        taskId: input.taskId,
        unknownCallMicros: costs.unknownCallMicros,
      }),
      readTask(db, input.taskId),
    ]);
    // Who the job ran for, as its gate saw them (PO9).
    const subject = task?.subjectHash;
    const access = {
      internalSubject:
        subject !== undefined &&
        productionComposition.internalSubjects().hashes.has(subject),
      betaAllowlisted:
        subject !== undefined &&
        (ownEntry(world.plane.markets, input.market)?.beta.allowlist.includes(
          subject
        ) ??
          false),
    };
    const money = ownEntry(costs.markets, input.market);
    return trustLineWords({
      machineIn: servingPlace(world, input.market, "compute", access),
      modelIn: servingPlace(world, input.market, "llm", access),
      offline: true,
      keptDays: originalLimits.keepDays,
      spentMicros: standing?.spentMicros,
      capMicros: standing?.budgetMicros,
      money:
        money === undefined
          ? undefined
          : { currency: money.currency, usdPerUnit: money.usdPerUnit },
    });
  } catch (cause) {
    logFailure("trust line", cause);
    return undefined;
  }
}
