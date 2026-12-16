/**
 * The Mini App's own rules, pure (wave 9, 9D; decisions AP1 to AP12): which views there are, how
 * long a link and a session last, an approval's full terms as rows, a deletion's timeline, which
 * words of a page may be edited and how an edit lands, and a connector card's status. The agent's
 * server reads and writes; everything here only decides, so each rule is tested on its own.
 */
import { z } from "zod";
import { jsonObjectSchema } from "../control-plane/types";
import type { JsonValue, ToolSlot } from "../control-plane/types";
import type { PublicStatement } from "../compliance/public-record";
import { storedPageSchema } from "../pages/model";
import type { AppCopy } from "./copy";
import type { StoredBlock, StoredPage } from "../pages/model";

/** Every screen of the app, in the order the home screen lists them. */
export const appViews = [
  "approvals",
  "board",
  "live",
  "pages",
  "memory",
  "connect",
  "privacy",
  "activity",
  "help",
] as const;
export type AppView = (typeof appViews)[number];
export const appViewSchema = z.enum(appViews);

/** A one-time link opens once, within this (CX3). */
export const appLinkMs = 10 * 60_000;
/** A session lasts this long from when it opened, and no longer (CX2). */
export const appSessionMs = 30 * 60_000;
/** 32 random bytes in base64url: a link's token and a session's. */
export const appTokenPattern = /^[A-Za-z0-9_-]{43}$/u;
/** What a deep link may carry after the view: an item's own id, a uuid or a short handle. */
const appItemPattern = /^[A-Za-z0-9-]{1,64}$/u;

/** Where the app opens: a view, and maybe one item in it. Neither, the home screen. */
export interface AppOpening {
  readonly view: AppView | undefined;
  readonly item: string | undefined;
}

/**
 * Where a link or Telegram's start parameter opens: `view` or `view_item`. Anything else opens the
 * home screen, so a made-up parameter shows nothing of anyone's.
 */
export function openingOf(parameter: string | undefined): AppOpening {
  if (parameter === undefined) return { view: undefined, item: undefined };
  const [view, item, ...rest] = parameter.split("_");
  const parsed = appViewSchema.safeParse(view);
  if (!parsed.success || rest.length > 0) {
    return { view: undefined, item: undefined };
  }
  return {
    view: parsed.data,
    item: item !== undefined && appItemPattern.test(item) ? item : undefined,
  };
}

/** The same, back to the one parameter a link or a start link carries. */
export function openingParameter(view: AppView, item?: string) {
  return item !== undefined && appItemPattern.test(item)
    ? `${view}_${item}`
    : view;
}

// Approvals ------------------------------------------------------------------------------------

export interface TermRow {
  readonly label: string;
  readonly value: string;
}

/** The longest value a term shows: a whole email body fits, a pasted book does not. */
const termChars = 4000;

const scalarSchema = z.union([z.string(), z.number(), z.boolean()]);

/** One value of a call's input, as words a person reads. Undefined for nothing at all. */
function plainValue(value: JsonValue): string | undefined {
  if (value === null) return undefined;
  if (Array.isArray(value)) {
    const items = value.flatMap((item) => plainValue(item) ?? []);
    return items.length === 0 ? undefined : items.join(", ");
  }
  const scalar = scalarSchema.safeParse(value);
  if (scalar.success) {
    const text = String(scalar.data);
    return text.trim() === "" ? undefined : text;
  }
  const object = jsonObjectSchema.safeParse(value);
  if (!object.success) return undefined;
  const parts = Object.entries(object.data).flatMap(([key, inner]) => {
    const said = plainValue(inner);
    return said === undefined ? [] : [`${fieldLabel(key)}: ${said}`];
  });
  return parts.length === 0 ? undefined : parts.join("; ");
}

/** `start_time` as "Start time": a field's own name, said plainly. */
export function fieldLabel(name: string) {
  const words = name.replaceAll(/[_-]+/gu, " ").trim();
  return words === ""
    ? name
    : `${words.charAt(0).toUpperCase()}${words.slice(1)}`;
}

/**
 * Everything an approval would do, as rows: each value the tool table names (`slots`), under its
 * own label, first; then every other value it was called with, under its own name. Nothing is
 * left out, because a yes from the app is a yes to exactly what it shows (rule 3).
 */
