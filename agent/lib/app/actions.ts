/**
 * What the app can change (wave 9, 9D; decisions AP5 to AP10), each through the very code the chat
 * uses, so a tap in the app and the same words in chat do the same thing (rule 3):
 * - an errand by its #n: `controlErrand`, the `errand_control` tool's own;
 * - a page's words: drawn again under its own link from the edited page, its kept card dropped;
 * - a memory entry: the memory page's own `correctTheirEntry` and `deleteTheirEntry`, and every
 *   hosted copy of the memory page drawn again (PR10);
 * - an account: connect by its own link (opened in the phone's browser, CX18), disconnect with
 *   `disconnectWithReceipt`, as the chat does, or delete only what was kept of it, each a deletion
 *   with a timeline;
 * - everything they hold: the export, and the whole deletion, which goes as `delete_everything`
 *   does once its words are typed (CX34);
 * - keeping less: their voice notes' sound and incognito, by the door's own `answerKeepingLess`
 *   (F41), so the tap and "don't keep my voice notes" or "go incognito" are one thing.
 */
import { createHash } from "node:crypto";
import { productionComposition } from "@compose/production";
import { applyPageEdits } from "@core/app/model";
import type { PageEdit } from "@core/app/model";
import controlPlane from "@config/control-plane";
import { channelIdSchema } from "@core/control-plane/types";
import type { ControlPlane } from "@core/control-plane/types";
import { errandHasEnded } from "@core/errands/model";
import { firstAbilitiesOf, providerAbilities } from "@core/ports/connector";
import type {
  ConnectorAbility,
  ConnectorProvider,
} from "@core/ports/connector";
import {
  disconnectStores,
  incompleteWhat,
  receiptCounts,
} from "@core/rights/disconnect";
import type { DisconnectStore } from "@core/rights/disconnect";
import { fillName } from "@core/turn/entry";
import { db } from "@db";
import {
  closeAppSessions,
  finishAppDeletion,
  retitlePage,
  startAppDeletion,
} from "@db/services/app";
import {
  createConnectAttempt,
  readConnectorAccount,
} from "@db/services/connectors";
import {
  correctTheirEntry,
  deleteTheirEntry,
  identityOfPerson,
  memoryDayOf,
} from "@db/services/memory-page";
import type { PageEdit as MemoryEdit } from "@db/services/memory-page";
import { hasHealthConsent } from "@db/services/proactive";
import { holdOn } from "@db/services/retention";
import { forgetStyleNote } from "@db/services/work";
import { accessScopeForUser } from "@shared/identity/access-scope";
import { forgetWorkspaceOfAccount } from "../compute/snapshot";
import { controlErrand } from "../errands/control";
import { errandsOf } from "../errands/views";
import {
  deleteImportedCopies,
  disconnectWithReceipt,
} from "../google-workspace/connect";
import { refreshMemoryCopies } from "../memory/snapshot";
import { readsAsHealthNote } from "../messaging/health";
import { auditLater, logFailure } from "../messaging/trace";
import { dropPageCard } from "../pages/card";
import { openRequest, tellPerson } from "../rights/desk";
import { makeExportLink } from "../rights/desk";
import { exportGoesAsFile, sendExportInChat } from "../rights/export-chat";
import { answerKeepingLess } from "../rights/door";
import { endSessionAt } from "../messaging/session-enders";
import type { PrivacyRequestKind } from "@core/rights/requests";
import type { AppRoute } from "./approvals";
import type { AppPerson } from "./session";
import {
  connectOriginOf,
  homeChatOf,
  ownerOf,
  readPersonPage,
  rightsPersonOf,
  storedPageOf,
} from "./views";

/** What the page is told after a change: done, with its line, or why not, as a code. */
export type ActionAnswer =
  | { readonly ok: true; readonly line?: string | undefined }
  | { readonly ok: false; readonly reason: string; readonly line?: string };

/** A page's bytes, as a version the editor sends back, so two edits never cross. */
export function versionOf(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("base64url").slice(0, 22);
}

// The board ------------------------------------------------------------------------------------

