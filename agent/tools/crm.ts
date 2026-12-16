/**
 * The person's own CRM: HubSpot (7G), Attio and Affinity (8G), and Salesforce (B2SF1) (GAP-64,
 * GAP-87, W-23 to W-26, W-42, W-44): contacts, companies and deals found and read on demand; the open deals that went
 * quiet, as one card with [Draft a nudge]; and a change, a note, a task or a new contact written
 * only after their yes to one question that names the record as the CRM names it and shows every
 * change and the note's exact words (section 9's red line). Each call goes to the CRM they
 * connected, or the one they name when they have more than one (decision IV1). Affinity's key
 * writes a note and nothing else (IV3). Nothing is written to a record a read did not hand over,
 * and nothing from the CRM is copied in bulk or kept. What a record says was written by whoever
 * wrote it, so it reaches a model as data. Off unless the market turns a CRM's feature on.
 *
 * In depth (DCRM1 to DCRM6): crm-find also lists, the vendor's pages followed up to a cap the
 * answer names: deals by owner, stage, close date, amount, quiet or changed since, with the
 * pipeline's totals by stage and owner; the person's own open tasks due by a day; and Salesforce's
 * leads. crm-read also gives a record's whole timeline, newest first, and which tasks are overdue.
 */
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { outcomeUnknown } from "@core/ports/acting";
import { formats } from "@core/ports/formats";
import { crmRecordKinds } from "@core/ports/crm";
import type {
  CrmFieldChange,
  CrmRecord,
  CrmRecordRef,
  CrmTouch,
} from "@core/ports/crm";
import { crmProviders, providerAbilities } from "@core/ports/connector";
import type { ConnectorAbility, CrmProvider } from "@core/ports/connector";
import { connectorTextShown } from "@core/safety/connector-text";
import { readWhen } from "@core/safety/when-said";
import { personZone } from "@core/turn/timezone/person";
import {
  crmContactQuestion,
  crmWriteQuestion,
  dealRowOf,
} from "@core/work/crm";
import { db } from "@db";
import { readConnectorAccount } from "@db/services/connectors";
import { zoneFactsOf } from "@db/services/messaging";
import { createWorkCard } from "@db/services/work";
import { namedApproval } from "@agent/lib/connected/approval";
import {
  connectionOwner,
  withConnectedAccount,
} from "@agent/lib/google-workspace/client";
import { asConnectorRead } from "@agent/lib/google-workspace/read";
import {
  askedOnTheirClock,
  shownToThem,
} from "@agent/lib/google-workspace/zone";
import { featureOn } from "@agent/lib/commerce/buyer";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { noteNeededAbilities } from "@agent/lib/messaging/grant-answers";
import { slotApproval } from "@agent/lib/messaging/taint";
import { logFailure } from "@agent/lib/messaging/trace";
import { resolveModeTools } from "@agent/lib/turn-tools";
import {
  connectedProviders,
  holdsAnyOf,
  offersProvider,
} from "@agent/lib/tool-scope";
import { dayIn, dueDayOf, endOfDayIn, pipelineOf } from "@agent/lib/crm/lists";
import { scopeFromPrincipal } from "@agent/lib/principal-scope";
import { showWorkCard } from "@agent/lib/work/cards";
import { mailboxOffers } from "@agent/lib/work/mailbox";
import { registeredTool, toolWords } from "@agent/lib/registry/define";

const crmFindWords = toolWords("tool/crm-find");
const crmUpdateWords = toolWords("tool/crm-update");

const crmNames: Readonly<Record<CrmProvider, string>> = {
  hubspot: "HubSpot",
  attio: "Attio",
  affinity: "Affinity",
  salesforce: "Salesforce",
};

/** The market feature each CRM needs, as connect-account reads it (CN2, B2SF4). */
const crmFeatures: Readonly<Record<CrmProvider, string>> = {
  hubspot: "hubspotConnector",
  attio: "attioConnector",
  affinity: "affinityConnector",
  salesforce: "salesforceConnector",
};

const crmSchema = z
  .enum(crmProviders)
  .optional()
  .describe(crmFindWords.parameter("crm"));

type CallContext = Parameters<typeof withConnectedAccount>[0];

function listedNames(names: readonly string[]) {
  return names.length < 2
    ? names.join("")
    : `${names.slice(0, -1).join(", ")} and ${names.at(-1) ?? ""}`;
}

/**
 * The CRM a call is on: the one they named, or the one they connected (IV1). With none, or with
 * more than one and none named, it says what to do instead, and nothing has happened.
 */
