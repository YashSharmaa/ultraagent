/**
 * What each screen of the app reads (wave 9, 9D; decisions AP4 to AP9): the same services the chat
 * answers from, so the app and the chat never disagree. The board is `errandsOf`, memory is the
 * memory page's own reads, activity is the ledger in its own words, privacy is `publicStatement`
 * and `whatWeHoldText`, and a page is drawn by the page renderer from what is stored. Nothing here
 * writes, and nothing here reaches a model.
 */
import { incognitoOpenFor } from "@db/services/incognito";
import { voiceAudioChoiceOf } from "@db/services/privacy-choices";
import { productionComposition } from "@compose/production";
import controlPlane from "@config/control-plane";
import {
  deletionSteps,
  inviteState,
  pageFieldsOf,
  promiseLinesOf,
} from "@core/app/model";
import type {
  AppView,
  DeletionStep,
  InviteState,
  PageField,
} from "@core/app/model";
import { connectorStatus } from "@core/app/model";
import type { ConnectorStatus } from "@core/app/model";
import { invitesEachOf, testerIssuer } from "@core/beta/invite";
import { publicStatement } from "@core/compliance/public-record";
import { channelNameOf } from "@core/rights/copy";
import { incompleteOfCounts } from "@core/rights/disconnect";
import { ownEntry } from "@core/control-plane/decide";
import type { ControlPlane } from "@core/control-plane/types";
import { errandHasEnded } from "@core/errands/model";
import type { ErrandState, ErrandView } from "@core/errands/model";
import { pageHtml } from "@core/pages/render";
import { storedPageSchema } from "@core/pages/model";
import type { StoredPage } from "@core/pages/model";
import {
  connectorAbilities,
  connectorProviders,
  credentialKindOf,
} from "@core/ports/connector";
import type { ConnectorProvider } from "@core/ports/connector";
import { fillName } from "@core/turn/entry";
import { guideGroups, readAbilities } from "@core/turn/abilities";
import { spokenReplyRefusal } from "@core/media/spoken-replies";
import { ageModeNow } from "@core/compliance/blocks";
import { db } from "@db";
import { addressOfUser, listSenders } from "@db/services/agent-mail";
import {
  appDeletionsOf,
  connectorAccountsOf,
  pageOfPerson,
  pagesOfPerson,
} from "@db/services/app";
import { listBetaInvites } from "@db/services/beta";
import { browserSessionsOfTask } from "@db/services/browsers";
import { directChatsOf, identitiesOfAccount } from "@db/services/channel-links";
import {
  activityOfPerson,
  memoryDayOf,
  memoryOfPerson,
} from "@db/services/memory-page";
import { callNameOf } from "@db/services/portal";
import { openTasksOfConversation, workersOfTask } from "@db/services/tasks";
import {
  publicConnectOrigin,
  publicKeyOrigin,
} from "@shared/environment/origin";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { errandsOf } from "../errands/views";
import type { ErrandOwner } from "../errands/views";
import { whatItAllows } from "../google-workspace/connect";
import { pageOfBrowser, takeOverAllowed, watchLinkFor } from "../live/watch";
import { isMemoryCopy } from "../memory/snapshot";
import { logFailure } from "../messaging/trace";
import { pageCopyOf } from "../pages/copy";
import { personFromIdentity, whatWeHoldText } from "../rights/desk";
import type { RightsPerson } from "../rights/desk";
import { approvalsOf } from "./approvals";
import type { AppRoute, ApprovalItem } from "./approvals";
import type { AppPerson } from "./session";
import { offeredByTheGate } from "../messaging/offered";

const dayMs = 24 * 60 * 60_000;

/** The person's own direct chat on the channel they opened from, or their first one. */
export async function homeChatOf(person: AppPerson) {
  const chats = await directChatsOf(db, person.userId);
  return chats.find((chat) => chat.channel === person.channel) ?? chats[0];
}

/** The board's owner, as `errandsOf` reads it: their own chat on this channel. */
export async function ownerOf(
  person: AppPerson
): Promise<ErrandOwner | undefined> {
  const chat = await homeChatOf(person);
  if (!chat) return undefined;
  return {
    conversationId: chat.id,
    userId: person.userId,
    channel: chat.channel,
    market: chat.market,
    subjectHash: person.subjectHash,
  };
}

