/**
 * Drive and SharePoint first: the reply is the URL (field round 2, B5; decisions DFO1 to DFO8).
 * A file made for someone whose own store is connected goes there and they get its link; with
 * none connected it goes to their phone, as before, with one offer to keep files in their store.
 *
 * 1. **Where:** their choice (`db/services/destinations.ts`), else a connected store whose grant
 *    holds `files.write` (Google first, then Microsoft behind `fileStores.microsoftFiles`), else
 *    the phone. A grant can only hold `files.write` once the founders added its scope (WA2, GRF6),
 *    so until then every file goes to the phone, as it did.
 * 2. **Read back first:** the made file is read by our own parser, then put in the folder our app
 *    made in their store (or a folder they shared) as the store's own kind, and the converted copy
 *    is read back from the store and held to the first reading. Only when it holds does its link
 *    go; otherwise the file goes to the phone (DFO7).
 * 3. **Never over theirs:** `create` only, which makes a new file every time (DFO5).
 *
 * What a store says back (names, words) is never shown to a model from here.
 */
import { productionComposition } from "@compose/production";
import { fileStores } from "@config/settings";
import { isFolderLink, providerOfStore, storeLinkOf } from "@core/files/links";
import type { StoreLink } from "@core/files/links";
import type { Ctl } from "@core/ports/common";
import { PortError } from "@core/ports/common";
import type { ConnectorProvider } from "@core/ports/connector";
import { documentFormatSchema } from "@core/ports/document";
import type { DocumentReadBack } from "@core/ports/document";
import type { WorkFileFolder, WorkFileKind } from "@core/ports/files";
import { ownWordsOfBody } from "@core/turn/inbound-body";
import { db } from "@db";
import { readConnectorAccount } from "@db/services/connectors";
import { setTeamFolder } from "@db/services/teams";
import {
  chooseFileDestination,
  claimStoreOffer,
  openPickerWait,
  readFileDestination,
} from "@db/services/destinations";
import { publicConnectOrigin } from "@shared/environment/origin";
import { googleHoldsWork } from "@core/work/providers";
import { onConnectedAccount } from "../google-workspace/client";
import { providersOf } from "../work/providers";
import { logFailure } from "../messaging/trace";

type Stack = ReturnType<typeof productionComposition.stackFor>;

const officeKinds: ReadonlyMap<string, WorkFileKind> = new Map([
  [
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    "document",
  ],
  [
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "spreadsheet",
  ],
  [
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    "presentation",
  ],
]);

/**
 * The store's own kind a made file becomes, by its media type: Office files at both stores, and a
 * CSV a Sheet at Google's. Anything else (a PDF, a picture, an invite) goes to the phone.
 */
function storeKindOf(mediaType: string, provider: ConnectorProvider) {
  const media = mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
  const office = officeKinds.get(media);
  if (office !== undefined) return office;
  return provider === "google" && media === "text/csv"
    ? ("spreadsheet" as const)
    : undefined;
}

/** Where their files go now. */
export type Destination =
  | { readonly to: "phone"; readonly offer: boolean }
  | {
      readonly to: "store";
      readonly provider: "google" | "microsoft";
      readonly folder: WorkFileFolder;
    };

async function canWrite(userId: string, provider: "google" | "microsoft") {
  if (provider === "microsoft" && !fileStores.microsoftFiles) return false;
  const account = await readConnectorAccount(userId, provider);
  return (
    account !== undefined &&
    account.status !== "lapsed" &&
    account.abilities.includes("files.write")
  );
}

/** Whether a link to allow `files.write` at Google could be sent at all (WA2). */
async function driveAskable(stack: Stack, ctl: Ctl) {
  const waiting = await stack
    .connectorFor("google")
    .unaskable?.(ctl)
    .catch(() => undefined);
  return waiting !== undefined && !waiting.includes("files.write");
}

/**
 * Their destination: their choice where its store still serves them, else the first connected
 * store that can take a file, else their phone, with the offer to keep files in Drive while they
 * have not had it and a link could ask for it.
 */
export async function destinationOf(
  userId: string,
  stack: Stack,
  ctl: Ctl
): Promise<Destination> {
  const row = await readFileDestination(userId);
  const { plane } = await productionComposition.source.effective();
  const app = { kind: "app" as const, name: plane.product.name };
  if (row?.store === "phone") return { to: "phone", offer: false };
  const chosen =
    row?.store === "google-drive"
      ? ("google" as const)
      : row?.store === "microsoft"
        ? ("microsoft" as const)
        : undefined;
  if (chosen !== undefined && (await canWrite(userId, chosen))) {
    return {
      to: "store",
      provider: chosen,
      folder:
        row?.folderId === null || row?.folderId === undefined
          ? app
          : { kind: "folder", id: row.folderId },
    };
  }
  for (const provider of ["google", "microsoft"] as const) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- Google first, then Microsoft.
    if (await canWrite(userId, provider)) {
      return { to: "store", provider, folder: app };
    }
  }
  // Google's store is offered only where it is theirs to have (OWN8, amending DFO4 and DFO8): to
  // someone Google holds the mail or files of, or with neither connected anywhere, as before;
  // never to someone on Microsoft alone, as an Outlook user was on 2026-11-28. A read that fails
  // offers nothing.
  const offer =
    (row?.offeredAt === null || row?.offeredAt === undefined) &&
    (await googleStoreFits(userId)) &&
    (await driveAskable(stack, ctl));
  return { to: "phone", offer };
}