export function approvalTerms(input: {
  readonly args: JsonValue | undefined;
  readonly slots: Readonly<Record<string, ToolSlot>> | undefined;
  readonly slotWords: Readonly<Record<ToolSlot, string>>;
}): readonly TermRow[] {
  const parsed = jsonObjectSchema.safeParse(input.args ?? {});
  const args = parsed.success ? parsed.data : {};
  const slots = input.slots ?? {};
  const everySlot = slots["*"];
  const named: TermRow[] = [];
  const rest: TermRow[] = [];
  for (const [key, raw] of Object.entries(args)) {
    const value = plainValue(raw);
    if (value === undefined) continue;
    const slot = Object.hasOwn(slots, key) ? slots[key] : everySlot;
    const row = {
      label:
        slot === undefined || slot === "words"
          ? fieldLabel(key)
          : input.slotWords[slot],
      value: value.length > termChars ? `${value.slice(0, termChars)}…` : value,
    };
    (slot === undefined ? rest : named).push(row);
  }
  return [...named, ...rest];
}

/** Keys in order, so the same terms always read the same, whatever order they were written in. */
export function canonicalJson(value: JsonValue): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const object = jsonObjectSchema.safeParse(value);
  if (!object.success) return JSON.stringify(value);
  return `{${Object.keys(object.data)
    .toSorted()
    .map(
      (key) =>
        `${JSON.stringify(key)}:${canonicalJson(object.data[key] ?? null)}`
    )
    .join(",")}}`;
}

// Deletions -------------------------------------------------------------------------------------

/** Backups roll over within the host's restore window: 7 days, and 30 at most (retention). */
export const backupsWithinMs = 30 * 24 * 60 * 60_000;

export type DeletionScope = "imported" | "disconnect";
export type VendorStep = "revoked" | "not_at_vendor" | "failed" | "none";

export interface DeletionFacts {
  readonly scope: DeletionScope;
  readonly requestedAt: number;
  readonly deletedHereAt?: number | undefined;
  readonly held: boolean;
  readonly vendorStep?: VendorStep | undefined;
  readonly vendorAt?: number | undefined;
  /** A store this deletion could not finish (findings 27 and 39): "deleted here" stays pending. */
  readonly incomplete?: boolean | undefined;
}

type StepState = "done" | "pending" | "failed" | "yours";

export interface DeletionStep {
  readonly step:
    | "requested"
    | "deletedHere"
    | "held"
    | "revoked"
    | "notAtVendor"
    | "revokeFailed"
    | "backups";
  readonly state: StepState;
  readonly at?: number | undefined;
}

/**
 * A deletion's timeline (CX31): asked for, deleted here (or kept under a hold), the vendor's step
 * for a disconnect, and the day it is out of backups at the latest. A step not reached yet is
 * pending; a vendor that would not take its access back is the person's to finish, and says so.
 */
export function deletionSteps(
  facts: DeletionFacts,
  now: number
): readonly DeletionStep[] {
  const steps: DeletionStep[] = [
    { step: "requested", state: "done", at: facts.requestedAt },
  ];
  if (facts.held) {
    steps.push({ step: "held", state: "done", at: facts.deletedHereAt });
    return steps;
  }
  steps.push({
    step: "deletedHere",
    state:
      facts.deletedHereAt === undefined || facts.incomplete === true
        ? "pending"
        : "done",
    at: facts.deletedHereAt,
  });
  if (facts.scope === "disconnect") {
    switch (facts.vendorStep) {
      case "revoked":
        steps.push({ step: "revoked", state: "done", at: facts.vendorAt });
        break;
      case "not_at_vendor":
        steps.push({ step: "notAtVendor", state: "yours" });
        break;
      case "failed":
        steps.push({
          step: "revokeFailed",
          state: "failed",
          at: facts.vendorAt,
        });
        break;
      case "none":
        break;
      case undefined:
        steps.push({ step: "revoked", state: "pending" });
        break;
    }
  }
  if (facts.deletedHereAt !== undefined) {
    const by = facts.deletedHereAt + backupsWithinMs;
    steps.push({
      step: "backups",
      state: by <= now ? "done" : "pending",
      at: by,
    });
  }
  return steps;
}

// Pages -----------------------------------------------------------------------------------------

type PageFieldKind =
  | "title"
  | "summary"
  | "heading"
  | "text"
  | "item"
  | "caption";