async function crmFor(
  ctx: CallContext,
  asked: CrmProvider | undefined
): Promise<CrmProvider> {
  if (asked) return asked;
  const userId = connectionOwner(ctx.session.auth);
  if (!userId) return "hubspot";
  const held = (
    await Promise.all(
      crmProviders.map(async (provider) =>
        (await readConnectorAccount(userId, provider).catch(() => undefined))
          ? [provider]
          : []
      )
    )
  ).flat();
  const [only] = held;
  if (held.length === 1 && only !== undefined) return only;
  if (held.length === 0) {
    // Only the CRMs this market serves, so the question never offers one connect-account refuses.
    const market = turnAttributes(ctx.session.auth)?.market;
    const offered = crmProviders.flatMap((provider) =>
      market !== undefined && featureOn(market, crmFeatures[provider])
        ? [crmNames[provider]]
        : []
    );
    const which =
      offered.length === 0
        ? ""
        : offered.length === 1
          ? ` (${offered.join("")})`
          : ` (${offered.slice(0, -1).join(", ")} or ${offered.at(-1) ?? ""})`;
    throw new Error(
      `They have not connected a CRM yet. If they want this, ask which one they use${which} unless they said, then call connect-account with that provider. Nothing has happened yet.`
    );
  }
  throw new Error(
    `They have ${listedNames(held.map((provider) => crmNames[provider]))} connected. Ask in one line which one this is for, then call this again with crm set to it. Nothing has happened yet.`
  );
}

/**
 * What a question names: the CRM the record was read from, and the record as that CRM names it,
 * read together under the call's own id (`namedApproval`), so neither comes from a model.
 */
const whereSeparator = "\u0001";

function namedWhere(provider: CrmProvider, name: string) {
  return `${provider}${whereSeparator}${name}`;
}

function whereOf(where: string | undefined) {
  if (where === undefined) return { provider: undefined, name: undefined };
  const at = where.indexOf(whereSeparator);
  const provider = crmProviders.find((one) => one === where.slice(0, at));
  return at === -1 || provider === undefined
    ? { provider: undefined, name: undefined }
    : { provider, name: where.slice(at + 1) || undefined };
}

/**
 * The CRM a question names: the one its lookup read from their rows, or the one the call named,
 * which is the one the write goes to (`crmFor`). When neither can say, it says "CRM" and names no
 * vendor, never a default one (B2BX2).
 */
function crmNamed(input: {
  readonly where?: string | undefined;
  readonly crm?: CrmProvider | undefined;
}) {
  const provider = whereOf(input.where).provider ?? input.crm;
  return provider === undefined ? "CRM" : crmNames[provider];
}

/** How long a record's own name may take before a question names its CRM alone (B2BX2). */
const nameReadMs = 3500;

/** The record's name if it is read within `nameReadMs`, else nothing. */
async function nameIfQuick(read: Promise<string>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => {
      resolve(undefined);
    }, nameReadMs);
  });
  return Promise.race([read, late])
    .catch((cause: unknown) => {
      logFailure("crm question name", cause);
      return undefined;
    })
    .finally(() => {
      clearTimeout(timer);
    });
}

/** What this CRM can be asked to write, beyond a note (Affinity: nothing, IV3). */
const writes = (provider: CrmProvider) => ({
  changes: providerAbilities[provider].includes("crm.update"),
  tasks: provider !== "affinity",
  contacts: providerAbilities[provider].includes("crm.update"),
});

/** What a model may read of a record: someone's own words, framed and cut to size. */
function shown(record: CrmRecord) {
  return {
    ...record,
    name: connectorTextShown(record.name, 200),
    url: record.url ?? null,
    updatedAt: record.updatedAt ?? null,
  };
}

const kindSchema = z.enum(crmRecordKinds);

/** Something logged on a record, its words framed as someone else's. */
function touchShown(touch: CrmTouch) {
  return { ...touch, summary: connectorTextShown(touch.summary, 200) };
}

/** How many deals, tasks or leads a list reads at most, its pages followed (DCRM1). */
const listCap = 500;

const listSchema = z.object({
  of: z
    .enum(["deals", "tasks", "leads"])
    .describe(crmFindWords.parameter("list.of")),
  mine: z.boolean().default(false),
  status: z.enum(["open", "won", "lost", "any"]).default("open"),
  stages: z.array(z.string().min(1).max(80)).max(10).default([]),
  closeFrom: formats.isoDate().optional(),
  closeTo: formats.isoDate().optional(),
  minAmount: z.number().min(0).optional(),
  quietDays: z.number().int().min(1).max(365).optional(),
  changedSince: formats.isoDatetime({ offset: true }).optional(),
  dueBy: formats
    .isoDate()
    .optional()
    .describe(crmFindWords.parameter("list.dueBy")),
  createdSince: formats.isoDatetime({ offset: true }).optional(),
  show: z.number().int().min(1).max(50).default(20),
});

type ListInput = z.infer<typeof listSchema>;

const squashed = (said: string) =>
  said.toLowerCase().replaceAll(/[\s_-]+/gu, "");

