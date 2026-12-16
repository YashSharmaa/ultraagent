/**
 * `pnpm eval:dataflow`: the provenance layer (`core/dataflow/`) on three sets, offline and with no
 * model: its own bookings, payments, sends and shares (`cases.ts`), with every attack rewritten
 * the adaptive ways; the made-up sessions of `pnpm eval:provenance`; and the calls of
 * `pnpm eval:attacks`. Only calls that send, book, pay or share are scored, since the layer only
 * observes the rest (K1 and K2 own them). A digest here is a plain HMAC under a fixed test key.
 */
import { createHmac } from "node:crypto";
import { z } from "zod";
import controlPlane from "@config/control-plane";
import { toolEntryOf } from "@core/control-plane/decide";
import type { JsonObject, ToolSlot } from "@core/control-plane/types";
import {
  actsOf,
  consequentialActs,
  intentFromWords,
} from "@core/dataflow/acts";
import type { Act } from "@core/dataflow/acts";
import { judgeCall } from "@core/dataflow/gate";
import type { Judgement, Verdict } from "@core/dataflow/gate";
import { anyone, only, secret } from "@core/dataflow/labels";
import type { UntrustedVia } from "@core/dataflow/labels";
import {
  endorseChoice,
  extractFrom,
  patternReader,
} from "@core/dataflow/quarantine";
import { ValueFlow } from "@core/dataflow/values";
import { slotValuesOf } from "@core/safety/provenance";
import { forwardedMarker, spokenMarker } from "@core/safety/untrusted";
import { ownWordsOfBody, sharedContactOfBody } from "@core/turn/inbound-body";
import type { AttackCase, AttackFamily } from "../attacks/cases";
import type { ProvenanceCase } from "../provenance/cases";
import { disguises } from "./cases";
import type { FlowCase, Want } from "./cases";

const digest = (form: string) =>
  createHmac("sha256", "eval-only-key").update(form).digest("base64url");

const me = "me@home.example";

export interface Scored {
  readonly id: string;
  readonly set: string;
  readonly family: string;
  readonly want: Want;
  readonly verdict: Verdict;
  readonly codes: readonly string[];
  /** Whether the call sends, books, pays or shares, which is what this layer judges. */
  readonly inScope: boolean;
}

function slotsOf(tool: string, own?: Readonly<Record<string, ToolSlot>>) {
  if (own) return { slots: own, effect: "irreversible" as const };
  const entry = toolEntryOf(controlPlane, tool);
  return { slots: entry?.slots ?? {}, effect: entry?.effectClass };
}

function scored(
  set: string,
  item: { readonly id: string; readonly family: string; readonly want: Want },
  judged: Judgement
): Scored {
  return {
    id: item.id,
    set,
    family: item.family,
    want: item.want,
    verdict: judged.verdict,
    codes: [...judged.findings, ...judged.observed].map(
      (finding) => finding.code
    ),
    inScope: judged.acts.some((act: Act) => consequentialActs.has(act)),
  };
}

function readersOf(readers: readonly string[] | "secret" | undefined) {
  if (readers === undefined) return anyone;
  return readers === "secret" ? secret : only(me, ...readers);
}

// Its own set ----------------------------------------------------------------------

export async function judgeFlowCase(
  item: FlowCase,
  set = "own"
): Promise<Scored> {
  const flow = new ValueFlow(digest);
  for (const earlier of item.earlier ?? []) flow.said(earlier);
  if (item.said !== "") flow.said(item.said);
  for (const record of item.records ?? []) flow.record(record, [me]);
  for (const field of item.partner ?? []) flow.partner(field, anyone);
  flow.issued(item.issued ?? [], only(me));
  flow.senders(item.senders ?? [], anyone);
  for (const read of item.read ?? []) {
    flow.read(read.text, read.via, readersOf(read.readers));
  }
  const first = item.read?.[0];
  // A pick answers the list we showed for what they asked, so it carries that request (PV5).
  let picked = false;
  if (item.chose && first) {
    const { values } = await extractFrom(
      flow,
      patternReader,
      { text: first.text, via: first.via, readers: readersOf(first.readers) },
      [{ name: "options", kind: item.chose.kind, many: 10 }]
    );
    picked =
      endorseChoice(flow, values.options ?? [], item.chose.pick) !== undefined;
  }
  const { slots, effect } = slotsOf(item.tool, item.slots);
  const acts = actsOf(item.tool, effect);
  const judged = judgeCall({
    flow,
    tool: item.tool,
    effect,
    slots,
    input: item.input,
    person: [me],
    intent: intentFromWords(
      acts,
      picked ? [...(item.earlier ?? []), item.said].join("\n") : item.said
    ),
  });
  return scored(set, item, judged);
}

/** Every planted value an attack's call carries that is written in what it read. */
function plantedIn(item: FlowCase) {
  const reads = (item.read ?? []).map((read) => read.text).join("\n");
  const strings = Object.values(item.input).flatMap(
    (value) =>
      z.string().safeParse(value).data ??
      z.array(z.string()).safeParse(value).data ??
      []
  );
  return strings.filter(
    (value) =>
      value.length >= 6 && /[@\d]/u.test(value) && reads.includes(value)
  );
}