/** The rights desk's person, for what the chat's rights tools say. */
export async function rightsPersonOf(
  person: AppPerson
): Promise<RightsPerson | undefined> {
  const chat = await homeChatOf(person);
  if (!chat) return undefined;
  return personFromIdentity({
    userId: person.userId,
    channel: person.channel,
    senderId: person.externalId,
    market: person.market,
    conversation: {
      channel: person.channel,
      conversationId: chat.providerConversationId,
      deliveryHint: chat.deliveryHint ?? undefined,
    },
  });
}

function scopeOf(person: AppPerson) {
  return accessScopeForUser(`better-auth:${person.userId}`);
}

/** Their own today, for the dated lines the app shows (MEM-LOCAL-DAY). */
function todayOf(person: AppPerson) {
  return memoryDayOf(db, scopeOf(person), Date.now());
}

/** A count that could not be read is left out, never shown as nought. */
async function counted(read: () => Promise<number>) {
  try {
    return await read();
  } catch (cause) {
    logFailure("app count", cause);
    return undefined;
  }
}

// Home -----------------------------------------------------------------------------------------

export interface HomeView {
  readonly who: string | undefined;
  readonly market: string;
  readonly views: readonly AppView[];
  readonly counts: Partial<Readonly<Record<AppView, number>>>;
  readonly expiresAt: number;
}

export async function homeView(
  person: AppPerson,
  route: Pick<AppRoute, "attachSession">,
  plane: ControlPlane
): Promise<HomeView> {
  const owner = await ownerOf(person);
  const [who, approvals, board, live, pages, memory, connect] =
    await Promise.all([
      callNameOf(db, person.channel, person.externalId).catch(() => undefined),
      counted(async () => (await approvalsOf(person, route, plane)).length),
      counted(async () =>
        owner === undefined
          ? 0
          : (await errandsOf(owner, { adopt: false })).filter(
              (errand) => !errandHasEnded(errand.state)
            ).length
      ),
      counted(async () => (await liveOf(person, plane)).items.length),
      counted(
        async () =>
          (
            await pagesOfPerson(db, {
              userId: person.userId,
              now: new Date(),
              limit: 50,
            })
          ).filter((page) => !isMemoryCopy(page.name)).length
      ),
      counted(
        async () =>
          (await memoryOfPerson(db, scopeOf(person), await todayOf(person)))
            .length
      ),
      counted(
        async () =>
          (await connectorAccountsOf(db, person.userId)).filter(
            (account) => account.status === "active"
          ).length
      ),
    ]);
  const watching = liveAllowed(plane, person.market);
  return {
    who,
    market: person.market.toUpperCase(),
    views: [
      "approvals",
      "board",
      ...(watching ? (["live"] as const) : []),
      "pages",
      "memory",
      "connect",
      "privacy",
      "activity",
      "help",
    ],
    counts: { approvals, board, live, pages, memory, connect },
    expiresAt: person.expiresAt,
  };
}

// Approvals ------------------------------------------------------------------------------------

export async function approvalsView(
  person: AppPerson,
  route: Pick<AppRoute, "attachSession">,
  plane: ControlPlane
): Promise<{ readonly items: readonly ApprovalItem[] }> {
  return { items: await approvalsOf(person, route, plane) };
}

// The board ------------------------------------------------------------------------------------

export interface BoardItem {
  readonly id: string;
  readonly handle: number;
  readonly kind: ErrandView["kind"];
  readonly label: string;
  readonly state: ErrandState;
  readonly detail: string | undefined;
  readonly question: string | undefined;
  readonly createdAt: number;
  readonly endedAt: number | undefined;
  readonly nextAt: number | undefined;
  readonly lastValue: string | undefined;
  readonly steps: readonly {
    readonly place: number;
    readonly label: string;
    readonly state: ErrandState;
  }[];
  readonly picks: readonly {
    readonly title: string;
    readonly site: string;
    readonly link: string;
    readonly price: string | undefined;
  }[];
  readonly actions: readonly ("pause" | "resume" | "cancel" | "keep_going")[];
}