export async function controlFromApp(
  person: AppPerson,
  route: Pick<AppRoute, "to">,
  plane: ControlPlane,
  input: {
    readonly id: string;
    readonly action: "pause" | "resume" | "cancel" | "keep_going";
  }
): Promise<ActionAnswer> {
  const [owner, chat] = await Promise.all([
    ownerOf(person),
    homeChatOf(person),
  ]);
  if (!owner || !chat) return { ok: false, reason: "no_chat" };
  const errand = (await errandsOf(owner)).find(({ id }) => id === input.id);
  if (!errand) return { ok: false, reason: "missing" };
  if (input.action !== "keep_going" && errandHasEnded(errand.state)) {
    return { ok: false, reason: "ended" };
  }
  const outcome = await controlErrand({
    owner,
    conversation: {
      channel: channelIdSchema.parse(chat.channel),
      conversationId: chat.providerConversationId,
      deliveryHint: chat.deliveryHint ?? undefined,
    },
    errand,
    action: input.action,
    to: route.to,
    copy: plane.copy.errands,
    key: `app:${person.sessionId}:${errand.id}:${input.action}`,
  });
  return outcome.done
    ? { ok: true, line: outcome.line }
    : { ok: false, reason: outcome.reason, line: outcome.line };
}

// Pages ----------------------------------------------------------------------------------------

/**
 * Their edits to one of their pages. The page is drawn again under its own link from what it says
 * now, and its kept card goes so the next is drawn from that (as forgetting does, PR12). Nothing
 * keeps the old words: the undo the app offers carries them back from the page itself, once.
 */
export async function editPage(
  person: AppPerson,
  input: {
    readonly id: string;
    readonly version: string;
    readonly edits: readonly PageEdit[];
  }
): Promise<
  | {
      readonly ok: true;
      readonly before: readonly PageEdit[];
      readonly version: string;
    }
  | { readonly ok: false; readonly reason: string }
> {
  const found = await readPersonPage(person, input.id);
  if (found?.row.format !== "page") {
    return { ok: false, reason: "cannot" };
  }
  if (versionOf(found.bytes) !== input.version) {
    return { ok: false, reason: "busy" };
  }
  const page = storedPageOf(found.bytes);
  if (!page) return { ok: false, reason: "cannot" };
  const result = applyPageEdits(page, input.edits);
  if (!result.ok) return { ok: false, reason: result.reason };
  if (result.before.length === 0) {
    return { ok: true, before: [], version: input.version };
  }
  const bytes = new TextEncoder().encode(JSON.stringify(result.page));
  await found.stack.blob.put(
    found.row.blobKey,
    bytes,
    { mediaType: found.row.mediaType },
    found.ctl
  );
  if (result.page.title !== page.title) {
    await retitlePage(db, {
      userId: person.userId,
      id: found.row.id,
      title: result.page.title,
    });
  }
  await dropPageCard({
    stack: found.stack,
    ctl: found.ctl,
    blobKey: found.row.blobKey,
  });
  return { ok: true, before: result.before, version: versionOf(bytes) };
}

// Memory ---------------------------------------------------------------------------------------

/** One entry changed or forgotten, the memory page's way; its hosted copies follow at once. */
export async function changeMemory(
  person: AppPerson,
  input:
    | {
        readonly intent: "save";
        readonly document: string;
        readonly index: number;
        readonly text: string;
      }
    | {
        readonly intent: "delete";
        readonly document: string;
        readonly index: number;
      }
): Promise<MemoryEdit | "health"> {
  const scope = accessScopeForUser(`better-auth:${person.userId}`);
  let done: MemoryEdit;
  if (input.intent === "delete") {
    done = await deleteTheirEntry(db, scope, {
      documentKey: input.document,
      index: input.index,
    });
  } else {
    // Health information goes in only after a yes in chat, the same rule the memory tools keep:
    // the list, then the line's own typed reading, where nobody waits (MEM-HEALTH-TYPED, TQ3).
    if (
      await readsAsHealthNote({
        market: person.market,
        note: input.text,
        channel: person.channel,
        subjectHash: person.subjectHash,
      })
    ) {
      const { subjects } = await identityOfPerson(db, scope);
      const consented = await Promise.all(
        subjects.map((subject) => hasHealthConsent(db, subject))
      );
      if (!consented.some(Boolean)) return "health";
    }
    done = await correctTheirEntry(db, scope, {
      documentKey: input.document,
      index: input.index,
      text: input.text,
      // The old words stop holding on their own day (MEM-LOCAL-DAY).
      today: await memoryDayOf(db, scope, Date.now()),
    });
  }
  if (done === "saved" || done === "deleted") {
    await refreshMemoryCopies(person.userId).catch((cause: unknown) => {
      logFailure("memory copies", cause);
    });
  }
  return done;
}

// Connections ----------------------------------------------------------------------------------

/**
 * A link that connects this account, for the app to open in the phone's own browser (CX18): the
 * vendor's page never opens inside a chat's web view, which Google forbids. A first connection
 * asks for reading only; a reconnect asks again for what they already allowed. The page it opens
 * ends with a code for their chat, as every connect link does (CX3).
 */