/** Whether Google's store is theirs to be offered (OWN8). Unknown is no. */
async function googleStoreFits(userId: string) {
  const providers = await providersOf(userId);
  if (providers === undefined) return false;
  if (googleHoldsWork(providers)) return true;
  return providers.mail.length === 0 && providers.files.length === 0;
}

/** Lowercase words of two letters or more, for holding one reading to another. */
function wordsOf(text: string) {
  return new Set(
    text
      .slice(0, fileStores.readBackChars)
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length >= 2)
  );
}

/**
 * Whether the store's copy holds what we made: enough of the first reading's words are in it,
 * the first tab alone for a spreadsheet, since a store reads only that (DFO7).
 */
function convertedHolds(
  made: Pick<DocumentReadBack, "text" | "sheets">,
  converted: string
) {
  const first = made.sheets?.[0];
  const source =
    first === undefined
      ? made.text
      : first.rows.map((row) => row.join(" ")).join("\n");
  const wanted = wordsOf(source);
  if (wanted.size === 0) return false;
  const found = wordsOf(converted);
  let held = 0;
  for (const word of wanted) if (found.has(word)) held += 1;
  return held / wanted.size >= fileStores.readBackShare;
}

/** A made file in their store, as its link, once its copy there was read back and held. */
export interface StoredCopy {
  readonly provider: "google" | "microsoft";
  readonly url: string;
  readonly fileId: string;
}

/**
 * Make it in their store and read it back. Undefined, and logged, when anything on the way fails
 * or the copy does not hold: the caller sends the file to their phone instead.
 */
export async function storeMadeFile(input: {
  readonly stack: Stack;
  readonly ctl: Ctl;
  readonly userId: string;
  readonly destination: Extract<Destination, { to: "store" }>;
  readonly file: {
    readonly name: string;
    readonly mediaType: string;
    readonly bytes: Uint8Array;
    readonly format: string;
  };
  readonly title: string;
  /** Kept exactly as it is, never converted: an edited copy of one of theirs (F2Y7a). */
  readonly asIs?: boolean | undefined;
}): Promise<StoredCopy | undefined> {
  const { provider } = input.destination;
  const kind =
    input.asIs === true
      ? undefined
      : storeKindOf(input.file.mediaType, provider);
  if (kind === undefined) return storeAsIs(input);
  const { folder } = input.destination;
  const { plane } = await productionComposition.source.effective();
  const appName = plane.product.name;
  const format = documentFormatSchema.safeParse(input.file.format);
  if (!format.success) return undefined;
  const ctl: Ctl = {
    ...input.ctl,
    signal: AbortSignal.any([
      input.ctl.signal,
      AbortSignal.timeout(fileStores.uploadMs),
    ]),
  };
  try {
    // 1. Our own reading of what we made, before anything leaves.
    const made = await input.stack.document.readBack(
      { format: format.data, bytes: input.file.bytes },
      ctl
    );
    return await onConnectedAccount({
      userId: input.userId,
      provider,
      stack: input.stack,
      ability: "files.write",
      ctl: () => ctl,
      execute: async (stack, access, call) => {
        // 2. Into our folder there, or theirs, as the store's own kind: always a new file.
        const makeIn = (into: WorkFileFolder) =>
          stack.files.create(
            {
              access,
              name: input.title.replace(/\.(?:xlsx|csv|docx|pptx)$/iu, ""),
              kind,
              folder: into,
              source: {
                bytes: input.file.bytes,
                mediaType: input.file.mediaType.split(";")[0]?.trim() ?? "",
              },
            },
            call
          );
        // A folder they chose that this connection no longer reaches (moved, unshared, or a
        // Picker grant the main client does not share) puts the file in our app's folder there,
        // never on their phone while their store is connected (F2Y2).
        const file = await makeIn(folder).catch(async (cause: unknown) => {
          const unreachable =
            folder.kind === "folder" &&
            cause instanceof PortError &&
            (cause.code === "connector.not_found" ||
              cause.code === "connector.forbidden");
          if (!unreachable) throw cause;
          logFailure("chosen folder", cause);
          return makeIn({ kind: "app", name: appName });
        });
        // 3. The store's copy, read back and held to ours before its link goes.
        const back = await stack.files.read(
          {
            access,
            fileId: file.id,
            maxChars: fileStores.readBackChars * 2,
          },
          call
        );
        if (file.url === undefined || !convertedHolds(made, back.text)) {
          logFailure(
            "stored file read-back",
            new Error("The store's copy did not hold what was made.")
          );
          return undefined;
        }
        return { provider, url: file.url, fileId: file.id };
      },
    });
  } catch (cause) {
    logFailure("stored file", cause);
    return undefined;
  }
}