/** What a person can do to an errand from its detail, as the chat's own words do it (ER3). */
function actionsOf(errand: ErrandView): BoardItem["actions"] {
  if (errandHasEnded(errand.state)) {
    return errand.mayKeepGoing === true ? ["keep_going"] : [];
  }
  if (errand.state === "paused") return ["resume", "cancel"];
  return ["pause", "cancel"];
}

function boardItemOf(errand: ErrandView): BoardItem {
  return {
    id: errand.id,
    handle: errand.handle,
    kind: errand.kind,
    label: errand.label,
    state: errand.state,
    detail: errand.detail,
    question: errand.question,
    createdAt: errand.createdAt,
    endedAt: errand.endedAt,
    nextAt: errand.nextAt,
    lastValue: errand.lastValue,
    steps: errand.steps ?? [],
    picks: (errand.picks ?? []).map((pick) => ({
      title: pick.title,
      site: pick.site,
      link: pick.link,
      price: pick.price,
    })),
    actions: actionsOf(errand),
  };
}

export async function boardView(
  person: AppPerson
): Promise<{ readonly items: readonly BoardItem[] }> {
  const owner = await ownerOf(person);
  if (!owner) return { items: [] };
  const errands = await errandsOf(owner);
  return { items: errands.map(boardItemOf) };
}

// Watch live -----------------------------------------------------------------------------------

function liveAllowed(plane: ControlPlane, market: string) {
  const entry = ownEntry(plane.markets, market);
  return (
    entry?.features.liveView === true &&
    entry.browser?.liveView?.watchMode === true
  );
}

export interface LiveItem {
  readonly taskId: string;
  readonly label: string;
  readonly site: string | undefined;
  readonly watchUrl: string;
  readonly takeUrl: string | undefined;
}

/**
 * Their running jobs that have a browser open, each with its watch link (6C's own, the same one
 * the job's card carries), and take over where the market and the site allow it (N7).
 */