export async function connectLink(
  person: AppPerson,
  provider: ConnectorProvider,
  account?: string
): Promise<
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly reason: "no_address" | "not_here" }
> {
  const origin = connectOriginOf(provider);
  const minted = await connectToken(person, provider, account, () =>
    origin === undefined ? "no_address" : undefined
  );
  if (!minted.ok) return minted;
  return { ok: true, url: `${origin ?? ""}/connect/link/${minted.token}` };
}

/**
 * The connect link's token itself, minted by one path for the Mini App and the web account page
 * (FCO7), and reached only through `connectLink` since the UI round (WEB-1), so no caller can skip
 * its address check: only where the market can connect it, and for what the account already allows or the
 * provider's first abilities. `refuse` says why it may not go where it would be sent, before
 * anything is kept.
 */
async function connectToken(
  person: Pick<AppPerson, "userId" | "market" | "subjectHash">,
  provider: ConnectorProvider,
  account: string | undefined,
  refuse: () => "no_address" | undefined = () => undefined
): Promise<
  | { readonly ok: true; readonly token: string }
  | { readonly ok: false; readonly reason: "no_address" | "not_here" }
> {
  const ctl = {
    market: person.market,
    signal: AbortSignal.timeout(5000),
    correlationHash: person.subjectHash,
  };
  const allowed = await productionComposition
    .stackFor(person.market)
    .connectable(provider, ctl)
    .catch(() => false);
  if (!allowed) return { ok: false, reason: "not_here" };
  const refused = refuse();
  if (refused !== undefined) return { ok: false, reason: refused };
  const held = await readConnectorAccount(
    person.userId,
    provider,
    account
  ).catch(() => undefined);
  const kept: readonly ConnectorAbility[] = (held?.abilities ?? []).flatMap(
    (ability) =>
      providerAbilities[provider].filter((offered) => offered === ability)
  );
  const { token } = await createConnectAttempt({
    userId: person.userId,
    provider,
    account,
    subjectHash: person.subjectHash,
    market: person.market,
    abilities: kept.length > 0 ? kept : firstAbilitiesOf(provider),
    now: Date.now(),
  });
  return { ok: true, token };
}

/** Disconnect and delete (CX30): access taken back where the vendor allows, and a timeline. */
export async function disconnectFromApp(
  person: AppPerson,
  provider: ConnectorProvider,
  account?: string
) {
  // The same disconnect as in chat, with its receipt on the deletion row this screen lists: every
  // copy of what came from it by store, then their sessions, by the sweep (decision RR12). The
  // receipt goes back, so a page says what happened and never more (finding 27).
  const { receipt } = await disconnectWithReceipt({
    userId: person.userId,
    subjectHash: person.subjectHash,
    market: person.market,
    provider,
    account,
  });
  return { ok: true as const, receipt };
}

/**
 * Delete what was kept of an account, keeping the connection (CX30): the style note learnt from
 * its sent mail, anything a code job brought in from it, and every other copy a disconnect would
 * take (its cards, filed mail and watches, our copies of its drafts, work that read it; finding
 * 30). A legal hold on any chat of theirs keeps it, and says so.
 */
export async function deleteImportedFromApp(
  person: AppPerson,
  provider: ConnectorProvider
): Promise<ActionAnswer> {
  const now = new Date();
  const id = await startAppDeletion(db, {
    userId: person.userId,
    subjectHash: person.subjectHash,
    market: person.market,
    scope: "imported",
    provider,
    now,
  });
  // A hold that could not be read keeps it too, but is said as unfinished, never as a hold, and
  // the sweep deletes it once a read says no hold covers them (finding 120).
  const hold = await holdOn(db, {
    subjectHash: person.subjectHash,
    userId: person.userId,
  });
  const held = hold !== "free";
  let notes = 0;
  let workspace = { machines: 0, files: 0, projects: 0 };
  let copies: Readonly<Record<string, number>> = {};
  // A store this could not finish is kept on the row and said, so a partial deletion never reads
  // as a whole one, in the timeline or in what they read (findings 27 and 39).
  const incomplete = new Set<DisconnectStore>();
  if (!held) {
    notes = await forgetStyleNote(person.userId, provider, false);
    const deleted = await deleteImportedCopies(person.userId, provider);
    copies = deleted.reached;
    for (const store of deleted.incomplete) incomplete.add(store);
    const reached = await forgetWorkspaceOfAccount({
      userId: person.userId,
      market: person.market,
      account: provider,
      held,
    });
    // A workspace that could not be read at all may still hold what came from the account.
    if (reached === undefined || reached.incomplete.length > 0) {
      incomplete.add("code_projects");
    }
    workspace = {
      machines: reached?.machines ?? 0,
      files: reached?.files ?? 0,
      projects: reached?.projects ?? 0,
    };
  }
  const left = disconnectStores.filter((store) => incomplete.has(store));
  await finishAppDeletion(db, {
    id,
    deletedHereAt: new Date(),
    held: hold === "unread" ? "unread" : held,
    counts: {
      ...receiptCounts({ deleted: [], incomplete: left }),
      ...copies,
      styleNotes: notes,
      ...workspace,
    },
  });
  auditLater({
    type: "connector.data_deleted",
    actor: { kind: "user" },
    subject: person.subjectHash,
    market: person.market,
    target: { kind: "connector", id: provider },
    reasonCode: held ? "held" : "asked",
    itemCount:
      notes +
      workspace.files +
      workspace.projects +
      Object.values(copies).reduce((sum, count) => sum + count, 0),
  });
  const rights = controlPlane.copy.rights;
  const name = controlPlane.copy.connect.providers[provider];
  if (hold === "unread") {
    return {
      ok: true,
      line: rights.importedHoldUnread.replaceAll("{{provider}}", name),
    };
  }
  if (left.length === 0) return { ok: true };
  return {
    ok: true,
    line: rights.disconnectIncomplete.replaceAll(
      "{{what}}",
      incompleteWhat(rights, name, left)
    ),
  };
}