/** What goes to a store as it is (F2Y7a): a PDF, a picture, or an Office or CSV file kept as one. */
const asIsKinds: ReadonlySet<string> = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "text/csv",
  ...officeKinds.keys(),
]);

/** Byte for byte the same. */
function sameBytes(left: Uint8Array, right: Uint8Array) {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

/**
 * A file put in their store exactly as it is (field round 3a, F2Y7a): a PDF, a picture, a filled
 * form, an edited copy of theirs. Always a new file in their folder or ours, never one written
 * over; then its bytes read back from the store and held to ours, byte for byte, before the link
 * goes. Undefined, and logged, when the store cannot or the copy does not hold: then the phone.
 */
async function storeAsIs(
  input: Parameters<typeof storeMadeFile>[0]
): Promise<StoredCopy | undefined> {
  const { provider, folder } = input.destination;
  const mediaType =
    input.file.mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (!asIsKinds.has(mediaType)) return undefined;
  const { plane } = await productionComposition.source.effective();
  const appName = plane.product.name;
  const ctl: Ctl = {
    ...input.ctl,
    signal: AbortSignal.any([
      input.ctl.signal,
      AbortSignal.timeout(fileStores.uploadMs),
    ]),
  };
  try {
    return await onConnectedAccount({
      userId: input.userId,
      provider,
      stack: input.stack,
      ability: "files.write",
      ctl: () => ctl,
      execute: async (stack, access, call) => {
        const { files } = stack;
        if (files.putAsIs === undefined || files.bytesOf === undefined) {
          return undefined;
        }
        const putIn = async (into: WorkFileFolder) => {
          if (files.putAsIs === undefined) throw new Error("No upload.");
          return files.putAsIs(
            {
              access,
              name: input.file.name,
              folder: into,
              source: { bytes: input.file.bytes, mediaType },
            },
            call
          );
        };
        // Their chosen folder out of reach puts it in our app's folder there (F2Y2), as above.
        const file = await putIn(folder).catch(async (cause: unknown) => {
          const unreachable =
            folder.kind === "folder" &&
            cause instanceof PortError &&
            (cause.code === "connector.not_found" ||
              cause.code === "connector.forbidden");
          if (!unreachable) throw cause;
          logFailure("chosen folder", cause);
          return putIn({ kind: "app", name: appName });
        });
        const back = await files.bytesOf(
          { access, fileId: file.id, maxBytes: input.file.bytes.byteLength },
          call
        );
        if (
          file.url === undefined ||
          !sameBytes(back.bytes, input.file.bytes)
        ) {
          logFailure(
            "stored file read-back",
            new Error("The store's copy is not the file that was sent.")
          );
          return undefined;
        }
        return { provider, url: file.url, fileId: file.id };
      },
    });
  } catch (cause) {
    logFailure("stored file", cause);
    return undefined;
  }
}

/** Whether this person still has the one offer to come (DFO4); claims it when so. */
export async function claimOffer(userId: string) {
  return claimStoreOffer(userId, new Date()).catch((cause: unknown) => {
    logFailure("store offer claim", cause);
    return false;
  });
}

/** What following a link they shared did, for the model to say in a line. */
export type Followed =
  | { readonly done: "folder" | "store"; readonly store: StoreLink["store"] }
  | { readonly done: "phone" }
  | { readonly done: "picker"; readonly url: string }
  | {
      readonly done: "not_connected";
      readonly provider: "google" | "microsoft";
    }
  | {
      readonly done: "unreachable" | "not_a_store_link" | "store_off";
    };

/**
 * Where Google's Picker sends them back: an address of ours a phone opens and that stays the same,
 * as a connect link's return is (LK6, RH3). None on this machine, a private network or a quick
 * tunnel, so no Picker link is sent from there (F2X, found by the chat-links test).
 */
function pickerRedirect() {
  const origin = publicConnectOrigin();
  return origin === undefined ? undefined : `${origin}${fileStores.pickerPath}`;
}

/** Their own word for the phone, in the languages the bot is used in so far. */
const phoneWord =
  /(?:^|[^\p{L}\p{N}])(?:phone|mobile|cell|cellphone|फ़ोन|फोन|मोबाइल)(?:$|[^\p{L}\p{N}])/iu;

/**
 * Whether `save_to` is theirs to follow (DFO2, F2Y7c). A link must be one they typed this session,
 * so a link a page or a file put in front of the model is never where their files go. "phone" must
 * be in what they typed in this request itself: the word anywhere in their messages (a number they
 * gave, "call my phone" last week, a forward) never moves their files off their store.
 */
export function saveToVouched(input: {
  readonly saveTo: string;
  /** Their own words this session, as `wordsOnRecord` holds them. */
  readonly sessionOwn: string | undefined;
  /** The stored bodies of this request's messages (`bodiesOfTurn`). */
  readonly requestBodies: readonly string[];
}) {
  const saveTo = input.saveTo.trim();
  if (saveTo.toLowerCase() === "phone") {
    return input.requestBodies.some((body) =>
      phoneWord.test(ownWordsOfBody(body))
    );
  }
  return input.sessionOwn?.includes(saveTo) === true;
}

/**
 * The destination follows the link they shared (DFO2): a folder there is where their files go
 * from now, a file's link names only its store, and "phone" sends them to the phone. A Drive
 * folder `drive.file` cannot reach yet gets a one-tap Picker link pre-set to it (DFO3). The caller
 * has already held the link to their own words: a link only read somewhere is never followed.
 */
export async function followLink(input: {
  readonly stack: Stack;
  readonly ctl: Ctl;
  readonly userId: string;
  readonly saveTo: string;
  /**
   * A team's folder an admin is setting (round 3b, WCF7), not their own: a Drive folder only, and
   * it sets `teams.folder_ref` (with the admin check again) and leaves their own files alone.
   */
  readonly team?: { readonly teamId: string } | undefined;
}): Promise<Followed> {
  const now = new Date();
  const { team } = input;
  if (team !== undefined) {
    const link = storeLinkOf(input.saveTo);
    if (link === undefined || providerOfStore(link.store) !== "google") {
      return { done: "not_a_store_link" };
    }
    if (!isFolderLink(link)) return { done: "unreachable" };
  }
  /** Their files' folder, or the team's: false when the admin check failed again. */
  const chooseFolder = async (
    store: "google-drive" | "microsoft",
    folderId: string
  ) => {
    if (team === undefined) {
      await chooseFileDestination({
        userId: input.userId,
        store,
        folderId,
        now,
      });
      return true;
    }
    const set = await setTeamFolder(db, {
      teamId: team.teamId,
      userId: input.userId,
      folderRef: folderId,
    });
    return set.ok;
  };
  if (input.saveTo.trim().toLowerCase() === "phone") {
    await chooseFileDestination({ userId: input.userId, store: "phone", now });
    return { done: "phone" };
  }
  const link = storeLinkOf(input.saveTo);
  if (link === undefined) return { done: "not_a_store_link" };
  const provider = providerOfStore(link.store);
  if (provider === "microsoft" && !fileStores.microsoftFiles) {
    return { done: "store_off" };
  }
  if (!(await canWrite(input.userId, provider))) {
    return { done: "not_connected", provider };
  }
  const store = provider === "google" ? "google-drive" : "microsoft";
  if (!isFolderLink(link)) {
    await chooseFileDestination({ userId: input.userId, store, now });
    return { done: "store", store: link.store };
  }
  try {
    const located = await onConnectedAccount({
      userId: input.userId,
      provider,
      stack: input.stack,
      ability: "files.read",
      ctl: () => input.ctl,
      execute: async (stack, access, call) => {
        if (stack.files.locate === undefined) return undefined;
        return stack.files.locate(
          { access, url: link.url, fileId: link.id },
          call
        );
      },
    });
    if (located?.folder?.kind !== "folder") return { done: "unreachable" };
    if (!(await chooseFolder(store, located.folder.id))) {
      return { done: "unreachable" };
    }
    return { done: "folder", store: link.store };
  } catch (cause) {
    const unreachable =
      cause instanceof PortError && cause.code === "connector.not_found";
    if (!unreachable) {
      logFailure("store link", cause);
      return { done: "unreachable" };
    }
  }
  // `drive.file` reaches only what our app made or they picked for it: one tap in the Picker.
  if (provider !== "google" || link.id === undefined) {
    return { done: "unreachable" };
  }
  const redirectUri = pickerRedirect();
  if (redirectUri === undefined) return { done: "unreachable" };
  const state = await openPickerWait({
    userId: input.userId,
    teamId: team?.teamId,
    folderId: link.id,
    until: new Date(now.getTime() + fileStores.pickerHours * 3_600_000),
    now,
  });
  const url = await input.stack
    .connectorFor("google")
    .pickerUrl?.({ fileIds: [link.id], redirectUri, state }, input.ctl)
    .catch(() => undefined);
  return url === undefined ? { done: "unreachable" } : { done: "picker", url };
}