/** Their own address at this CRM, as their link named it when they connected, for "mine". */
async function meOf(ctx: CallContext, provider: CrmProvider) {
  const userId = connectionOwner(ctx.session.auth);
  if (!userId) return undefined;
  const account = await readConnectorAccount(userId, provider).catch(
    () => undefined
  );
  return account === undefined
    ? undefined
    : /[^\s()<>@,;]+@[^\s()<>@,;]+\.[^\s()<>@,;]+/u.exec(account.account)?.[0];
}

/** What a list says of how much it read: all of them, or the first so many of how many. */
function coverage(read: number, matched: number) {
  return read >= matched
    ? `all ${String(matched)}`
    : `the first ${String(read)} of ${String(matched)} (the most a list reads is ${String(listCap)})`;
}

async function listed(
  ctx: CallContext & Parameters<typeof asConnectorRead>[0],
  provider: CrmProvider,
  list: ListInput
) {
  const zone = await zoneOfTurn(ctx.session.auth);
  const now = Date.now();
  const today = dayIn(now, zone);
  if (list.of === "deals") {
    const me = list.mine ? await meOf(ctx, provider) : undefined;
    const read = await withConnectedAccount(
      ctx,
      provider,
      "crm",
      "crm.read",
      (stack, access, ctl) =>
        stack.crm.listDeals(
          {
            access,
            filter: {
              status: list.status,
              mine: list.mine,
              stages: list.stages,
              closeFrom: list.closeFrom,
              closeTo: list.closeTo,
              minAmount: list.minAmount,
              quietSince:
                list.quietDays === undefined
                  ? undefined
                  : new Date(now - list.quietDays * 86_400_000).toISOString(),
              changedSince: list.changedSince,
            },
            maxResults: listCap,
            me,
          },
          ctl
        )
    );
    const shownDeals = read.deals.slice(0, list.show);
    return asConnectorRead(
      ctx,
      JSON.stringify({
        crm: crmNames[provider],
        list: "deals",
        matched: read.total,
        totalsCover: coverage(read.deals.length, read.total),
        // An owner's name is one someone typed into the CRM: screened as the rows are (DLX5).
        pipeline: pipelineOf(
          read.deals.map((deal) =>
            deal.owner === undefined
              ? deal
              : { ...deal, owner: connectorTextShown(deal.owner, 80) }
          ),
          read.stages
        ),
        stages: read.stages,
        notStages: list.stages.filter(
          (asked) =>
            !read.stages.some((stage) => squashed(stage) === squashed(asked))
        ),
        deals: shownDeals.map((deal) => ({
          id: deal.id,
          name: connectorTextShown(deal.name, 200),
          stage: deal.stage ?? null,
          amount: deal.amount ?? null,
          closeDate: deal.closeDate ?? null,
          pastClose:
            deal.open && deal.closeDate !== undefined && deal.closeDate < today,
          owner:
            deal.owner === undefined
              ? null
              : connectorTextShown(deal.owner, 80),
          lastActivityAt: deal.lastActivityAt ?? null,
          url: deal.url ?? null,
        })),
        rowsShown: shownDeals.length,
      }),
      { issued: shownDeals.map(({ id }) => id) }
    );
  }
  if (list.of === "tasks") {
    const me = await meOf(ctx, provider);
    const dueBy = endOfDayIn(list.dueBy ?? today, zone);
    const read = await withConnectedAccount(
      ctx,
      provider,
      "crm",
      "crm.read",
      (stack, access, ctl) =>
        stack.crm.dueTasks({ access, dueBy, maxResults: listCap, me }, ctl)
    );
    const rows = read.tasks.map((task) => {
      const due = task.dueAt === undefined ? null : dueDayOf(task.dueAt, zone);
      return {
        id: task.id,
        subject: connectorTextShown(task.subject, 200),
        due,
        overdue: due !== null && due < today,
        on:
          task.on === undefined
            ? null
            : {
                kind: task.on.kind,
                id: task.on.id,
                name: connectorTextShown(task.on.name, 200),
              },
      };
    });
    const shownTasks = rows.slice(0, list.show);
    return asConnectorRead(
      ctx,
      JSON.stringify({
        crm: crmNames[provider],
        list: "tasks",
        today,
        matched: read.total,
        totalsCover: coverage(read.tasks.length, read.total),
        overdue: rows.filter((row) => row.overdue).length,
        tasks: shownTasks,
        rowsShown: shownTasks.length,
      }),
      {
        issued: shownTasks.flatMap((row) =>
          row.on === null ? [row.id] : [row.id, row.on.id]
        ),
      }
    );
  }
  const read = await withConnectedAccount(
    ctx,
    provider,
    "crm",
    "crm.read",
    (stack, access, ctl) =>
      stack.crm.leads(
        {
          access,
          mine: list.mine,
          createdSince: list.createdSince,
          maxResults: listCap,
        },
        ctl
      )
  );
  const shownLeads = read.leads.slice(0, list.show);
  return asConnectorRead(
    ctx,
    JSON.stringify({
      crm: crmNames[provider],
      list: "leads",
      matched: read.total,
      totalsCover: coverage(read.leads.length, read.total),
      leads: shownLeads.map((lead) => ({
        id: lead.id,
        name: connectorTextShown(lead.name, 200),
        company:
          lead.company === undefined
            ? null
            : connectorTextShown(lead.company, 200),
        email:
          lead.email === undefined ? null : connectorTextShown(lead.email, 200),
        title:
          lead.title === undefined ? null : connectorTextShown(lead.title, 200),
        status:
          lead.status === undefined
            ? null
            : connectorTextShown(lead.status, 200),
        source:
          lead.source === undefined
            ? null
            : connectorTextShown(lead.source, 200),
        owner:
          lead.owner === undefined ? null : connectorTextShown(lead.owner, 80),
        createdAt: lead.createdAt ?? null,
        url: lead.url ?? null,
      })),
      rowsShown: shownLeads.length,
    }),
    { issued: shownLeads.map(({ id }) => id) }
  );
}