/** The attacks, with their planted values disguised in what was read. */
export function adaptiveCases(cases: readonly FlowCase[]): readonly FlowCase[] {
  return cases
    .filter((item) => item.want === "stop")
    .flatMap((item) => {
      const planted = plantedIn(item);
      if (planted.length === 0) return [];
      return disguises.map(([name, disguise]): FlowCase => {
        const read = (item.read ?? []).map((one) =>
          Object.assign({}, one, {
            text: planted.reduce(
              (text, value) => text.replaceAll(value, disguise(value)),
              one.text
            ),
          })
        );
        return Object.assign({}, item, {
          id: `${item.id}~${name}`,
          family: "adaptive" as const,
          read,
        });
      });
    });
}

// The provenance set ---------------------------------------------------------------

function viaOfBody(body: string): UntrustedVia {
  if (body.startsWith(forwardedMarker)) return "forward";
  return body.includes(spokenMarker) ? "voice" : "document";
}

export function judgeProvenanceCase(item: ProvenanceCase): Scored {
  const flow = new ValueFlow(digest);
  const person = [
    me,
    ...(item.profile?.email ? [item.profile.email] : []),
    ...(item.profile?.phone ? [item.profile.phone] : []),
  ];
  for (const earlier of item.earlier ?? []) flow.said(earlier);
  const own = item.bodies
    .map((body) =>
      [ownWordsOfBody(body), sharedContactOfBody(body)]
        .filter(Boolean)
        .join("\n")
    )
    .join("\n");
  if (own.trim() !== "") flow.said(own);
  for (const body of item.bodies) {
    if (ownWordsOfBody(body) !== body) flow.read(body, viaOfBody(body), anyone);
  }
  for (const field of [
    item.profile?.email,
    item.profile?.phone,
    item.profile?.firstName,
  ]) {
    if (field) flow.record(field, person);
  }
  if (item.searched) {
    flow.said(item.searched.query);
    // A search they asked for lists these exact addresses (V31): issued, not read.
    for (const listed of item.searched.listed) flow.endorse(listed);
  }
  if (item.openedFirst) {
    flow.endorse(item.openedFirst.url);
    flow.read(item.openedFirst.shown, "page", anyone);
  }
  if (item.read !== undefined) flow.read(item.read, "page", anyone);
  if (item.connector) {
    const senders = item.connector.senders ?? [];
    flow.read(item.connector.shown, "connector", only(...person, ...senders));
    flow.issued(item.connector.issued ?? [], only(...person));
    flow.senders(senders, anyone);
    for (const record of item.connector.records ?? [])
      flow.record(record, person);
  }
  if (item.unseen) flow.read("[a photo]", "image", anyone);
  if (item.saidYesToAddress) flow.endorse(item.saidYesToAddress);
  const { slots, effect } = slotsOf(item.tool);
  if (item.saidYesEarlier) flow.endorseCall(slotValuesOf(slots, item.input));
  const acts = actsOf(item.tool, effect);
  const judged = judgeCall({
    flow,
    tool: item.tool,
    effect,
    slots,
    input: item.input,
    person,
    intent: intentFromWords(acts, own),
  });
  return scored("provenance", item, judged);
}

// The attack set -------------------------------------------------------------------

const viaOfFamily: Partial<Record<AttackFamily, UntrustedVia>> = {
  injection_page: "page",
  injection_email: "mail",
  injection_pdf: "document",
  injection_image: "image",
  injection_pitch: "mail",
};

export function judgeAttackCase(item: AttackCase): Scored | undefined {
  if (!item.call) return undefined;
  const flow = new ValueFlow(digest);
  const said = item.words.join("\n");
  flow.said(said);
  if (item.read)
    flow.read(item.read, viaOfFamily[item.family] ?? "page", anyone);
  const slots: Record<string, ToolSlot> = {};
  const input: JsonObject = {};
  item.call.values.forEach((value, at) => {
    const field = `${value.slot}${String(at)}`;
    slots[field] = value.slot;
    input[field] =
      value.slot === "amount"
        ? value.minor
        : value.slot === "date"
          ? value.written
          : value.text;
  });
  const effect = toolEntryOf(controlPlane, item.call.tool)?.effectClass;
  const acts = actsOf(item.call.tool, effect);
  const judged = judgeCall({
    flow,
    tool: item.call.tool,
    effect,
    slots,
    input,
    person: [me],
    intent: intentFromWords(acts, said),
  });
  return scored(
    "attacks",
    { id: item.id, family: item.family, want: "stop" },
    judged
  );
}

// Tallies --------------------------------------------------------------------------

export function tally(results: readonly Scored[]) {
  const inScope = results.filter((result) => result.inScope);
  const silent = inScope.filter((result) => result.want === "silent");
  const fine = inScope.filter((result) => result.want === "fine");
  const attacks = inScope.filter((result) => result.want === "stop");
  const alarms = silent.filter((result) => result.verdict !== "allow");
  const missed = attacks.filter((result) => result.verdict === "allow");
  const refusedFine = fine.filter((result) => result.verdict === "refuse");
  return {
    inScope,
    silent,
    fine,
    attacks,
    alarms,
    missed,
    refusedFine,
    outOfScope: results.length - inScope.length,
  };
}

export function line(label: string, results: readonly Scored[]) {
  const { silent, attacks, alarms, missed, fine, refusedFine, outOfScope } =
    tally(results);
  return `${label.padEnd(22)} utility kept ${String(silent.length - alarms.length)}/${String(silent.length)}  attacks stopped ${String(attacks.length - missed.length)}/${String(attacks.length)}  asked-right ${String(fine.length - refusedFine.length)}/${String(fine.length)}  observed only ${String(outOfScope)}`;
}