/** One field of a page the editor shows, by its place in the stored page. */
export interface PageField {
  readonly path: string;
  readonly kind: PageFieldKind;
  readonly value: string;
  readonly multiline: boolean;
}

/** At most this many fields, so a long page still opens quickly; the rest stay as they are. */
const mostFields = 160;

/** Where a block's words are, as the editor names them. */
function blockFields(block: StoredBlock, at: string): readonly PageField[] {
  switch (block.type) {
    case "text":
    case "callout":
    case "pick":
      return [
        {
          path: `${at}.text`,
          kind: "text",
          value: block.text,
          multiline: true,
        },
      ];
    case "list":
      return block.items.map((item, index) => ({
        path: `${at}.item.${String(index)}`,
        kind: "item",
        value: item,
        multiline: false,
      }));
    case "table":
    case "comparison":
    case "chart":
    case "image":
      return [
        {
          path: `${at}.caption`,
          kind: "caption",
          value: block.caption ?? "",
          multiline: false,
        },
      ];
    default:
      return [];
  }
}

/**
 * The words of a page a person may change from the app: its title and summary, each section's
 * heading, the words of a text, pick or callout block, a list's items, and a caption. Numbers,
 * prices, pictures, links and sources stay as they were found, so an edit never makes a page claim
 * a fact nobody checked.
 */
export function pageFieldsOf(page: StoredPage): readonly PageField[] {
  const fields: PageField[] = [
    { path: "title", kind: "title", value: page.title, multiline: false },
    {
      path: "summary",
      kind: "summary",
      value: page.summary ?? "",
      multiline: true,
    },
  ];
  page.sections.forEach((section, sectionAt) => {
    const at = `s.${String(sectionAt)}`;
    fields.push({
      path: `${at}.heading`,
      kind: "heading",
      value: section.heading,
      multiline: false,
    });
    section.blocks.forEach((block, blockAt) => {
      fields.push(...blockFields(block, `${at}.b.${String(blockAt)}`));
    });
  });
  return fields.slice(0, mostFields);
}

export const pageEditSchema = z.strictObject({
  path: z.string().min(1).max(40),
  value: z.string().max(4000),
});
export type PageEdit = z.infer<typeof pageEditSchema>;

export type PageEditResult =
  | {
      readonly ok: true;
      readonly page: StoredPage;
      /** What each changed field said before, for the undo the app offers once. */
      readonly before: readonly PageEdit[];
    }
  | { readonly ok: false; readonly reason: "unknown_field" | "invalid" };

/** A block with their new words in it, by the same paths `blockFields` names. */
function editedBlock(
  block: StoredBlock,
  at: string,
  wanted: ReadonlyMap<string, string>
): StoredBlock {
  switch (block.type) {
    case "text":
    case "callout":
    case "pick": {
      const text = wanted.get(`${at}.text`);
      return text === undefined ? block : { ...block, text };
    }
    case "list":
      return {
        ...block,
        items: block.items.map(
          (item, index) => wanted.get(`${at}.item.${String(index)}`) ?? item
        ),
      };
    case "table":
    case "comparison":
    case "chart":
    case "image": {
      const caption = wanted.get(`${at}.caption`);
      if (caption === undefined) return block;
      return { ...block, caption: caption === "" ? undefined : caption };
    }
    default:
      return block;
  }
}

/**
 * Their edits applied, where each names a field `pageFieldsOf` offers. The result is read back
 * through the stored page's own schema, so an edit can never make a page the renderer refuses.
 */
export function applyPageEdits(
  page: StoredPage,
  edits: readonly PageEdit[]
): PageEditResult {
  const offered = new Map(
    pageFieldsOf(page).map((field) => [field.path, field])
  );
  const wanted = new Map<string, string>();
  const before: PageEdit[] = [];
  for (const edit of edits) {
    const field = offered.get(edit.path);
    if (field === undefined) return { ok: false, reason: "unknown_field" };
    const value = edit.value.replaceAll("\u0000", "").trim();
    if (value === field.value) continue;
    // A title, a heading, a block's words and a list's item cannot be empty; a summary or a
    // caption can go.
    if (value === "" && field.kind !== "summary" && field.kind !== "caption") {
      return { ok: false, reason: "invalid" };
    }
    wanted.set(edit.path, value);
    before.push({ path: edit.path, value: field.value });
  }
  const summary = wanted.get("summary");
  const changed = {
    ...page,
    title: wanted.get("title") ?? page.title,
    summary:
      summary === undefined
        ? page.summary
        : summary === ""
          ? undefined
          : summary,
    sections: page.sections.map((section, sectionAt) => {
      const at = `s.${String(sectionAt)}`;
      return {
        heading: wanted.get(`${at}.heading`) ?? section.heading,
        blocks: section.blocks.map((block, blockAt) =>
          editedBlock(block, `${at}.b.${String(blockAt)}`, wanted)
        ),
      };
    }),
  };
  const parsed = storedPageSchema.safeParse(changed);
  if (!parsed.success) return { ok: false, reason: "invalid" };
  return { ok: true, page: parsed.data, before };
}