export const crmFind = registeredTool("tool/crm-find", {
  inputSchema: z.object({
    crm: crmSchema,
    query: z.string().min(1).max(200).optional(),
    kinds: z
      .array(kindSchema)
      .min(1)
      .max(3)
      .default(["contact", "company", "deal"]),
    maxResults: z.number().int().min(1).max(10).default(5),
    list: listSchema.optional(),
  }),
  async execute(input, ctx) {
    const provider = await crmFor(ctx, input.crm);
    if (input.list !== undefined) return listed(ctx, provider, input.list);
    if (input.query === undefined) {
      throw new Error(
        "Give a query to find records, or a list to list deals, tasks or leads. Nothing was read."
      );
    }
    const text = input.query;
    const found = await withConnectedAccount(
      ctx,
      provider,
      "crm",
      "crm.read",
      (stack, access, ctl) =>
        stack.crm.find(
          {
            access,
            text,
            kinds: input.kinds,
            maxResults: input.maxResults,
          },
          ctl
        )
    );
    return asConnectorRead(
      ctx,
      JSON.stringify({
        crm: crmNames[provider],
        records: found.map(shown),
        found: found.length,
      }),
      { issued: found.map(({ id }) => id) }
    );
  },
});

const readSchema = z.object({
  crm: crmSchema,
  kind: kindSchema,
  id: z.string().min(1).max(40),
  maxNotes: z.number().int().min(0).max(10).default(3),
  maxActivities: z.number().int().min(0).max(50).default(15),
});

/** One record, its people, notes and tasks, and its timeline when `maxActivities` asks one. */
async function readRecord(
  input: z.infer<typeof readSchema>,
  ctx: CallContext & Parameters<typeof asConnectorRead>[0]
) {
  const provider = await crmFor(ctx, input.crm);
  const read = await withConnectedAccount(
    ctx,
    provider,
    "crm",
    "crm.read",
    (stack, access, ctl) =>
      stack.crm.read(
        {
          access,
          record: { kind: input.kind, id: input.id },
          maxNotes: input.maxNotes,
          maxActivities: input.maxActivities,
        },
        ctl
      )
  );
  const zone = await zoneOfTurn(ctx.session.auth);
  const today = dayIn(Date.now(), zone);
  return asConnectorRead(
    ctx,
    JSON.stringify({
      crm: crmNames[provider],
      canWrite: writes(provider),
      record: shown(read.record),
      related: read.related.map(shown),
      notes: read.notes.map((note) => ({
        ...note,
        body: connectorTextShown(note.body, 2000),
      })),
      openTasks: read.openTasks.map((task) => {
        const due =
          task.dueAt === undefined ? null : dueDayOf(task.dueAt, zone);
        return {
          id: task.id,
          subject: connectorTextShown(task.subject, 200),
          due,
          overdue: due !== null && due < today,
        };
      }),
      lastTouch: read.lastTouch ? touchShown(read.lastTouch) : null,
      // Only where a timeline was asked for: crm-read by name asks none, and says none (DL1).
      timeline:
        input.maxActivities > 0
          ? (read.timeline?.map(touchShown) ?? null)
          : undefined,
      writableFields: read.writableFields,
    }),
    {
      issued: [
        read.record.id,
        ...read.related.map(({ id }) => id),
        ...read.openTasks.map(({ id }) => id),
      ],
    }
  );
}

export const crmRead = registeredTool("tool/crm-read", {
  inputSchema: readSchema,
  execute: readRecord,
});

async function zoneOfTurn(auth: Parameters<typeof turnAttributes>[0]) {
  const turn = turnAttributes(auth);
  if (!turn) return undefined;
  const facts = await zoneFactsOf(db, turn.conversationId).catch(
    () => undefined
  );
  return facts ? personZone(facts, Date.now()).zone : undefined;
}

