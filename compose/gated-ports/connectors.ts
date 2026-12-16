import type { CalendarPort } from "@core/ports/calendar";
import { PortError, PortUnsupportedError } from "@core/ports/common";
import type { Ctl } from "@core/ports/common";
import type { ContactsPort } from "@core/ports/contacts";
import type { FilesPort } from "@core/ports/files";
import type { TasksPort } from "@core/ports/tasks";
import type {
  CodeHostPort,
  IssueTrackerPort,
  MeetingNotesPort,
} from "@core/ports/work-apps";
import type { CrmPort } from "@core/ports/crm";
import type { MarketingPort } from "@core/ports/marketing";
import type { PayoutsPort } from "@core/ports/payouts";
import { appCatalogue } from "@config/settings";
import { appErrorCodes } from "@core/ports/apps";
import type {
  ConnectorAccess,
  ConnectorHeldAt,
  ConnectorPort,
  ConnectorProvider,
  ConnectorRelay,
} from "@core/ports/connector";
import type { PortMap } from "@core/ports/catalog";
import type { MailPort } from "@core/ports/mail";
import type { NotesPort } from "@core/ports/notes";
import type { SocialPort } from "@core/ports/social";
import type { TeamChatPort } from "@core/ports/team-chat";
import type { TelemetryFields } from "@core/ports/telemetry";
import {
  calendarRangeKey,
  freeBusyKey,
  mailSearchKey,
  turnHeldKey,
} from "@core/research/cache";
import type { HeldScope } from "@core/research/cache";
import type { HeldStoreKind } from "@core/speed/speculation/counts";
import { readAheadAt, readAheadRefused } from "@core/speed/speculation/kinds";
import type { ReadAheadMethod } from "@core/speed/speculation/kinds";
import { bytesBucket, itemsBucket } from "@core/telemetry/sanitize";
import type { GateAction, PortGate } from "../gate";
import { countSkipped, countThrough, readThrough } from "../research";
import type { HeldStore, ResearchShared } from "../research";
import { appOfferedHere, appPolicyFor } from "./apps";
import { adapterOf, heldTerms, pinned, providerOf } from "./connector-terms";
import type { ConnectionPort } from "./connector-terms";

/** Where a read came from, as the record of what a turn read names it. */
const sourceKinds = {
  mail: "mail",
  calendar: "calendar",
  contacts: "contacts",
  "team-chat": "chat",
  notes: "notes",
  crm: "crm",
  // Lists, emails and what people typed into a form: words other people wrote, as a CRM's are.
  marketing: "crm",
  // Their own member record and nothing else, so it reads as their own words do.
  social: "user",
  // Files, task lists and meeting notes read as pages of notes do; issues and their comments as
  // a team's chat does: words other people wrote, either way.
  files: "notes",
  tasks: "notes",
  "meeting-notes": "notes",
  issues: "chat",
  "code-host": "chat",
  // Their own account's figures, ids and days: nothing anyone else wrote crosses (9B).
  payouts: "user",
} as const;

type ReadPort = keyof typeof sourceKinds;

/**
 * What was read from a connection a person made, as one row per turn per connector with
 * counts only. The read has already happened, so a ledger that cannot take the row fails
 * loudly and the read still stands. Failing the person's answer would protect nothing.
 */
async function recordRead(
  gate: PortGate,
  connector: ReadPort,
  adapter: string,
  items: number,
  ctl: Ctl,
  note: (attributes: TelemetryFields) => void
) {
  note({ items_bucket: itemsBucket(items) });
  gate.sends.noteSources(sourceKinds[connector], [connector], ctl);
  await gate.ledger.record({
    type: "connector.read",
    actor: { kind: "agent" },
    subject: ctl.correlationHash,
    target: { kind: "connector", id: connector },
    market: ctl.market,
    adapter,
    effectClass: "read",
    traceId: ctl.trace?.traceId,
    policyVersion: await gate.policyVersion(),
    itemCount: items,
    dedupeKey: ctl.trace
      ? `connector.read:${ctl.trace.traceId}:${connector}`
      : undefined,
  });
}

/** Said where a held account would carry a file (OLK3): nothing was sent, so its own code. */
function refuseHeldFile(access: ConnectorAccess, files: number) {
  if (access.heldAt !== undefined && files > 0) {
    throw new PortError(
      appErrorCodes.fileWithheld,
      "A file cannot go through this connection."
    );
  }
}

/**
 * A relayed answer, read once to be measured and handed on whole, with the largest size so far on
 * the call's span as an order of magnitude (RLY44): a read past a megabyte shows before it can fill
 * a process, and nothing of what it says is kept. The adapter reads the same bytes after.
 */