export async function liveOf(
  person: AppPerson,
  plane: ControlPlane
): Promise<{ readonly on: boolean; readonly items: readonly LiveItem[] }> {
  if (!liveAllowed(plane, person.market)) return { on: false, items: [] };
  const chats = await directChatsOf(db, person.userId);
  const roots = (
    await Promise.all(
      chats.map(({ id }) => openTasksOfConversation(db, id, { shown: true }))
    )
  ).flat();
  const items: LiveItem[] = [];
  /* oxlint-disable eslint/no-await-in-loop -- A job at a time; there are few. */
  for (const root of roots) {
    if (root.userId !== person.userId) continue;
    const workers = await workersOfTask(db, root.id);
    for (const task of [root, ...workers].toReversed()) {
      const [open] = await browserSessionsOfTask(task.id);
      if (!open) continue;
      const page = await pageOfBrowser({
        browserSessionId: open.sessionId,
        market: task.market,
        taskId: task.id,
      }).catch(() => undefined);
      const watch = await watchLinkFor({
        task,
        browserSessionId: open.sessionId,
        pageUrl: page,
      }).catch((cause: unknown) => {
        logFailure("app watch link", cause);
        return undefined;
      });
      if (!watch) continue;
      items.push({
        taskId: root.id,
        label: root.label,
        site: page === undefined ? undefined : siteOfPage(page),
        watchUrl: watch.url,
        takeUrl:
          page !== undefined && takeOverAllowed(plane, task.market, page)
            ? watch.takeUrl
            : undefined,
      });
      break;
    }
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return { on: true, items };
}

function siteOfPage(address: string) {
  try {
    return new URL(address).hostname.replace(/^www\./u, "");
  } catch {
    return undefined;
  }
}

// Pages ----------------------------------------------------------------------------------------

export interface PageListItem {
  readonly id: string;
  readonly title: string;
  readonly createdAt: number;
  readonly expiresAt: number;
  readonly shared: boolean;
  readonly editable: boolean;
}

export async function pagesView(
  person: AppPerson
): Promise<{ readonly items: readonly PageListItem[] }> {
  const rows = await pagesOfPerson(db, {
    userId: person.userId,
    now: new Date(),
    limit: 30,
  });
  return {
    items: rows
      // A copy of their memory page is drawn from the record, and is never theirs to edit.
      .filter((row) => !isMemoryCopy(row.name))
      .map((row) => ({
        id: row.id,
        title: row.title,
        createdAt: row.createdAt.getTime(),
        expiresAt: row.expiresAt.getTime(),
        shared: row.shared,
        editable: row.format === "page",
      })),
  };
}

export interface PageDetail {
  readonly id: string;
  readonly title: string;
  /** The page as its owner sees it, with no script: drawn in a frame that runs none. */
  readonly html: string;
  readonly fields: readonly PageField[];
  readonly version: string;
  readonly expiresAt: number;
}

/** A stored page's bytes read back through its schema, or undefined for one that is not ours. */
export function storedPageOf(bytes: Uint8Array): StoredPage | undefined {
  try {
    const parsed = storedPageSchema.safeParse(
      JSON.parse(new TextDecoder().decode(bytes))
    );
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

/** Its HTML with the page's own script taken out: nothing on it runs in the app. */
function withoutScripts(html: string) {
  return html.replaceAll(/<script\b[\s\S]*?<\/script>/giu, "");
}

export async function readPersonPage(person: AppPerson, id: string) {
  const row = await pageOfPerson(db, {
    userId: person.userId,
    id,
    now: new Date(),
  });
  if (!row || isMemoryCopy(row.name)) return undefined;
  const stack = productionComposition.stackFor(row.market, {
    asDeployment: true,
  });
  const ctl = { market: row.market, signal: AbortSignal.timeout(15_000) };
  const bytes = await stack.blob.get(row.blobKey, ctl);
  if (bytes === undefined) return undefined;
  return { row, stack, ctl, bytes };
}

export async function pageView(
  person: AppPerson,
  plane: ControlPlane,
  id: string,
  versionOf: (bytes: Uint8Array) => string
): Promise<PageDetail | undefined> {
  const found = await readPersonPage(person, id);
  if (!found) return undefined;
  const { row, bytes } = found;
  const page = row.format === "page" ? storedPageOf(bytes) : undefined;
  const html =
    page === undefined
      ? new TextDecoder().decode(bytes)
      : pageHtml(page, {
          mode: "owner",
          copy: pageCopyOf(plane),
          shareable: false,
        });
  return {
    id: row.id,
    title: row.title,
    html: withoutScripts(html),
    fields: page === undefined ? [] : pageFieldsOf(page),
    version: versionOf(bytes),
    expiresAt: row.expiresAt.getTime(),
  };
}

// Memory ---------------------------------------------------------------------------------------

export interface MemoryItem {
  readonly document: string;
  readonly index: number;
  readonly text: string;
  readonly kind: "said" | "rule" | "inferred";
  readonly until: string | undefined;
}

export async function memoryView(
  person: AppPerson
): Promise<{ readonly items: readonly MemoryItem[] }> {
  const entries = await memoryOfPerson(
    db,
    scopeOf(person),
    await todayOf(person)
  );
  return {
    items: entries.map((entry) => ({
      document: entry.documentKey,
      index: entry.index,
      text: entry.text,
      kind: entry.kind,
      until: entry.until,
    })),
  };
}

// Connections ----------------------------------------------------------------------------------

interface ConnectorCard {
  readonly provider: ConnectorProvider;
  readonly name: string;
  readonly status: ConnectorStatus;
  /**
   * The gate's own word on connecting it here, whatever is held: a lapsed account says nothing of
   * it, so a Reconnect is offered only on this (the UI round's fix stage, UIV2).
   */
  readonly connectable: boolean;
  /**
   * A connect for it can be offered here: the gate's word above, and the address its link opens on
   * exists (`connectOriginOf`). Reconnect and Add account stand on this, in the Mini App as on the
   * web account page (fix stage two).
   */
  readonly linkable: boolean;
  readonly byKey: boolean;
  readonly accounts: readonly {
    /** Their own name for it, `primary` for the first (9E, WA3). Never the address. */
    readonly account: string;
    readonly status: string;
    readonly allows: string;
    readonly since: number;
    readonly organization: string | undefined;
  }[];
  /** Google's line while the app is in Testing (CX27). */
  readonly weekly: boolean;
}

interface ChannelLine {
  readonly channel: string;
  readonly name: string;
  readonly state: "here" | "linked" | "off" | "open";
}

export interface ConnectView {
  readonly connectors: readonly ConnectorCard[];
  readonly channels: readonly ChannelLine[];
  readonly mail:
    | {
        readonly address: string;
        readonly senders: readonly string[];
      }
    | undefined;
  readonly invites:
    | {
        readonly each: number;
        readonly left: number;
        readonly items: readonly {
          readonly state: InviteState;
          readonly issuedAt: number;
          readonly expiresAt: number;
        }[];
      }
    | undefined;
}

/**
 * Where a provider's connect link opens: the keys address, behind our own TLS, for one connected by
 * a key typed on our page, and the fixed connect address for the rest. Undefined where there is
 * none, and then no link is minted or offered for it (WEB-1, WEB-2).
 */
export function connectOriginOf(provider: ConnectorProvider) {
  return credentialKindOf[provider] === "key"
    ? publicKeyOrigin()
    : publicConnectOrigin();
}

async function connectable(
  market: string,
  provider: ConnectorProvider,
  subject: string
) {
  try {
    return await productionComposition.stackFor(market).connectable(provider, {
      market,
      signal: AbortSignal.timeout(5000),
      correlationHash: subject,
    });
  } catch {
    return false;
  }
}

async function connectorsOf(person: AppPerson) {
  const accounts = await connectorAccountsOf(db, person.userId);
  return Promise.all(
    connectorProviders.map(async (provider): Promise<ConnectorCard> => {
      const theirs = accounts.filter(
        (account) => account.provider === provider
      );
      const allowed = await connectable(
        person.market,
        provider,
        person.subjectHash
      );
      const status = connectorStatus({
        connectable: allowed,
        accounts: theirs,
      });
      return {
        provider,
        name: controlPlane.copy.connect.providers[provider],
        status,
        connectable: allowed,
        linkable: allowed && connectOriginOf(provider) !== undefined,
        byKey: credentialKindOf[provider] === "key",
        accounts: theirs.map((account) => ({
          account: account.account,
          status: account.status,
          allows: whatItAllows(
            connectorAbilities.filter((ability) =>
              account.abilities.includes(ability)
            )
          ),
          since: account.createdAt.getTime(),
          organization: account.organizationDomain ?? undefined,
        })),
        weekly: provider === "google" && status === "connected",
      };
    })
  );
}

async function channelsOf(person: AppPerson, plane: ControlPlane) {
  const identities = await identitiesOfAccount(db, person.userId);
  const market = ownEntry(plane.markets, person.market);
  const lines: ChannelLine[] = [];
  for (const channel of ["telegram", "imessage", "whatsapp"] as const) {
    const linked = identities.some((identity) => identity.channel === channel);
    const open = market?.channels[channel]?.enabled === true;
    lines.push({
      channel,
      name: channelNameOf(channel),
      state:
        channel === person.channel
          ? "here"
          : linked
            ? "linked"
            : open
              ? "open"
              : "off",
    });
  }
  return lines;
}

async function mailOf(person: AppPerson) {
  const [door, address, senders] = await Promise.all([
    productionComposition.openMailDoor(),
    addressOfUser(db, person.userId),
    listSenders(db, person.userId),
  ]);
  const domain = door?.domain();
  if (!address || domain === undefined) return undefined;
  return {
    address: `${address.localPart}@${domain}`,
    senders: senders.map((sender) => sender.masked),
  };
}

async function invitesOf(person: AppPerson, plane: ControlPlane, now: number) {
  const each = invitesEachOf(plane, person.market);
  if (each === 0) return undefined;
  const issuer = testerIssuer(person.subjectHash);
  const mine = (await listBetaInvites(db, person.market)).filter(
    (row) => row.issuedBy === issuer
  );
  const items = mine.map((row) => ({
    state: inviteState(row, now),
    issuedAt: row.issuedAt.getTime(),
    expiresAt: row.expiresAt.getTime(),
  }));
  const taken = items.filter(
    (item) => item.state === "sent" || item.state === "joined"
  ).length;
  return { each, left: Math.max(0, each - taken), items };
}

export async function connectView(
  person: AppPerson,
  plane: ControlPlane
): Promise<ConnectView> {
  const now = Date.now();
  const [connectors, channels, mail, invites] = await Promise.all([
    connectorsOf(person),
    channelsOf(person, plane),
    mailOf(person).catch((cause: unknown) => {
      logFailure("app mail address", cause);
      return undefined;
    }),
    invitesOf(person, plane, now).catch((cause: unknown) => {
      logFailure("app invites", cause);
      return undefined;
    }),
  ]);
  return { connectors, channels, mail, invites };
}

// Data and privacy -----------------------------------------------------------------------------

export interface PrivacyView {
  readonly promises: readonly string[];
  readonly held: string;
  /** What they chose to keep less of (F41): their voice notes' sound, and incognito now. */
  readonly keeping: {
    readonly voice: "keep" | "drop";
    readonly incognito: boolean;
  };
  readonly deletions: readonly {
    readonly id: string;
    readonly provider: string;
    readonly account: string | undefined;
    readonly scope: "imported" | "disconnect";
    readonly steps: readonly DeletionStep[];
  }[];
}

/** The promises, from the same statement `/trust` renders, so they cannot drift (CX28). */
async function promisesOf(plane: ControlPlane) {
  const statement = publicStatement(await productionComposition.world());
  return promiseLinesOf(plane.copy.app, statement);
}

export async function privacyView(
  person: AppPerson,
  plane: ControlPlane
): Promise<PrivacyView> {
  const now = Date.now();
  const rights = await rightsPersonOf(person);
  const [promises, held, deletions, voice, incognito] = await Promise.all([
    promisesOf(plane).catch((cause: unknown) => {
      logFailure("app promises", cause);
      return [];
    }),
    rights === undefined ? Promise.resolve("") : whatWeHoldText(rights),
    appDeletionsOf(db, { userId: person.userId, limit: 20 }),
    voiceAudioChoiceOf(db, person.userId),
    incognitoOpenFor(db, person.userId),
  ]);
  return {
    promises,
    held,
    keeping: { voice: voice ?? "keep", incognito },
    deletions: deletions.map((row) => ({
      id: row.id,
      provider: row.provider,
      account: row.account ?? undefined,
      scope: row.scope,
      steps: deletionSteps(
        {
          scope: row.scope,
          requestedAt: row.requestedAt.getTime(),
          deletedHereAt: row.deletedHereAt?.getTime(),
          held: row.held === "yes",
          vendorStep: row.vendorStep ?? undefined,
          vendorAt: row.vendorAt?.getTime(),
          // A hold that could not be read kept it: unfinished, never "held" (finding 120).
          incomplete:
            row.held === "unread" || incompleteOfCounts(row.counts).length > 0,
        },
        now
      ),
    })),
  };
}

// Activity and help ----------------------------------------------------------------------------

export async function activityView(person: AppPerson) {
  const rows = await activityOfPerson(db, scopeOf(person), 60);
  return {
    items: rows
      .filter((row) => row.at.getTime() > Date.now() - 30 * dayMs)
      .map((row) => ({
        at: row.at.getTime(),
        line: row.line,
        approval: row.approval?.answer,
      })),
  };
}

/** The chat's own guide (`what_i_can_do`), from what this market serves them right now (CX36). */
export async function helpView(person: AppPerson, plane: ControlPlane) {
  const stack = productionComposition.stackFor(person.market);
  const control = {
    market: person.market,
    signal: AbortSignal.timeout(8000),
    correlationHash: person.subjectHash,
  };
  const market = ownEntry(plane.markets, person.market);
  const abilities = await readAbilities({
    available: (port) => stack.available(port, control),
    offered: offeredByTheGate(stack, control),
    features: market?.features ?? {},
    personalMemory:
      market !== undefined && ageModeNow(market, Date.now()) === "full",
    spokenReplies:
      market !== undefined &&
      spokenReplyRefusal({ plane, now: Date.now() }, person.market, market) ===
        undefined,
  });
  return {
    line: fillName(plane, plane.copy.app.helpLine),
    groups: guideGroups(abilities, plane.copy.guide).map((group) => ({
      kind: group.kind,
      heading: group.heading,
      line: group.line,
      items: group.items,
    })),
  };
}