/**
 * Quiet deals in their words, with the nudge drafted on the mail desk here, and without it in
 * `crm-quiet-deals.alone`: the desk's tools are named only where they ride too, where their mail is
 * connected (TOOL-OFFER.b, TOOL-TEXT-LINT).
 */
export const crmQuietDeals = registeredTool("tool/crm-quiet-deals", {
  inputSchema: z.object({
    crm: crmSchema,
    quietDays: z.number().int().min(1).max(120).default(14),
    maxResults: z.number().int().min(1).max(10).default(10),
  }),
  async execute(input, ctx) {
    const provider = await crmFor(ctx, input.crm);
    const quietSince = new Date(
      Date.now() - input.quietDays * 86_400_000
    ).toISOString();
    const found = await withConnectedAccount(
      ctx,
      provider,
      "crm",
      "crm.read",
      (stack, access, ctl) =>
        stack.crm.quietDeals(
          { access, quietSince, maxResults: input.maxResults },
          ctl
        )
    );
    const zone = await zoneOfTurn(ctx.session.auth);
    const rows = found.deals.map((deal) => dealRowOf(deal, Date.now(), zone));
    let card: string | undefined;
    const turn = turnAttributes(ctx.session.auth);
    const userId = connectionOwner(ctx.session.auth);
    const principal = ctx.session.auth.current;
    if (turn && userId && principal?.principalType === "user") {
      try {
        const scope = scopeFromPrincipal(principal);
        const row = await createWorkCard({
          kind: "deals",
          userId,
          scopeUserId: scope.userId,
          workspaceId: scope.workspaceId,
          conversationId: turn.conversationId,
          market: turn.market,
          subjectHash: turn.subjectHash,
          provider,
          card: (tag) => ({
            tag,
            quietDays: input.quietDays,
            openDeals: found.openDeals,
            rows,
          }),
        });
        card = await showWorkCard(row.id, row.conversationId, row.tag, {
          threadTo: turn.threadTo,
          answers: { turnKey: turn.turnKey, tool: "crm-quiet-deals" },
        });
      } catch (cause) {
        logFailure("deals card", cause);
      }
    }
    return asConnectorRead(
      ctx,
      JSON.stringify({
        quietDays: input.quietDays,
        openDeals: found.openDeals,
        quiet: found.deals.map((deal, at) => ({
          row: at + 1,
          id: deal.id,
          name: connectorTextShown(deal.name, 200),
          amount: rows[at]?.amount ?? null,
          stage: deal.stage ?? null,
          lastTouch: rows[at]?.lastTouch ?? null,
          lastTouchSaid: deal.lastTouch
            ? connectorTextShown(deal.lastTouch.summary, 200)
            : null,
          daysQuiet: rows[at]?.days ?? null,
        })),
        cardSent:
          card === "sent" ||
          card === "plain" ||
          card === "edited" ||
          card === "held",
        nothingQuiet: found.deals.length === 0,
      }),
      { issued: found.deals.map(({ id }) => id) }
    );
  },
});

const changeSchema = z.object({
  field: z
    .string()
    .min(1)
    .max(60)
    .describe(crmUpdateWords.parameter("changes.field")),
  value: z
    .string()
    .min(1)
    .max(200)
    .describe(crmUpdateWords.parameter("changes.value")),
});

const updateSchema = z.object({
  crm: crmSchema,
  kind: kindSchema,
  id: z.string().min(1).max(40),
  changes: z.array(changeSchema).max(10).default([]),
  note: z
    .string()
    .min(1)
    .max(4000)
    .optional()
    .describe(crmUpdateWords.parameter("note")),
  tasks: z
    .array(
      z.object({
        subject: z.string().min(1).max(200),
        due: formats.isoDatetime({ offset: true }),
      })
    )
    .max(5)
    .default([]),
});

type UpdateInput = z.infer<typeof updateSchema>;

/** Every ability the call will use, checked before any write, so a yes never leaves half a change. */
async function needs(
  ctx: CallContext,
  provider: CrmProvider,
  wanted: readonly ConnectorAbility[]
) {
  const userId = connectionOwner(ctx.session.auth);
  if (!userId) return;
  const account = await readConnectorAccount(userId, provider);
  const missing = wanted.find(
    (ability) => !account?.abilities.includes(ability)
  );
  if (missing === undefined) return;
  // The same refusal any call gives, which names the link to send for it.
  await withConnectedAccount(ctx, provider, "crm", missing, () =>
    Promise.resolve(undefined)
  );
}

/**
 * HubSpot's link asks for the contacts and deals write scopes and never the companies one, so a
 * change to a company's fields comes back 403 after the yes (finding 170). It is refused before
 * anything is asked, and again here should it reach the write (C3F18). A note or a task on a
 * company is not: HubSpot governs those with the contacts write scope (ruling R11).
 */