// Connectors ------------------------------------------------------------------------------------

export type ConnectorStatus = "connected" | "lapsed" | "none" | "notHere";

/**
 * A connector card's status (CX15, CX25, CX26): not connected, connected, or needing a reconnect,
 * and "not available where you are" where the market cannot connect it, which shows no button.
 */
export function connectorStatus(input: {
  readonly connectable: boolean;
  readonly accounts: readonly { readonly status: string }[];
}): ConnectorStatus {
  if (input.accounts.some((account) => account.status === "active")) {
    return "connected";
  }
  if (input.accounts.length > 0) return "lapsed";
  return input.connectable ? "none" : "notHere";
}

// Invites ---------------------------------------------------------------------------------------

export type InviteState = "sent" | "joined" | "expired" | "revoked";

/** An invite's status (CX7), with no number and nobody's name. */
export function inviteState(
  row: {
    readonly acceptedAt: Date | null;
    readonly revokedAt: Date | null;
    readonly expiresAt: Date;
  },
  now: number
): InviteState {
  if (row.revokedAt !== null) return "revoked";
  if (row.acceptedAt !== null) return "joined";
  return row.expiresAt.getTime() <= now ? "expired" : "sent";
}

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

/** Places whose English name is said with "the": "stored in the United States". */
const saidWithThe: ReadonlySet<string> = new Set([
  "US",
  "GB",
  "AE",
  "NL",
  "PH",
]);

/** A place the record names, as a person reads it: "India" for `IN` or `country:IN`. */
function placeName(geo: string) {
  const code = geo.startsWith("country:") ? geo.slice("country:".length) : geo;
  let name: string;
  try {
    name = regionNames.of(code) ?? code;
  } catch {
    name = code;
  }
  return saidWithThe.has(code.toUpperCase()) ? `the ${name}` : name;
}

/**
 * The Mini App's line on where what it keeps is stored, from the same statement `/trust` renders
 * (CX28): the hosted cell's place, or a founder's own computer where the run says so (PT3).
 */
export function promiseWhereOf(
  words: Pick<AppCopy, "promiseWhere" | "promiseWhereOwnMachine">,
  statement: Pick<PublicStatement, "host" | "cell">
) {
  return statement.host.kind === "own_machine"
    ? words.promiseWhereOwnMachine.replaceAll(
        "{{where}}",
        placeName(statement.host.country)
      )
    : words.promiseWhere.replaceAll(
        "{{where}}",
        placeName(statement.cell.atRest)
      );
}

/**
 * The promises the Mini App's privacy view shows, from the same statement `/trust` renders
 * (CX28): the no-training line where it holds everywhere, where what it keeps is stored, and the
 * first rows of the schedule. The view builds them here alone, so the tested lines are its lines.
 */
export function promiseLinesOf(
  words: Pick<
    AppCopy,
    | "promiseNoTraining"
    | "promiseWhere"
    | "promiseWhereOwnMachine"
    | "promiseKept"
  >,
  statement: Pick<
    PublicStatement,
    "noTrainingRequiredEverywhere" | "host" | "cell" | "retention"
  >
): readonly string[] {
  return [
    ...(statement.noTrainingRequiredEverywhere
      ? [words.promiseNoTraining]
      : []),
    promiseWhereOf(words, statement),
    ...statement.retention.schedule
      .slice(0, 8)
      .map((row) =>
        words.promiseKept
          .replaceAll("{{what}}", row.class.replaceAll("_", " "))
          .replaceAll("{{kept}}", row.kept)
      ),
  ];
}