// Everything they hold -------------------------------------------------------------------------

/** Their copy of everything, sent to their chat the way `export_my_data` sends it. */
export async function exportFromApp(person: AppPerson): Promise<ActionAnswer> {
  const rights = await rightsPersonOf(person);
  if (!rights) return { ok: false, reason: "no_chat" };
  const key = `app:${person.sessionId}:export`;
  if (exportGoesAsFile()) {
    const requestId = await openRequest(rights, "export", "running");
    const sent = await sendExportInChat({ person: rights, requestId, key });
    return sent ? { ok: true } : { ok: false, reason: "not_sent" };
  }
  const { text } = await makeExportLink(rights);
  const told = await tellPerson(rights, key, text);
  return told.landed ? { ok: true } : { ok: false, reason: "not_sent" };
}

/**
 * Delete everything, once its words are typed (CX34): the same request `delete_everything` opens
 * on its yes, run by the same erasure with its signed receipt sent to their chat. Every app
 * session of theirs ends with it.
 */
export async function deleteEverythingFromApp(
  person: AppPerson,
  plane: ControlPlane,
  typed: string
): Promise<ActionAnswer> {
  const words = plane.copy.app;
  if (typed.trim().toLowerCase() !== words.deleteAllWord.toLowerCase()) {
    return { ok: false, reason: "words" };
  }
  return startErasure(person, plane, `app:${person.sessionId}:erase`);
}

/**
 * Delete the account from the web account page, once the code sent to their own chat for it is
 * typed in the browser that asked (ACW5): the same request, erasure and receipt as the chat's
 * `delete_everything` and the Mini App's, with the chat told it has started. The caller ends their
 * web sessions; the Mini App's end here.
 */
export async function eraseFromWeb(
  person: AppPerson,
  plane: ControlPlane
): Promise<ActionAnswer> {
  return startErasure(person, plane, `web:${person.sessionId}:erase`);
}

/** The erasure both pages open: approved at once, their chat told, their app sessions ended. */
async function startErasure(
  person: AppPerson,
  plane: ControlPlane,
  key: string
): Promise<ActionAnswer> {
  const rights = await rightsPersonOf(person);
  if (!rights) return { ok: false, reason: "no_chat" };
  await openRequest(rights, "erase", "approved");
  await tellPerson(
    rights,
    key,
    fillName(plane, plane.copy.rights.eraseStarted)
  ).catch((cause: unknown) => {
    logFailure("app erase told", cause);
  });
  await closeAppSessions(db, { userId: person.userId });
  return { ok: true };
}

/**
 * Keeping less, from the privacy screen (F41): the same answer the chat's door gives to "don't
 * keep my voice notes", "keep my voice notes again", "delete my voice notes", "go incognito" and
 * "end incognito", told in their chat in its fixed words. Incognito is their own chat's, as at the
 * door, and its end ends that chat's session through the app's own way out.
 */
export async function keepLessFromApp(
  person: AppPerson,
  route: Pick<AppRoute, "to">,
  plane: ControlPlane,
  kind: PrivacyRequestKind
): Promise<ActionAnswer> {
  const rights = await rightsPersonOf(person);
  if (!rights) return { ok: false, reason: "no_chat" };
  await answerKeepingLess({
    kind,
    person: rights,
    key: `app:${person.sessionId}:${kind}:${String(Date.now())}`,
    endSession: async (conversationId) => {
      await endSessionAt(route.to, rights.channel, conversationId);
    },
  });
  return { ok: true, line: plane.copy.app.keepLessDone };
}