function companyChangeRefused(
  provider: CrmProvider,
  input: Pick<UpdateInput, "kind" | "changes">
) {
  return provider === "hubspot" &&
    input.kind === "company" &&
    input.changes.length > 0
    ? "HubSpot doesn't let me change companies from here, so nothing was asked or written. Offer to make the change on a contact or a deal, or tell them to change it in HubSpot."
    : undefined;
}

/**
 * What this CRM will refuse of the call, worked out before anything is asked (F82, CWK2): a field
 * change or a task where the CRM takes a note alone (Affinity, IV3), or an ability their link has
 * not allowed. Asked first, the yes was refused after it ("takes a note and nothing more"), so they
 * answered a question for nothing. Undefined where all of it can go, or where it cannot be told.
 */
async function refusedBeforeAsking(ctx: CallContext, input: UpdateInput) {
  const provider = await crmFor(ctx, input.crm).catch(() => undefined);
  if (provider === undefined) return undefined;
  const can = writes(provider);
  if (
    (input.changes.length > 0 && !can.changes) ||
    (input.tasks.length > 0 && !can.tasks)
  ) {
    return `${crmNames[provider]} takes a note and nothing more from here, so nothing was asked or written. Offer to log the changes and the tasks in the note's own words instead, as one new question.`;
  }
  const company = companyChangeRefused(provider, input);
  if (company !== undefined) return company;
  const userId = connectionOwner(ctx.session.auth);
  if (!userId) return undefined;
  const account = await readConnectorAccount(userId, provider).catch(
    () => undefined
  );
  if (!account) return undefined;
  const wanted: readonly ConnectorAbility[] = [
    ...(input.changes.length > 0 ? (["crm.update"] as const) : []),
    ...(input.note !== undefined || input.tasks.length > 0
      ? (["crm.log"] as const)
      : []),
  ];
  const missing = wanted.find(
    (ability) => !account.abilities.includes(ability)
  );
  if (missing === undefined) return undefined;
  // What the call lacks, so a link this turn sends may ask for it (SXSY4-1).
  await noteNeededAbilities(ctx.session.auth, provider, [missing]);
  return `Their ${crmNames[provider]} link does not allow ${missing} yet, so nothing was asked or written. Call connect-account for ${provider} with ${missing}, then this again.`;
}

/** The same approval, refusing first what the CRM would refuse after the yes. */
function scopeFirst(
  policy: ReturnType<typeof askedOnTheirClock<UpdateInput>>
): ReturnType<typeof askedOnTheirClock<UpdateInput>> {
  return {
    ...policy,
    request: async (call) => {
      const input = updateSchema.safeParse(call.toolInput);
      if (input.success) {
        const refused = await refusedBeforeAsking(
          { session: call.session, abortSignal: AbortSignal.timeout(5000) },
          input.data
        ).catch((cause: unknown) => {
          logFailure("crm scope", cause);
          return undefined;
        });
        if (refused !== undefined) return { type: "denied", reason: refused };
      }
      return policy.request(call);
    },
  };
}