export async function measuredAnswer(
  answer: Response,
  largest: { bytes: number },
  note: (attributes: TelemetryFields) => void
) {
  if (answer.body === null) return answer;
  const bytes = await answer.arrayBuffer();
  if (bytes.byteLength >= largest.bytes) {
    largest.bytes = bytes.byteLength;
    note({ bytes_bucket: bytesBucket(bytes.byteLength) });
  }
  return new Response(bytes, {
    status: answer.status,
    statusText: answer.statusText,
    headers: answer.headers,
  });
}

/** The ports whose reads the held-read store keeps (SXS2-S1-1). */
type HeldPort = "calendar" | "mail";

/**
 * Connections a person made themselves. Each one is a port with its own kill. With `research`, the
 * held-read store keeps their calendar's reads and mail searches for the turn that read them.
 */
export function gatedConnectorPorts(gate: PortGate, research?: ResearchShared) {
  /**
   * The relay for an account the app-connection service holds (OLK3): each request one apps call
   * on the market's `appCatalogue`, on the adapter's own signal, under the policy the market's
   * status gives, never a caller's. Made here and nowhere else.
   */
  const relayFor = (
    held: ConnectorHeldAt,
    watched: Ctl,
    note: (attributes: TelemetryFields) => void
  ): ConnectorRelay => {
    const largest = { bytes: 0 };
    return {
      send: async (request, signal) => {
        const policy = appPolicyFor(await gate.marketStatus());
        const answer = await gate.call(
          "apps",
          { features: ["appCatalogue"] },
          { ...watched, signal },
          (apps, _adapter, appCtl) =>
            apps.relay(
              {
                owner: held.owner,
                accountId: held.accountId,
                app: held.app,
                hold: held.hold,
                method: request.method,
                url: request.url,
                headers: request.headers,
                body: request.body,
                policy,
              },
              appCtl
            )
        );
        return measuredAnswer(answer, largest, note);
      },
    };
  };
  /**
   * One call on a person's own account: on the adapter of the provider that issued the grant, or,
   * for an Outlook the app-connection service holds (OLK2), on its relay adapter alone, where the
   * catalogue stands in for our own Microsoft app here (CMB10, checked once, before the adapter
   * runs). A relay only the gate makes, so one a caller set is refused before anything runs, as is
   * a held account on any other port or app. `ahead` carries the one method a read done ahead
   * may run here (SXS2-S1-6), on either account's terms, and only `keptRead` names one.
   */
  const served = async <P extends ConnectionPort, T>(
    port: P,
    access: ConnectorAccess,
    ctl: Ctl,
    invoke: (
      instance: PortMap[P],
      adapter: string,
      watched: Ctl,
      note: (attributes: TelemetryFields) => void,
      handed: ConnectorAccess
    ) => Promise<T>,
    ahead: Pick<GateAction, "readAheadMethod"> = {}
  ): Promise<T> => {
    if (access.relay !== undefined) {
      throw new PortError(
        "connector.unsupported",
        "A relay is the gate's alone to set."
      );
    }
    const held = access.heldAt;
    if (held === undefined) {
      return gate.call(
        port,
        { ...pinned(port, providerOf(access)), ...ahead },
        ctl,
        (instance, adapter, watched, note) =>
          invoke(instance, adapter, watched, note, access)
      );
    }
    if (held.app !== "outlook") {
      throw new PortError(
        "connector.unsupported",
        "That account cannot do this here."
      );
    }
    const terms = heldTerms(port, providerOf(access));
    if (!(await appOfferedHere(gate, held.app, ctl))) {
      throw new PortError(
        appErrorCodes.notOffered,
        "That app is not offered here."
      );
    }
    return gate.call(
      port,
      { ...terms, ...ahead },
      ctl,
      (instance, adapter, watched, note) =>
        invoke(instance, adapter, watched, note, {
          ...access,
          relay: relayFor(held, watched, note),
        })
    );
  };
  /** A read, on the adapter of the provider that issued the grant, and its row. */
  const read = <P extends ReadPort, T>(
    port: P,
    access: ConnectorAccess,
    ctl: Ctl,
    run: (
      instance: PortMap[P],
      watched: Ctl,
      handed: ConnectorAccess
    ) => Promise<T>,
    items: (result: T) => number
  ) =>
    served(
      port,
      access,
      ctl,
      async (instance, adapter, watched, note, handed) => {
        const found = await run(instance, watched, handed);
        await recordRead(gate, port, adapter, items(found), watched, note);
        return found;
      }
    );
  /** A change to their own account. The tool's own row is on the ledger before it runs. */
  const write = <P extends ConnectionPort, T>(
    port: P,
    access: ConnectorAccess,
    ctl: Ctl,
    run: (
      instance: PortMap[P],
      watched: Ctl,
      handed: ConnectorAccess
    ) => Promise<T>
  ) =>
    served(port, access, ctl, (instance, _adapter, watched, _note, handed) =>
      run(instance, watched, handed)
    );
  /** Connecting: the provider's own connector adapter, and nothing of anyone's account. */
  const connect = <T>(
    provider: ConnectorProvider,
    ctl: Ctl,
    run: (instance: PortMap["connector"], watched: Ctl) => Promise<T>
  ) =>
    gate.call(
      "connector",
      pinned("connector", provider),
      ctl,
      (instance, _adapter, watched) => run(instance, watched)
    );
  /**
   * A person's own read of their calendar or a mail search, kept for the turn that read it alone,
   * and a read done ahead of one, kept for the first turn of theirs that takes it (SXS2-S1-1). A
   * call that is no turn's and no read ahead (a sweep, a watch, a push's look, a job, a routine),
   * or one where the market's `speculation` is off, reads as `read` always has, keeping nothing.
   * A read done ahead writes nothing: the turn that takes it writes the read's row, as its own
   * read would have. Only here does a connection name its method to the gate, so this is the one
   * place a read ahead of theirs may read; every other call of theirs refuses one (SXS2-S1-6). An
   * Outlook the connection service holds is read through `served` as every call of it is, on its
   * relay (OLK3), so a read kept here is one relayed request fewer (SXR3I-6).
   */
  const keptRead = async <P extends HeldPort, V>(
    held: {
      readonly port: P;
      readonly method: ReadAheadMethod;
      readonly kind: HeldStoreKind;
      readonly store: (shared: ResearchShared) => HeldStore<V>;
      readonly keyOf: (scope: HeldScope) => string;
    },
    access: ConnectorAccess,
    ctl: Ctl,
    run: (
      instance: PortMap[P],
      watched: Ctl,
      handed: ConnectorAccess
    ) => Promise<V>,
    items: (result: V) => number
  ) => {
    const { port } = held;
    const subject = ctl.correlationHash;
    const turnKey = ctl.trace?.turnKey;
    const ahead = readAheadAt(ctl.trace, port, held.method);
    if (ahead.is === "refused") {
      throw new PortError(readAheadRefused, "This read ahead may not run.");
    }
    if (
      research === undefined ||
      subject === undefined ||
      (ahead.is === "own" && turnKey === undefined) ||
      !(await gate.featureOn("speculation"))
    ) {
      if (ahead.is === "ahead") {
        throw new PortError(readAheadRefused, "Reading ahead is off here.");
      }
      return read(port, access, ctl, run, items);
    }
    return served(
      port,
      access,
      ctl,
      async (instance, adapter, watched, note, handed) => {
        const account = research.accountRef(access);
        const key = held.keyOf({
          market: ctl.market,
          adapter,
          subject,
          account,
        });
        const mark =
          ahead.is === "ahead"
            ? { kind: ahead.kind, trigger: ahead.trigger, market: ctl.market }
            : undefined;
        const through = await readThrough(
          held.store(research),
          {
            key:
              mark !== undefined || turnKey === undefined
                ? key
                : turnHeldKey(key, turnKey),
            ahead: key,
            subject,
            account,
          },
          research.now,
          () => run(instance, watched, handed),
          { ahead: mark, signal: watched.signal }
        );
        if (mark !== undefined) {
          countSkipped(research, mark, through);
          return through.value;
        }
        countThrough(research, held.kind, ctl.market, through);
        await recordRead(
          gate,
          port,
          adapter,
          items(through.value),
          watched,
          note
        );
        return through.value;
      },
      { readAheadMethod: held.method }
    );
  };
  /**
   * What the store keeps of an account's reads, and of the person's, goes with a change to that
   * calendar or mailbox: before it, and again once it is done or failed, so a read that began
   * before it never lands after it (SXS2-S1-1).
   */
  const dropKept = (port: HeldPort, access: ConnectorAccess, ctl: Ctl) => {
    if (research === undefined) return;
    const account = research.accountRef(access);
    const caches =
      port === "calendar"
        ? ([
            ["calendar", research.calendar.cache],
            ["free_busy", research.freeBusy.cache],
          ] as const)
        : ([["mail", research.mail.cache]] as const);
    for (const [kind, cache] of caches) {
      const dropped =
        cache.forgetAccount(account) +
        (ctl.correlationHash === undefined
          ? 0
          : cache.forget(ctl.correlationHash));
      if (dropped > 0) {
        research.count("read.cache", dropped, {
          market: ctl.market,
          kind,
          outcome: "dropped",
          reason: "write",
        });
      }
    }
  };
  /** A change to their calendar or mailbox, which drops what is kept of it (SXS2-S1-1). */
  const heldWrite = <P extends HeldPort, T>(
    port: P,
    access: ConnectorAccess,
    ctl: Ctl,
    run: (
      instance: PortMap[P],
      watched: Ctl,
      handed: ConnectorAccess
    ) => Promise<T>
  ) =>
    write(port, access, ctl, async (instance, watched, handed) => {
      dropKept(port, access, ctl);
      try {
        return await run(instance, watched, handed);
      } finally {
        dropKept(port, access, ctl);
      }
    });
  // Mail and calendar take the access the gate handed them: a held account's carries its relay.
  const mail: MailPort = {
    search: (query, ctl) =>
      keptRead(
        {
          port: "mail",
          method: "search",
          kind: "mail",
          store: (shared) => shared.mail,
          keyOf: (scope) => mailSearchKey(query, scope),
        },
        query.access,
        ctl,
        (port, watched, access) => port.search({ ...query, access }, watched),
        (found) => found.length
      ),
    readThread: (request, ctl) =>
      read(
        "mail",
        request.access,
        ctl,
        (port, watched, access) =>
          port.readThread({ ...request, access }, watched),
        (thread) => thread.messages.length
      ),
    organize: async (request, ctl) => {
      // One request a message on a held account: at most `organizeMostIds` in one change (OLK3).
      if (
        request.access.heldAt !== undefined &&
        new Set(request.messageIds).size > appCatalogue.relay.organizeMostIds
      ) {
        throw new PortError(
          appErrorCodes.tooMany,
          "That is more messages than one change here may carry."
        );
      }
      return heldWrite("mail", request.access, ctl, (port, watched, access) =>
        port.organize({ ...request, access }, watched)
      );
    },
    draft: async (request, ctl) => {
      refuseHeldFile(request.access, request.mail.attachments?.length ?? 0);
      return heldWrite("mail", request.access, ctl, (port, watched, access) =>
        port.draft({ ...request, access }, watched)
      );
    },
    send: async (request, ctl) => {
      refuseHeldFile(request.access, request.mail.attachments?.length ?? 0);
      return heldWrite("mail", request.access, ctl, (port, watched, access) =>
        port.send({ ...request, access }, watched)
      );
    },
    discardDraft: (request, ctl) =>
      heldWrite("mail", request.access, ctl, async (port, watched, access) => {
        await port.discardDraft?.({ ...request, access }, watched);
      }),
    // A sender's own way off its list, read by code (FJ3), and its one-click POST.
    unsubscribeHeaders: (request, ctl) =>
      read(
        "mail",
        request.access,
        ctl,
        async (port, watched, access) =>
          (await port.unsubscribeHeaders?.({ ...request, access }, watched)) ??
          [],
        (found) => found.length
      ),
    oneClickUnsubscribe: (request, ctl) =>
      heldWrite("mail", request.access, ctl, async (port, watched, access) =>
        port.oneClickUnsubscribe
          ? port.oneClickUnsubscribe({ ...request, access }, watched)
          : ("unreachable" as const)
      ),
    readAttachment: async (request, ctl) => {
      // A file's bytes never go through a held account's relay (OLK3).
      refuseHeldFile(request.access, 1);
      return read(
        "mail",
        request.access,
        ctl,
        async (port, watched, access) => {
          if (!port.readAttachment) {
            throw new PortError(
              "connector.unsupported",
              "That mailbox cannot hand over a file."
            );
          }
          return port.readAttachment({ ...request, access }, watched);
        },
        () => 1
      );
    },
    // A mailbox's push (GPU3, GPU7): the watch, its end, and whether mail came in. No content and
    // no id of a message crosses, so no read is recorded; each is still a call on the market's gate.
    // None of the three changes what the mailbox holds, so none drops a kept read: the push's ping
    // does that, before its look (SXS2-S1-1).
    watchInbox: (request, ctl) =>
      write("mail", request.access, ctl, async (port, watched, access) => {
        if (!port.watchInbox) throw new PortUnsupportedError("mail", "push");
        return port.watchInbox({ ...request, access }, watched);
      }),
    stopWatch: (request, ctl) =>
      write("mail", request.access, ctl, async (port, watched, access) => {
        await port.stopWatch?.({ ...request, access }, watched);
      }),
    inboxAddedSince: (request, ctl) =>
      write("mail", request.access, ctl, async (port, watched, access) => {
        if (!port.inboxAddedSince) {
          throw new PortUnsupportedError("mail", "push");
        }
        return port.inboxAddedSince({ ...request, access }, watched);
      }),
    // An errand watch's reads (ae-r1): the sent mail's real Message-ID, the counter at the send,
    // and each message added since it, with its reply headers. Reads, recorded as reads.
    sentMessageId: (request, ctl) =>
      read(
        "mail",
        request.access,
        ctl,
        async (port, watched, access) =>
          port.sentMessageId?.({ ...request, access }, watched),
        () => 1
      ),
    mailboxCounter: (request, ctl) =>
      read(
        "mail",
        request.access,
        ctl,
        async (port, watched, access) => {
          if (!port.mailboxCounter) {
            throw new PortUnsupportedError("mail", "history");
          }
          return port.mailboxCounter({ ...request, access }, watched);
        },
        () => 0
      ),
    messagesAddedSince: (request, ctl) =>
      read(
        "mail",
        request.access,
        ctl,
        async (port, watched, access) => {
          if (!port.messagesAddedSince) {
            throw new PortUnsupportedError("mail", "history");
          }
          return port.messagesAddedSince({ ...request, access }, watched);
        },
        (found) => ("expired" in found ? 0 : found.messages.length)
      ),
  };
  const calendar: CalendarPort = {
    listEvents: (range, ctl) =>
      keptRead(
        {
          port: "calendar",
          method: "listEvents",
          kind: "calendar",
          store: (shared) => shared.calendar,
          keyOf: (scope) => calendarRangeKey(range, scope),
        },
        range.access,
        ctl,
        (port, watched, access) =>
          port.listEvents({ ...range, access }, watched),
        (found) => found.length
      ),
    freeBusy: (request, ctl) =>
      keptRead(
        {
          port: "calendar",
          method: "freeBusy",
          kind: "free_busy",
          store: (shared) => shared.freeBusy,
          keyOf: (scope) => freeBusyKey(request, scope),
        },
        request.access,
        ctl,
        (port, watched, access) =>
          port.freeBusy({ ...request, access }, watched),
        (found) => found.length
      ),
    createEvent: (request, ctl) =>
      heldWrite("calendar", request.access, ctl, (port, watched, access) =>
        port.createEvent({ ...request, access }, watched)
      ),
    updateEvent: (request, ctl) =>
      heldWrite("calendar", request.access, ctl, (port, watched, access) =>
        port.updateEvent({ ...request, access }, watched)
      ),
    deleteEvent: (request, ctl) =>
      heldWrite("calendar", request.access, ctl, (port, watched, access) =>
        port.deleteEvent({ ...request, access }, watched)
      ),
  };
  const contacts: ContactsPort = {
    search: (query, ctl) =>
      read(
        "contacts",
        query.access,
        ctl,
        (port, watched) => port.search(query, watched),
        (found) => found.length
      ),
    // Every contact, a page at a time, through the same gate as a search (OWN2).
    list: (request, ctl) =>
      read(
        "contacts",
        request.access,
        ctl,
        (port, watched) => {
          if (!port.list) throw new PortUnsupportedError("contacts", "list");
          return port.list(request, watched);
        },
        (found) => found.contacts.length
      ),
  };
  const teamChat: TeamChatPort = {
    listConversations: (request, ctl) =>
      read(
        "team-chat",
        request.access,
        ctl,
        (port, watched) => port.listConversations(request, watched),
        (found) => found.length
      ),
    readConversation: (request, ctl) =>
      read(
        "team-chat",
        request.access,
        ctl,
        (port, watched) => port.readConversation(request, watched),
        (found) => found.messages.length
      ),
    searchMessages: (request, ctl) =>
      read(
        "team-chat",
        request.access,
        ctl,
        (port, watched) => port.searchMessages(request, watched),
        (found) => found.messages.length
      ),
    listMembers: (request, ctl) =>
      read(
        "team-chat",
        request.access,
        ctl,
        (port, watched) => port.listMembers(request, watched),
        (found) => found.members.length
      ),
    postMessage: (request, ctl) =>
      write("team-chat", request.access, ctl, (port, watched) =>
        port.postMessage(request, watched)
      ),
  };
  const notes: NotesPort = {
    search: (request, ctl) =>
      read(
        "notes",
        request.access,
        ctl,
        (port, watched) => port.search(request, watched),
        (found) => found.length
      ),
    readPage: (request, ctl) =>
      read(
        "notes",
        request.access,
        ctl,
        (port, watched) => port.readPage(request, watched),
        () => 1
      ),
    append: (request, ctl) =>
      write("notes", request.access, ctl, (port, watched) =>
        port.append(request, watched)
      ),
    queryTable: (request, ctl) =>
      read(
        "notes",
        request.access,
        ctl,
        (port, watched) => port.queryTable(request, watched),
        (found) => found.rows.length
      ),
    addRow: (request, ctl) =>
      write("notes", request.access, ctl, (port, watched) =>
        port.addRow(request, watched)
      ),
  };
  const crm: CrmPort = {
    find: (request, ctl) =>
      read(
        "crm",
        request.access,
        ctl,
        (port, watched) => port.find(request, watched),
        (found) => found.length
      ),
    read: (request, ctl) =>
      read(
        "crm",
        request.access,
        ctl,
        (port, watched) => port.read(request, watched),
        (found) =>
          1 +
          found.related.length +
          found.notes.length +
          (found.timeline?.length ?? 0)
      ),
    quietDeals: (request, ctl) =>
      read(
        "crm",
        request.access,
        ctl,
        (port, watched) => port.quietDeals(request, watched),
        (found) => found.deals.length
      ),
    changedDeals: (request, ctl) =>
      read(
        "crm",
        request.access,
        ctl,
        (port, watched) => port.changedDeals(request, watched),
        (found) => found.length
      ),
    // Deals by filter, the person's own due tasks and Salesforce leads (DCRM1, DCRM4, DCRM5).
    listDeals: (request, ctl) =>
      read(
        "crm",
        request.access,
        ctl,
        (port, watched) => port.listDeals(request, watched),
        (found) => found.deals.length
      ),
    dueTasks: (request, ctl) =>
      read(
        "crm",
        request.access,
        ctl,
        (port, watched) => port.dueTasks(request, watched),
        (found) => found.tasks.length
      ),
    leads: (request, ctl) =>
      read(
        "crm",
        request.access,
        ctl,
        (port, watched) => port.leads(request, watched),
        (found) => found.leads.length
      ),
    update: (request, ctl) =>
      write("crm", request.access, ctl, (port, watched) =>
        port.update(request, watched)
      ),
    logNote: (request, ctl) =>
      write("crm", request.access, ctl, (port, watched) =>
        port.logNote(request, watched)
      ),
    addTask: (request, ctl) =>
      write("crm", request.access, ctl, (port, watched) =>
        port.addTask(request, watched)
      ),
    createContact: (request, ctl) =>
      write("crm", request.access, ctl, (port, watched) =>
        port.createContact(request, watched)
      ),
  };
  const marketing: MarketingPort = {
    lists: (request, ctl) =>
      read(
        "marketing",
        request.access,
        ctl,
        (port, watched) => port.lists(request, watched),
        (found) => found.items.length
      ),
    list: (request, ctl) =>
      read(
        "marketing",
        request.access,
        ctl,
        (port, watched) => port.list(request, watched),
        () => 1
      ),
    listHistory: (request, ctl) =>
      read(
        "marketing",
        request.access,
        ctl,
        (port, watched) => port.listHistory(request, watched),
        () => 1
      ),
    emails: (request, ctl) =>
      read(
        "marketing",
        request.access,
        ctl,
        (port, watched) => port.emails(request, watched),
        (found) => found.items.length
      ),
    performance: (request, ctl) =>
      read(
        "marketing",
        request.access,
        ctl,
        (port, watched) => port.performance(request, watched),
        (found) => found.emails.items.length
      ),
    campaigns: (request, ctl) =>
      read(
        "marketing",
        request.access,
        ctl,
        (port, watched) => port.campaigns(request, watched),
        (found) => found.items.length
      ),
    campaign: (request, ctl) =>
      read(
        "marketing",
        request.access,
        ctl,
        (port, watched) => port.campaign(request, watched),
        (found) => 1 + found.assets.length
      ),
    forms: (request, ctl) =>
      read(
        "marketing",
        request.access,
        ctl,
        (port, watched) => port.forms(request, watched),
        (found) => found.items.length
      ),
    submissions: (request, ctl) =>
      read(
        "marketing",
        request.access,
        ctl,
        (port, watched) => port.submissions(request, watched),
        (found) => found.items.length
      ),
    createEmailDraft: (request, ctl) =>
      write("marketing", request.access, ctl, (port, watched) =>
        port.createEmailDraft(request, watched)
      ),
  };
  const social: SocialPort = {
    whoAmI: (request, ctl) =>
      read(
        "social",
        request.access,
        ctl,
        (port, watched) => port.whoAmI(request, watched),
        () => 1
      ),
    post: (request, ctl) =>
      write("social", request.access, ctl, (port, watched) =>
        port.post(request, watched)
      ),
  };
  const files: FilesPort = {
    create: (request, ctl) =>
      write("files", request.access, ctl, (port, watched) =>
        port.create(request, watched)
      ),
    // A file kept as it is, and its own bytes read back, where the store has both (F2Y7a).
    putAsIs: (request, ctl) =>
      write("files", request.access, ctl, (port, watched) => {
        if (port.putAsIs === undefined) {
          throw new PortError(
            "connector.unsupported",
            "This store cannot keep a file as it is."
          );
        }
        return port.putAsIs(request, watched);
      }),
    bytesOf: (request, ctl) =>
      read(
        "files",
        request.access,
        ctl,
        (port, watched) => {
          if (port.bytesOf === undefined) {
            throw new PortError(
              "connector.unsupported",
              "This store cannot hand a file's bytes back."
            );
          }
          return port.bytesOf(request, watched);
        },
        () => 1
      ),
    // A link they shared, opened as their own connection reaches it (field round 2, DFO2).
    locate: (request, ctl) =>
      read(
        "files",
        request.access,
        ctl,
        (port, watched) => {
          if (port.locate === undefined) {
            throw new PortError(
              "connector.unsupported",
              "This store cannot open a shared link."
            );
          }
          return port.locate(request, watched);
        },
        () => 1
      ),
    list: (request, ctl) =>
      read(
        "files",
        request.access,
        ctl,
        (port, watched) => port.list(request, watched),
        (found) => found.length
      ),
    read: (request, ctl) =>
      read(
        "files",
        request.access,
        ctl,
        (port, watched) => port.read(request, watched),
        () => 1
      ),
    appendRows: (request, ctl) =>
      write("files", request.access, ctl, (port, watched) =>
        port.appendRows(request, watched)
      ),
    // For filing and forgetting a call digest (field round 2, B10): each only where the store
    // has it.
    parentsOf: (request, ctl) =>
      read(
        "files",
        request.access,
        ctl,
        (port, watched) => {
          if (port.parentsOf === undefined) {
            throw new PortError(
              "connector.unsupported",
              "This store cannot say where a file is."
            );
          }
          return port.parentsOf(request, watched);
        },
        (found) => found.length
      ),
    trash: (request, ctl) =>
      write("files", request.access, ctl, (port, watched) => {
        if (port.trash === undefined) {
          throw new PortError(
            "connector.unsupported",
            "This store cannot move a file to the bin."
          );
        }
        return port.trash(request, watched);
      }),
    clearRange: (request, ctl) =>
      write("files", request.access, ctl, (port, watched) => {
        if (port.clearRange === undefined) {
          throw new PortError(
            "connector.unsupported",
            "This store cannot clear a range."
          );
        }
        return port.clearRange(request, watched);
      }),
    appendText: (request, ctl) =>
      write("files", request.access, ctl, (port, watched) =>
        port.appendText(request, watched)
      ),
    exportFile: (request, ctl) =>
      read(
        "files",
        request.access,
        ctl,
        (port, watched) => port.exportFile(request, watched),
        () => 1
      ),
  };
  const tasks: TasksPort = {
    lists: (request, ctl) =>
      read(
        "tasks",
        request.access,
        ctl,
        (port, watched) => port.lists(request, watched),
        (found) => found.length
      ),
    tasks: (request, ctl) =>
      read(
        "tasks",
        request.access,
        ctl,
        (port, watched) => port.tasks(request, watched),
        (found) => found.length
      ),
    add: (request, ctl) =>
      write("tasks", request.access, ctl, (port, watched) =>
        port.add(request, watched)
      ),
    setDone: (request, ctl) =>
      write("tasks", request.access, ctl, (port, watched) =>
        port.setDone(request, watched)
      ),
    remove: (request, ctl) =>
      write("tasks", request.access, ctl, (port, watched) =>
        port.remove(request, watched)
      ),
  };
  const meetingNotes: MeetingNotesPort = {
    list: (request, ctl) =>
      read(
        "meeting-notes",
        request.access,
        ctl,
        (port, watched) => port.list(request, watched),
        (found) => found.length
      ),
    read: (request, ctl) =>
      read(
        "meeting-notes",
        request.access,
        ctl,
        (port, watched) => port.read(request, watched),
        () => 1
      ),
  };
  const issues: IssueTrackerPort = {
    teams: (request, ctl) =>
      read(
        "issues",
        request.access,
        ctl,
        (port, watched) => port.teams(request, watched),
        (found) => found.length
      ),
    search: (request, ctl) =>
      read(
        "issues",
        request.access,
        ctl,
        (port, watched) => port.search(request, watched),
        (found) => found.length
      ),
    read: (request, ctl) =>
      read(
        "issues",
        request.access,
        ctl,
        (port, watched) => port.read(request, watched),
        (found) => 1 + found.comments.length
      ),
    comment: (request, ctl) =>
      write("issues", request.access, ctl, (port, watched) =>
        port.comment(request, watched)
      ),
    create: (request, ctl) =>
      write("issues", request.access, ctl, (port, watched) =>
        port.create(request, watched)
      ),
    update: (request, ctl) =>
      write("issues", request.access, ctl, (port, watched) =>
        port.update(request, watched)
      ),
  };
  const codeHost: CodeHostPort = {
    list: (request, ctl) =>
      read(
        "code-host",
        request.access,
        ctl,
        (port, watched) => port.list(request, watched),
        (found) => found.items.length
      ),
    standing: (request, ctl) =>
      read(
        "code-host",
        request.access,
        ctl,
        (port, watched) => port.standing(request, watched),
        () => 1
      ),
    inbox: (request, ctl) =>
      read(
        "code-host",
        request.access,
        ctl,
        (port, watched) => port.inbox(request, watched),
        (found) => found.length
      ),
    read: (request, ctl) =>
      read(
        "code-host",
        request.access,
        ctl,
        (port, watched) => port.read(request, watched),
        (found) => 1 + found.comments.length
      ),
    comment: (request, ctl) =>
      write("code-host", request.access, ctl, (port, watched) =>
        port.comment(request, watched)
      ),
    createIssue: (request, ctl) =>
      write("code-host", request.access, ctl, (port, watched) =>
        port.createIssue(request, watched)
      ),
  };
  const payouts: PayoutsPort = {
    listPayouts: (request, ctl) =>
      read(
        "payouts",
        request.access,
        ctl,
        (port, watched) => port.listPayouts(request, watched),
        (found) => found.length
      ),
  };
  /** Connecting moves nothing of theirs. What it says on the ledger is the caller's. */
  const connectorFor = (provider: ConnectorProvider): ConnectorPort => ({
    authorizeUrl: (request, ctl) =>
      connect(provider, ctl, (port, watched) =>
        port.authorizeUrl(request, watched)
      ),
    exchange: (request, ctl) =>
      connect(provider, ctl, (port, watched) =>
        port.exchange(request, watched)
      ),
    refresh: (request, ctl) =>
      connect(provider, ctl, (port, watched) => port.refresh(request, watched)),
    // A revoke only takes away, so it reaches the provider's own adapter whatever the market's
    // switches or a kill now say (cold audit 84), as a vendor erasure does. Whatever took nothing
    // back reaches the caller as `connector.revoke_failed`, the one code a disconnect reads
    // (cold audit 16), with the adapter's own error as its cause (A2D1).
    revoke: async (request, ctl) => {
      const adapter = adapterOf.connector[provider];
      if (!adapter) {
        throw new PortError(
          "connector.unsupported",
          "That account cannot do this."
        );
      }
      try {
        await gate.release("connector", adapter, ctl, (port) =>
          port.revoke(request, ctl)
        );
      } catch (cause) {
        if (
          cause instanceof PortError &&
          cause.code === "connector.revoke_failed"
        ) {
          throw cause;
        }
        throw new PortError(
          "connector.revoke_failed",
          "The account's access was not taken back at its provider.",
          {
            cause,
            retryable: cause instanceof PortError && cause.retryable,
          }
        );
      }
    },
    // What this deployment's client cannot ask the vendor for yet (WA2). Asks nothing of the
    // vendor; an adapter that does not say asks for what it is asked.
    unaskable: (ctl) =>
      connect(provider, ctl, async (port, watched) =>
        port.unaskable ? port.unaskable(watched) : []
      ),
    // A one-tap link to the vendor's own picker for a folder they pasted (DFO3). Asks nothing of
    // the vendor; undefined where the adapter has no picker.
    pickerUrl: (request, ctl) =>
      connect(provider, ctl, async (port, watched) =>
        port.pickerUrl ? port.pickerUrl(request, watched) : undefined
      ),
    // A key typed on our own page, tried once at the vendor that issues it (P4's `key` kind).
    acceptKey: (request, ctl) =>
      connect(provider, ctl, async (port, watched) => {
        if (!port.acceptKey) {
          throw new PortError(
            "connector.unsupported",
            "That account is not connected with a key."
          );
        }
        return port.acceptKey(request, watched);
      }),
  });
  return {
    mail,
    calendar,
    contacts,
    teamChat,
    notes,
    crm,
    marketing,
    social,
    files,
    tasks,
    meetingNotes,
    issues,
    codeHost,
    payouts,
    /** Google's, as it was before there were other providers. */
    connector: connectorFor("google"),
    connectorFor,
  };
}