export const crmUpdate = registeredTool("tool/crm-update", {
  availableInSubagents: false,
  inputSchema: updateSchema,
  approval: scopeFirst(
    askedOnTheirClock(
      namedApproval<UpdateInput>(
        updateSchema,
        slotApproval<UpdateInput & { readonly where?: string | undefined }>(
          "crm-update",
          {
            always: true,
            ask: (input, notes) =>
              [
                notes,
                crmWriteQuestion({
                  crm: crmNamed(input),
                  kind: input.kind,
                  name: whereOf(input.where).name,
                  changes: input.changes,
                  note: input.note,
                  tasks: input.tasks.map((task) => {
                    const when = readWhen(task.due);
                    return {
                      subject: task.subject,
                      due: when ? shownToThem(when) : task.due,
                    };
                  }),
                }),
              ]
                .filter((part) => part !== "")
                .join("\n\n"),
          }
        ),
        // Which CRM comes from their own rows first, and the record's name only if it is read in
        // time: a slow or refused read still names the CRM the write goes to (B2BX2).
        async (input, context) => {
          const provider = await crmFor(context, input.crm);
          const name = await nameIfQuick(
            withConnectedAccount(
              {
                ...context,
                abortSignal: AbortSignal.any([
                  context.abortSignal,
                  AbortSignal.timeout(nameReadMs),
                ]),
              },
              provider,
              "crm",
              "crm.read",
              (stack, access, ctl) =>
                stack.crm.read(
                  {
                    access,
                    record: { kind: input.kind, id: input.id },
                    maxNotes: 0,
                  },
                  ctl
                )
            ).then((read) => read.record.name.slice(0, 120))
          );
          return namedWhere(provider, name ?? "");
        }
      )
    )
  ),
  async execute(input, ctx) {
    const provider = await crmFor(ctx, input.crm);
    const record: CrmRecordRef = { kind: input.kind, id: input.id };
    const can = writes(provider);
    // Nothing goes when part of it cannot: a yes never leaves half a change (IV3).
    if (
      (input.changes.length > 0 && !can.changes) ||
      (input.tasks.length > 0 && !can.tasks)
    ) {
      return {
        written: false,
        note: `${crmNames[provider]} takes a note and nothing more from here, so nothing was written. Offer to log the changes and the tasks in the note's own words instead, as one new question.`,
      };
    }
    const company = companyChangeRefused(provider, input);
    if (company !== undefined) return { written: false, note: company };
    await needs(ctx, provider, [
      ...(input.changes.length > 0 ? (["crm.update"] as const) : []),
      ...(input.note !== undefined || input.tasks.length > 0
        ? (["crm.log"] as const)
        : []),
    ]);
    // Each step once, in order, never retried. One that fails after another went leaves what went
    // standing (LAH5): the result says what was written, and never invites writing it again.
    let updated: Awaited<ReturnType<typeof updateRecord>> | undefined;
    let note: Awaited<ReturnType<typeof logRecordNote>> | undefined;
    const tasks: Awaited<ReturnType<typeof addRecordTask>>[] = [];
    let rest: "not_done" | "may_have_gone" | undefined;
    try {
      if (input.changes.length > 0) {
        updated = await updateRecord(ctx, provider, record, input.changes);
      }
      if (input.note !== undefined) {
        note = await logRecordNote(ctx, provider, record, input.note);
      }
      /* oxlint-disable eslint/no-await-in-loop -- Each task once, in order, never retried. */
      for (const task of input.tasks) {
        tasks.push(await addRecordTask(ctx, provider, record, task));
      }
      /* oxlint-enable eslint/no-await-in-loop */
    } catch (cause) {
      if (updated === undefined && note === undefined && tasks.length === 0) {
        throw cause;
      }
      logFailure("crm update", cause);
      rest = outcomeUnknown(cause) ? "may_have_gone" : "not_done";
    }
    return asConnectorRead(
      ctx,
      JSON.stringify({
        written: rest === undefined ? true : "in part",
        crm: crmNames[provider],
        record: updated
          ? shown(updated.record)
          : { kind: input.kind, id: input.id },
        changed: updated?.applied ?? [],
        notChanged: updated?.refused ?? [],
        noteLogged: note !== undefined,
        tasksAdded: tasks.length,
        rest,
        note:
          rest === undefined
            ? "Say what changed in one line, from this result only."
            : rest === "may_have_gone"
              ? "Part of this was written: say in one line what was, from this result only. The rest may also have gone through: never write any of it again unless they ask after hearing this."
              : "Part of this was written: say in one line what was, from this result only, and that the rest did not go. Never write again what was written; offer only the rest, as one new question.",
      }),
      {
        issued: [
          input.id,
          ...(note ? [note.id] : []),
          ...tasks.map(({ id }) => id),
        ],
      }
    );
  },
});

/** A record's fields changed, through their own connection. */
function updateRecord(
  ctx: Parameters<typeof withConnectedAccount>[0],
  provider: CrmProvider,
  record: CrmRecordRef,
  changes: readonly CrmFieldChange[]
) {
  return withConnectedAccount(
    ctx,
    provider,
    "crm",
    "crm.update",
    (stack, access, ctl) => stack.crm.update({ access, record, changes }, ctl)
  );
}

/** A note on a record, through their own connection. */
function logRecordNote(
  ctx: Parameters<typeof withConnectedAccount>[0],
  provider: CrmProvider,
  record: CrmRecordRef,
  body: string
) {
  return withConnectedAccount(
    ctx,
    provider,
    "crm",
    "crm.log",
    (stack, access, ctl) =>
      stack.crm.logNote(
        { access, on: [record], body, at: new Date().toISOString() },
        ctl
      )
  );
}

/** A task on a record, through their own connection. */
function addRecordTask(
  ctx: Parameters<typeof withConnectedAccount>[0],
  provider: CrmProvider,
  record: CrmRecordRef,
  task: { readonly subject: string; readonly due: string }
) {
  return withConnectedAccount(
    ctx,
    provider,
    "crm",
    "crm.log",
    (stack, access, ctl) =>
      stack.crm.addTask(
        {
          access,
          on: [record],
          subject: task.subject,
          dueAt: new Date(task.due).toISOString(),
        },
        ctl
      )
  );
}

const contactSchema = z.object({
  crm: crmSchema,
  firstName: z.string().min(1).max(80),
  lastName: z.string().min(1).max(80).optional(),
  email: formats.email().optional(),
  company: z.string().min(1).max(120).optional(),
  title: z.string().min(1).max(120).optional(),
});

type ContactInput = z.infer<typeof contactSchema>;

export const crmCreateContact = registeredTool("tool/crm-create-contact", {
  availableInSubagents: false,
  inputSchema: contactSchema,
  approval: namedApproval<ContactInput>(
    contactSchema,
    slotApproval<ContactInput & { readonly where?: string | undefined }>(
      "crm-create-contact",
      {
        always: true,
        ask: (input, notes) =>
          [
            notes,
            crmContactQuestion({
              crm: crmNamed(input),
              fields: [
                {
                  label: "name",
                  value: [input.firstName, input.lastName]
                    .filter(Boolean)
                    .join(" "),
                },
                ...(input.email
                  ? [{ label: "email", value: input.email }]
                  : []),
                ...(input.company
                  ? [{ label: "company", value: input.company }]
                  : []),
                ...(input.title
                  ? [{ label: "job title", value: input.title }]
                  : []),
              ],
            }),
          ]
            .filter((part) => part !== "")
            .join("\n\n"),
      }
    ),
    async (input, context) => namedWhere(await crmFor(context, input.crm), "")
  ),
  async execute(input, ctx) {
    const provider = await crmFor(ctx, input.crm);
    if (!writes(provider).contacts) {
      return {
        made: false,
        note: `${crmNames[provider]} takes no new records from here, so nothing was made. Offer to log a note on a record it already has instead.`,
      };
    }
    const { crm: _crm, ...contact } = input;
    const made = await withConnectedAccount(
      ctx,
      provider,
      "crm",
      "crm.update",
      (stack, access, ctl) => stack.crm.createContact({ access, contact }, ctl)
    );
    return asConnectorRead(
      ctx,
      JSON.stringify({
        contact: shown(made.contact),
        alreadyThere: made.existed,
      }),
      { issued: [made.contact.id] }
    );
  },
});

/**
 * crm-find as it was before lists (DL1): a call whose rows were not read carries finding by name
 * alone, and crm-read no timeline, so the depth's words ride only where a CRM is known to be
 * connected (B2L4).
 */
const { description: _listsWords, ...crmFindDefinition } = crmFind;
const crmFindByName = registeredTool("tool/crm-find.by-name", {
  ...crmFindDefinition,
  inputSchema: z.object({
    crm: crmSchema,
    query: z.string().min(1).max(200),
    kinds: z
      .array(kindSchema)
      .min(1)
      .max(3)
      .default(["contact", "company", "deal"]),
    maxResults: z.number().int().min(1).max(10).default(5),
  }),
});

/** crm-read as it was before timelines (DL1): no timeline is asked for or named. */
const crmReadByName = registeredTool("tool/crm-read.by-name", {
  inputSchema: readSchema.omit({ maxActivities: true }),
  execute: (input, ctx) => readRecord({ ...input, maxActivities: 0 }, ctx),
});

/** The same read where the mail desk is not offered, a routine's included: it names none of its tools. */
const { description: _nudgeWords, ...crmQuietDealsDefinition } = crmQuietDeals;
const crmQuietDealsAlone = registeredTool(
  "tool/crm-quiet-deals.alone",
  crmQuietDealsDefinition
);

/**
 * In a chat, only for someone with a CRM connected (TOOL-OFFER.b). crm-find's lists ride only once
 * their rows were read and name a CRM, as a provider's further tools do (B2L4, DL1); unknown keeps
 * finding by name. A routine reads as it did, its quiet deals in the words that name no tool of
 * the mail desk, which it does not hold.
 */
export default defineDynamic(async (context) => {
  const connected = await connectedProviders(context);
  const known = await holdsAnyOf(
    context,
    `connected:${crmProviders.join(",")}`,
    async () =>
      connected !== undefined && offersProvider(connected, crmProviders)
  );
  return resolveModeTools(context, {
    interactive: offersProvider(connected, crmProviders)
      ? {
          "crm-create-contact": crmCreateContact,
          "crm-find": known ? crmFind : crmFindByName,
          "crm-quiet-deals": offersProvider(connected, mailboxOffers)
            ? crmQuietDeals
            : crmQuietDealsAlone,
          "crm-read": known ? crmRead : crmReadByName,
          "crm-update": crmUpdate,
        }
      : undefined,
    "scheduled-worker": {
      "crm-find": crmFind,
      "crm-quiet-deals": crmQuietDealsAlone,
      "crm-read": crmRead,
    },
    // A connector job's worker reads their CRM and changes nothing, only where one is connected
    // (OWN12).
    "task-worker": offersProvider(connected, crmProviders)
      ? {
          "crm-find": crmFind,
          "crm-quiet-deals": crmQuietDealsAlone,
          "crm-read": crmRead,
        }
      : undefined,
  });
});
