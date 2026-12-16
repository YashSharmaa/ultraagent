/**
 * OneDrive and SharePoint through Microsoft Graph v1.0 over REST, on the person's own Microsoft
 * grant with `Files.ReadWrite` (or `Files.ReadWrite.All` where the founders chose it), read from
 * Graph's references (decisions GRF1 to GRF8). Field round 1 builds the adapter; field round 2
 * wires it.
 *
 * - **A link they shared** is resolved with `GET /shares/{u!…}/driveItem` and
 *   `Prefer: redeemSharingLink`, the link turned into a sharing token as Graph documents: base64
 *   of its UTF-8 bytes, made unpadded base64url, with `u!` in front (`sharingTokenOf`).
 * - **Putting a file there** is one `PUT …:/{name}:/content` up to 250 MB and an upload session
 *   above it (`createUploadSession`, then 10 MiB byte ranges, each a multiple of 320 KiB, sent
 *   to the session's own address with no token on them, as Graph asks). A name already taken
 *   either fails or gets a new name: `conflictBehavior` is `fail` or `rename` and never `replace`,
 *   so nothing of theirs is ever written over.
 * - **What comes back** is the file's `webUrl`, where it opens.
 * - **A file as it is** (field round 3a, F2Y7a): a PDF, a picture, a filled form or an edited copy
 *   goes up the same way under its own name (`rename` on a clash), and its read-back is the file's
 *   own bytes (`/content`).
 * - **The files port**: a file we made goes, as the Office file it is, into the app's own folder
 *   (`special/approot`, which OneDrive names after the app and makes on the first write). Graph
 *   converts nothing, so a spreadsheet needs a workbook. `list` looks only in that folder, never
 *   round their drive. Reading is the file's own bytes read here (`office.ts`), rows go in through
 *   the workbook API as typed values with a formula kept as words (WA4's rule), and words go at the
 *   end of a Word file uploaded back over the same version only (`If-Match` on its eTag).
 *
 * A file's id here is `{driveId}/{itemId}`, so a file on someone else's drive is reached as well
 * as one on theirs. Each call carries the person's own access token. Nothing read is kept here.
 */
import { z } from "zod";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import {
  AnswerTooLargeError,
  answerCapOf,
  readAllBytes,
  readAllText,
} from "@core/ports/read-body";
import {
  vendorFailureOf,
  vendorLimitError,
  withVendorRetries,
} from "@core/ports/pacing";
import type { ConnectorAccess } from "@core/ports/connector";
import { workFileKinds } from "@core/ports/files";
import type {
  FilesPort,
  WorkFile,
  WorkFileCell,
  WorkFileFolder,
  WorkFileKind,
} from "@core/ports/files";
import { textOfOffice, wordWithText } from "./office";

const graphApi = "https://graph.microsoft.com/v1.0";
const callLimitMs = 20_000;
/** One request carrying file bytes: a 250 MB PUT on a slow line takes a while. */
const uploadCallLimitMs = 180_000;
/** Graph's simple upload takes files up to 250 MB; above that, an upload session. */
export const simpleUploadLimit = 250 * 1000 * 1000;
/** Graph asks for byte ranges in multiples of 320 KiB, under 60 MiB, and suggests 10 MiB. */
export const uploadRangeBytes = 32 * 320 * 1024;
/** What we put in a drive in one go at most, since the bytes are held in memory. */
const uploadLimit = 1024 * 1024 * 1024;
/** What we read back of a file to find its words or add to it. */
const readLimit = 50 * 1024 * 1024;
/** What is put in OneDrive as it is (F2Y7a): a PDF, a picture, or an Office or CSV file. */
const rawKinds =
  /^(?:application\/pdf|image\/(?:png|jpeg|webp|gif|heic)|text\/csv|application\/vnd\.openxmlformats-officedocument\.(?:wordprocessingml\.document|spreadsheetml\.sheet|presentationml\.presentation))$/u;
const itemFields =
  "id,name,webUrl,lastModifiedDateTime,eTag,file,folder,parentReference";

/** How a name already taken is met. There is no `replace`: we never write over their file. */
type GraphConflict = "fail" | "rename";

/** Where a file goes: the app's own folder, or a folder a shared link reached. */
type GraphFolder =
  | { readonly kind: "app" }
  | {
      readonly kind: "folder";
      readonly driveId: string;
      readonly itemId: string;
    };

/** What a shared link opened onto, once Graph has redeemed it. */
interface GraphSharedItem {
  readonly driveId: string;
  readonly itemId: string;
  /** As the owner named it. Words a person wrote. */
  readonly name: string;
  readonly url: string | undefined;
  readonly isFolder: boolean;
  /** The files port's own id for it, `{driveId}/{itemId}`. */
  readonly fileId: string;
  readonly kind: WorkFile["kind"];
}

/** The files port, and the two calls only Graph has: a shared link opened, and a file put there. */
export interface MicrosoftGraphFilesPort extends FilesPort {
  resolveLink(
    request: { readonly access: ConnectorAccess; readonly url: string },
    ctl: Ctl
  ): Promise<GraphSharedItem>;
  upload(
    request: {
      readonly access: ConnectorAccess;
      readonly folder: GraphFolder;
      readonly name: string;
      readonly bytes: Uint8Array;
      readonly mediaType: string;
      readonly onConflict: GraphConflict;
    },
    ctl: Ctl
  ): Promise<WorkFile>;
}

const officeOf: Readonly<
  Record<
    WorkFileKind,
    { readonly mediaType: string; readonly extension: string }
  >
> = {
  document: {
    mediaType:
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    extension: "docx",
  },
  spreadsheet: {
    mediaType:
      "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    extension: "xlsx",
  },
  presentation: {
    mediaType:
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    extension: "pptx",
  },
};

/** The hosts a OneDrive or SharePoint sharing link is on. Anything else is not one. */
const sharingHost =
  /^(?:[a-z0-9-]+\.sharepoint\.com|[a-z0-9-]+-my\.sharepoint\.com|1drv\.ms|onedrive\.live\.com)$/u;

/** The hosts an upload session's address is on, from Graph's examples and SharePoint's. */
const uploadHost =
  /^(?:[a-z0-9-]+\.up\.1drv\.com|api\.onedrive\.com|[a-z0-9-]+\.sharepoint\.com|graph\.microsoft\.com)$/u;

/** A drive's or an item's id: letters, digits and the marks Graph's ids use, nothing that routes. */
const idPart = /^[A-Za-z0-9!_.-]{1,400}$/u;

const itemSchema = z.looseObject({
  id: z.string().min(1),
  name: z.string().default(""),
  webUrl: z.string().optional(),
  lastModifiedDateTime: z.string().optional(),
  eTag: z.string().optional(),
  file: z.looseObject({ mimeType: z.string().optional() }).optional(),
  folder: z.looseObject({}).optional(),
  parentReference: z.looseObject({ driveId: z.string().optional() }).optional(),
});
type GraphItem = z.infer<typeof itemSchema>;

const conflictSchema = z.enum(["fail", "rename"]);

const childrenSchema = z.looseObject({
  value: z.array(itemSchema).default([]),
});

const sessionSchema = z.looseObject({ uploadUrl: z.string().min(1) });
const rangesSchema = z.looseObject({
  nextExpectedRanges: z.array(z.string()).default([]),
});

const worksheetsSchema = z.looseObject({
  value: z.array(z.looseObject({ name: z.string() })).default([]),
});
const usedRangeSchema = z.looseObject({
  rowIndex: z.number().int().nonnegative().default(0),
  rowCount: z.number().int().nonnegative().default(0),
  columnCount: z.number().int().nonnegative().default(0),
  values: z.array(z.array(z.unknown())).optional(),
});
const rangeSchema = z.looseObject({ address: z.string().default("") });

const errorSchema = z.looseObject({
  error: z
    .looseObject({
      code: z.string().optional(),
      innerError: z.looseObject({ code: z.string().optional() }).optional(),
    })
    .optional(),
});

/**
 * A sharing link as Graph takes it in `/shares/{id}`: base64 of the link's UTF-8 bytes, unpadded
 * base64url (`=` off the end, `/` as `_`, `+` as `-`), with `u!` in front.
 */
export function sharingTokenOf(url: string) {
  const bytes = new TextEncoder().encode(url);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return `u!${btoa(binary).replace(/=+$/u, "").replaceAll("/", "_").replaceAll("+", "-")}`;
}

async function errorOf(response: Response, now: number) {
  const { status } = response;
  const failure = await vendorFailureOf(response.clone(), now);
  const body: unknown = await response.json().catch(() => undefined);
  const error = errorSchema.safeParse(body).data?.error;
  const code = error?.code ?? "";
  if (status === 401) {
    return new PortError(
      "connector.unauthorized",
      "The access token was refused."
    );
  }
  // A limit and Graph's own fault, with its reason as a closed code and its `Retry-After` (GRL3).
  const limit = vendorLimitError(
    code === "activityLimitReached" && status === 403
      ? { ...failure, status: 429 }
      : failure,
    "Microsoft"
  );
  if (limit && status !== 507) return limit;
  if (status === 404 || code === "itemNotFound") {
    return new PortError(
      "connector.not_found",
      "No file there that this connection can reach."
    );
  }
  if (status === 409 || code === "nameAlreadyExists") {
    return new PortError(
      "connector.conflict",
      "A file by that name is already there."
    );
  }
  if (status === 412) {
    return new PortError(
      "connector.conflict",
      "The file changed while we were adding to it."
    );
  }
  if (status === 403) {
    return new PortError(
      "connector.forbidden",
      "The account has not allowed this."
    );
  }
  if (status === 413) {
    return new PortError("connector.too_large", "That file is too large.");
  }
  if (status === 507 || code === "quotaLimitReached") {
    return new PortError("connector.quota", "Their drive is full.");
  }
  return new PortError(
    "connector.status",
    `Microsoft answered ${String(status)}.`,
    { retryable: status >= 500 }
  );
}

/** An answer past what one read takes (RLY9): the call fails, and nothing of it is kept. */
const tooLargeAnswer = {
  code: "connector.too_large",
  message: "Microsoft's answer was more than one read takes.",
} as const;

/** The answer as JSON, read whole or not at all, never past `maxBytes` (RLY9). */
async function jsonOf<T>(
  response: Response,
  schema: z.ZodType<T>,
  maxBytes: number,
  /** Told the answer's size, for the call's span (`Ctl.noteAnswerBytes`, RLY54). */
  noteBytes: ((bytes: number) => void) | undefined
) {
  const text = await readAllText(
    response,
    maxBytes,
    tooLargeAnswer,
    noteBytes
  ).catch((cause: unknown) => {
    if (cause instanceof AnswerTooLargeError) throw cause;
    return "";
  });
  let body: unknown;
  try {
    body = text === "" ? undefined : JSON.parse(text);
  } catch {
    body = undefined;
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    throw new PortError(
      "connector.unreadable",
      "Microsoft's answer did not parse."
    );
  }
  return parsed.data;
}

function kindOfName(
  name: string,
  mimeType: string | undefined
): WorkFile["kind"] {
  const extension = /\.([a-z]+)$/iu.exec(name)?.[1]?.toLowerCase();
  const found = workFileKinds.find(
    (kind) =>
      officeOf[kind].extension === extension ||
      officeOf[kind].mediaType === mimeType
  );
  return found ?? "other";
}

/**
 * The drive a file is on: its own answer's, or, where an upload's answer leaves it out as Graph's
 * examples do, the drive it was put on.
 */
function driveOf(item: GraphItem, known?: string) {
  const driveId = item.parentReference?.driveId ?? known;
  if (driveId === undefined || !idPart.test(driveId) || !idPart.test(item.id)) {
    throw new PortError(
      "connector.unreadable",
      "Microsoft's answer did not say which drive the file is on."
    );
  }
  return driveId;
}

function fileOf(item: GraphItem, known?: string): WorkFile {
  return {
    id: `${driveOf(item, known)}/${item.id}`,
    kind:
      item.folder === undefined
        ? kindOfName(item.name, item.file?.mimeType)
        : "other",
    name: item.name,
    url: item.webUrl,
    modifiedAt: item.lastModifiedDateTime,
  };
}

/** `{driveId}/{itemId}` as the path Graph reaches it by, or not found for anything else. */
function itemPath(fileId: string) {
  const [driveId, itemId, ...rest] = fileId.split("/");
  if (
    driveId === undefined ||
    itemId === undefined ||
    rest.length > 0 ||
    !idPart.test(driveId) ||
    !idPart.test(itemId)
  ) {
    throw new PortError(
      "connector.not_found",
      "No file by that id that this connection can reach."
    );
  }
  return `${graphApi}/drives/${encodeURIComponent(driveId)}/items/${encodeURIComponent(itemId)}`;
}

/**
 * A name OneDrive and SharePoint both take: none of `" * : < > ? / \ |`, no control character,
 * no leading or trailing space or dot, at most 200 characters.
 */
function safeName(name: string) {
  // `#` and `%` too, which break a path.
  const cleaned = name
    .replaceAll(/[\p{Cc}"*:<>?/\\|#%]/gu, "-")
    .trim()
    .replace(/^[.\s]+|[.\s]+$/gu, "")
    .slice(0, 200);
  return cleaned === "" ? "Untitled" : cleaned;
}

/** A made file's name with its kind's extension, once. */
function nameFor(name: string, kind: WorkFileKind) {
  const base = safeName(name).replace(/\.(?:docx|xlsx|pptx|csv)$/iu, "");
  return `${base === "" ? "Untitled" : base}.${officeOf[kind].extension}`;
}

/** A cell for the workbook API: a word that would start a formula goes in as the words it is. */
function cellOf(cell: WorkFileCell) {
  if (cell === null) return { value: "", format: "General" };
  const words = z.string().safeParse(cell);
  if (words.success) {
    // A text format and Excel's quote prefix: either alone keeps it words, both are belt and braces.
    return {
      value: /^[=+\-@\t\r]/u.test(words.data) ? `'${words.data}` : words.data,
      format: "@",
    };
  }
  return { value: cell, format: "General" };
}

function columnName(index: number) {
  let name = "";
  for (let rest = index + 1; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    name = String.fromCharCode(65 + ((rest - 1) % 26)) + name;
  }
  return name;
}

function signalOf(ctl: Ctl, limit: number) {
  return AbortSignal.any([ctl.signal, AbortSignal.timeout(limit)]);
}

/** The port's own id for a folder, `{driveId}/{itemId}`, as Graph's upload names it. */
function folderOf(folder: WorkFileFolder): GraphFolder {
  // OneDrive names its app folder after the app's registration, so the name is not needed.
  if (folder.kind !== "folder") return { kind: "app" };
  const [driveId, itemId, ...rest] = folder.id.split("/");
  if (!driveId || !itemId || rest.length > 0) {
    throw new PortError(
      "connector.not_found",
      "No folder by that id that this connection can reach."
    );
  }
  return { kind: "folder", driveId, itemId };
}

export function createMicrosoftGraphFilesPort(
  deps: AdapterDeps
): MicrosoftGraphFilesPort {
  // Every JSON answer, read whole or not at all (RLY9).
  const answerCap = answerCapOf(deps.vendorCalls);
  const json = <T>(response: Response, schema: z.ZodType<T>, ctl: Ctl) =>
    jsonOf(response, schema, answerCap, ctl.noteAnswerBytes);
  /**
   * One request, tried again (GRL2): a read on a limit, Graph's own fault or no answer; anything
   * else (a file made, a range uploaded, a row added) only on a 429, which Graph answers before it
   * does anything.
   */
  async function call(
    url: string,
    ctl: Ctl,
    init: {
      readonly access: ConnectorAccess | undefined;
      readonly method?: string;
      readonly headers?: Readonly<Record<string, string>>;
      readonly body?: BodyInit;
      readonly limit?: number;
      readonly redirect?: RequestRedirect;
    }
  ) {
    return withVendorRetries(() => callOnce(url, ctl, init), {
      ctl,
      now: deps.now,
      safety: (init.method ?? "GET") === "GET" ? "safe" : "refused_only",
      policy: deps.vendorCalls,
    });
  }

  async function callOnce(
    url: string,
    ctl: Ctl,
    init: {
      readonly access: ConnectorAccess | undefined;
      readonly method?: string;
      readonly headers?: Readonly<Record<string, string>>;
      readonly body?: BodyInit;
      readonly limit?: number;
      readonly redirect?: RequestRedirect;
    }
  ) {
    const headers = new Headers(init.headers);
    // An upload session's address and a download's are pre-authenticated: no token goes there.
    if (init.access !== undefined) {
      headers.set("authorization", `Bearer ${init.access.accessToken}`);
    }
    const response = await deps
      .fetch(url, {
        method: init.method ?? "GET",
        headers,
        body: init.body,
        redirect: init.redirect ?? "follow",
        signal: signalOf(ctl, init.limit ?? callLimitMs),
      })
      .catch((cause: unknown) => {
        throw new PortError(
          "connector.unreachable",
          "Microsoft did not answer.",
          { cause, retryable: true }
        );
      });
    if (!response.ok && !(response.status >= 300 && response.status < 400)) {
      throw await errorOf(response, deps.now());
    }
    return response;
  }

  const graphJson = { accept: "application/json" };

  async function item(access: ConnectorAccess, fileId: string, ctl: Ctl) {
    const response = await call(
      `${itemPath(fileId)}?$select=${itemFields}`,
      ctl,
      { access, headers: graphJson }
    );
    return json(response, itemSchema, ctl);
  }

  /**
   * A file's bytes. Graph answers with a 302 to a pre-authenticated address on another host, so
   * the redirect is followed here, with no token on it.
   */
  async function content(access: ConnectorAccess, fileId: string, ctl: Ctl) {
    let response = await call(`${itemPath(fileId)}/content`, ctl, {
      access,
      redirect: "manual",
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      const location = response.headers.get("location");
      if (location === null || !URL.canParse(location)) {
        throw new PortError(
          "connector.unreadable",
          "Microsoft did not say where the file is."
        );
      }
      if (new URL(location).protocol !== "https:") {
        throw new PortError(
          "connector.unreadable",
          "Microsoft sent the file somewhere that is not https."
        );
      }
      response = await call(location, ctl, { access: undefined });
    }
    const declared = Number(response.headers.get("content-length") ?? "0");
    if (declared > readLimit) {
      await response.body?.cancel();
      throw new PortError("connector.too_large", "That file is too large.");
    }
    // Read no further than the limit, never whole first (RLY9).
    return readAllBytes(
      response,
      readLimit,
      {
        code: "connector.too_large",
        message: "That file is too large.",
      },
      ctl.noteAnswerBytes
    );
  }

  /** Where a file opens: the upload's answer says, and where it does not, the file's own record. */
  async function withUrl(access: ConnectorAccess, file: WorkFile, ctl: Ctl) {
    if (file.url !== undefined) return file;
    return fileOf(await item(access, file.id, ctl));
  }

  /** The app's own folder, which OneDrive makes on the first write and names after the app. */
  async function appFolder(access: ConnectorAccess, ctl: Ctl) {
    const response = await call(
      `${graphApi}/me/drive/special/approot?$select=id,name,parentReference`,
      ctl,
      { access, headers: graphJson }
    );
    const folder = await json(response, itemSchema, ctl);
    return { driveId: driveOf(folder), itemId: folder.id };
  }

  /** Byte ranges to an upload session's own address, in order, no token on them. */
  async function sendRanges(
    uploadUrl: string,
    bytes: Uint8Array,
    driveId: string,
    ctl: Ctl
  ) {
    const total = bytes.byteLength;
    let start = 0;
    for (;;) {
      const end = Math.min(start + uploadRangeBytes, total);
      // oxlint-disable-next-line eslint/no-await-in-loop -- Graph takes the ranges in order only.
      const response = await call(uploadUrl, ctl, {
        access: undefined,
        method: "PUT",
        headers: {
          "content-range": `bytes ${String(start)}-${String(end - 1)}/${String(total)}`,
        },
        body: new Blob([bytes.slice(start, end)]),
        limit: uploadCallLimitMs,
      });
      if (response.status === 200 || response.status === 201) {
        // oxlint-disable-next-line eslint/no-await-in-loop -- The last range's answer, once.
        return fileOf(await json(response, itemSchema, ctl), driveId);
      }
      // oxlint-disable-next-line eslint/no-await-in-loop -- Each answer names the next range.
      const { nextExpectedRanges } = await json(response, rangesSchema, ctl);
      const next = Number(
        /^(\d+)-/u.exec(nextExpectedRanges[0] ?? "")?.[1] ?? end
      );
      if (!Number.isSafeInteger(next) || next <= start || next >= total) {
        throw new PortError(
          "connector.unreadable",
          "Microsoft's upload session asked for a range that does not follow."
        );
      }
      start = next;
    }
  }

  async function upload(
    request: Parameters<MicrosoftGraphFilesPort["upload"]>[0],
    ctl: Ctl
  ) {
    const { access, bytes, onConflict } = request;
    if (!conflictSchema.safeParse(onConflict).success) {
      throw new PortError(
        "connector.unsupported",
        "A file of theirs is never written over."
      );
    }
    if (bytes.byteLength > uploadLimit) {
      throw new PortError("connector.too_large", "That file is too large.");
    }
    const folder =
      request.folder.kind === "app"
        ? await appFolder(access, ctl)
        : request.folder;
    const name = safeName(request.name);
    const parent = itemPath(`${folder.driveId}/${folder.itemId}`);
    const target = `${parent}:/${encodeURIComponent(name)}:`;
    const said = request.mediaType.split(";")[0]?.trim() ?? "";
    const mediaType = said === "" ? "application/octet-stream" : said;
    if (bytes.byteLength <= simpleUploadLimit) {
      const response = await call(
        `${target}/content?@microsoft.graph.conflictBehavior=${onConflict}`,
        ctl,
        {
          access,
          method: "PUT",
          headers: { ...graphJson, "content-type": mediaType },
          body: new Blob([new Uint8Array(bytes)]),
          limit: uploadCallLimitMs,
        }
      );
      return withUrl(
        access,
        fileOf(await json(response, itemSchema, ctl), folder.driveId),
        ctl
      );
    }
    const session = await call(`${target}/createUploadSession`, ctl, {
      access,
      method: "POST",
      headers: { ...graphJson, "content-type": "application/json" },
      body: JSON.stringify({
        item: { "@microsoft.graph.conflictBehavior": onConflict, name },
      }),
    });
    const { uploadUrl } = await json(session, sessionSchema, ctl);
    const address = URL.canParse(uploadUrl) ? new URL(uploadUrl) : undefined;
    if (address?.protocol !== "https:" || !uploadHost.test(address.host)) {
      throw new PortError(
        "connector.unreadable",
        "Microsoft's upload session did not say where to send the file."
      );
    }
    try {
      return await withUrl(
        access,
        await sendRanges(uploadUrl, bytes, folder.driveId, ctl),
        ctl
      );
    } catch (error) {
      // A session left open holds their bytes until it lapses; give it back now.
      await deps
        .fetch(uploadUrl, {
          method: "DELETE",
          signal: signalOf(ctl, callLimitMs),
        })
        .then((response) => response.body?.cancel())
        .catch(() => undefined);
      throw error;
    }
  }

  async function officeFile(access: ConnectorAccess, fileId: string, ctl: Ctl) {
    const found = await item(access, fileId, ctl);
    const file = fileOf(found);
    if (file.kind === "other") {
      throw new PortError(
        "connector.unsupported",
        "Only a Word file, a workbook or a deck can be read here."
      );
    }
    return { found, file, kind: file.kind };
  }

  const port: MicrosoftGraphFilesPort = {
    async locate(request, ctl) {
      const found = await port.resolveLink(request, ctl);
      return {
        file: {
          id: found.fileId,
          kind: found.kind,
          name: found.name,
          url: found.url,
          modifiedAt: undefined,
        },
        folder: found.isFolder
          ? { kind: "folder", id: `${found.driveId}/${found.itemId}` }
          : undefined,
      };
    },
    async resolveLink(request, ctl) {
      const address = URL.canParse(request.url)
        ? new URL(request.url)
        : undefined;
      if (
        address?.protocol !== "https:" ||
        !sharingHost.test(address.host.toLowerCase())
      ) {
        throw new PortError(
          "connector.unsupported",
          "That is not a OneDrive or SharePoint link."
        );
      }
      const response = await call(
        `${graphApi}/shares/${sharingTokenOf(request.url)}/driveItem?$select=${itemFields}`,
        ctl,
        {
          access: request.access,
          headers: { ...graphJson, prefer: "redeemSharingLink" },
        }
      );
      const found = await json(response, itemSchema, ctl);
      const file = fileOf(found);
      return {
        driveId: driveOf(found),
        itemId: found.id,
        name: found.name,
        url: found.webUrl,
        isFolder: found.folder !== undefined,
        fileId: file.id,
        kind: file.kind,
      };
    },
    upload,
    async create(request, ctl) {
      const { kind, source } = request;
      const mediaType = source.mediaType.split(";")[0]?.trim().toLowerCase();
      if (mediaType !== officeOf[kind].mediaType) {
        throw new PortError(
          "connector.unsupported",
          `OneDrive keeps a file as it is, so a ${kind} needs its Office file.`
        );
      }
      return upload(
        {
          access: request.access,
          // A folder their shared link reached (`locate`), by `{driveId}/{itemId}`, or our own.
          folder: folderOf(request.folder),
          name: nameFor(request.name, kind),
          bytes: source.bytes,
          mediaType,
          onConflict: "rename",
        },
        ctl
      );
    },
    async putAsIs(request, ctl) {
      const mediaType =
        request.source.mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
      if (!rawKinds.test(mediaType)) {
        throw new PortError(
          "connector.unsupported",
          "That kind of file is not put in OneDrive as it is here."
        );
      }
      return upload(
        {
          access: request.access,
          folder: folderOf(request.folder),
          name: request.name,
          bytes: request.source.bytes,
          mediaType,
          onConflict: "rename",
        },
        ctl
      );
    },
    async bytesOf(request, ctl) {
      const file = fileOf(await item(request.access, request.fileId, ctl));
      const bytes = await content(request.access, request.fileId, ctl);
      if (bytes.byteLength > request.maxBytes) {
        throw new PortError("connector.too_large", "That file is too large.");
      }
      return { file, bytes };
    },
    async list(request, ctl) {
      let response: Response;
      try {
        response = await call(
          `${graphApi}/me/drive/special/approot/children?$top=200&$select=${itemFields}`,
          ctl,
          { access: request.access, headers: graphJson }
        );
      } catch (error) {
        // No folder yet means nothing made yet.
        if (
          error instanceof PortError &&
          error.code === "connector.not_found"
        ) {
          return [];
        }
        throw error;
      }
      const words = request.text.trim().toLowerCase().slice(0, 100);
      return (await json(response, childrenSchema, ctl)).value
        .filter((child) => child.folder === undefined)
        .map((child) => fileOf(child))
        .filter(
          (file) =>
            file.kind !== "other" &&
            (words === "" || file.name.toLowerCase().includes(words))
        )
        .toSorted((a, b) =>
          (b.modifiedAt ?? "").localeCompare(a.modifiedAt ?? "")
        )
        .slice(0, Math.min(Math.max(request.maxResults, 1), 50));
    },
    async read(request, ctl) {
      const { file, kind } = await officeFile(
        request.access,
        request.fileId,
        ctl
      );
      const text = textOfOffice(
        kind,
        await content(request.access, request.fileId, ctl)
      );
      const limit = Math.max(request.maxChars, 1);
      return {
        file,
        text: text.slice(0, limit),
        truncated: text.length > limit,
      };
    },
    async appendRows(request, ctl) {
      const book = `${itemPath(request.fileId)}/workbook`;
      let tab = request.tab;
      if (tab === undefined) {
        const response = await call(`${book}/worksheets?$select=name`, ctl, {
          access: request.access,
          headers: graphJson,
        });
        tab = (await json(response, worksheetsSchema, ctl)).value[0]?.name;
        if (tab === undefined) {
          throw new PortError(
            "connector.not_found",
            "That workbook has no sheet."
          );
        }
      }
      const sheet = `${book}/worksheets/${encodeURIComponent(tab)}`;
      // Where its rows end, without its values (RLY55): a large sheet's every value only to find
      // the next row could pass the read cap, and nothing would be added.
      const usedAt = `${sheet}/usedRange(valuesOnly=true)`;
      const used = await json(
        await call(`${usedAt}?$select=rowIndex,rowCount,columnCount`, ctl, {
          access: request.access,
          headers: graphJson,
        }),
        usedRangeSchema,
        ctl
      );
      // An empty sheet's used range is its first cell, with nothing in it: that one cell's value
      // is read where the range is one cell.
      const oneCell = used.rowCount <= 1 && used.columnCount <= 1;
      const firstValue = oneCell
        ? (
            await json(
              await call(`${usedAt}?$select=values`, ctl, {
                access: request.access,
                headers: graphJson,
              }),
              usedRangeSchema,
              ctl
            )
          ).values?.[0]?.[0]
        : undefined;
      const empty = oneCell && (firstValue ?? "") === "";
      const first = empty ? 1 : used.rowIndex + used.rowCount + 1;
      const width = Math.max(1, ...request.rows.map((row) => row.length));
      const cells = request.rows.map((row) =>
        Array.from({ length: width }, (_, at) => cellOf(row[at] ?? null))
      );
      const last = first + Math.max(cells.length, 1) - 1;
      const address = `A${String(first)}:${columnName(width - 1)}${String(last)}`;
      const response = await call(`${sheet}/range(address='${address}')`, ctl, {
        access: request.access,
        method: "PATCH",
        headers: { ...graphJson, "content-type": "application/json" },
        body: JSON.stringify({
          numberFormat: cells.map((row) => row.map(({ format }) => format)),
          values: cells.map((row) => row.map(({ value }) => value)),
        }),
      });
      const done = await json(response, rangeSchema, ctl);
      return { range: done.address, rows: request.rows.length };
    },
    async appendText(request, ctl) {
      const { found, kind } = await officeFile(
        request.access,
        request.fileId,
        ctl
      );
      if (kind !== "document") {
        throw new PortError(
          "connector.unsupported",
          "Words can be added only to a Word file."
        );
      }
      const version = found.eTag;
      if (version === undefined) {
        throw new PortError(
          "connector.unreadable",
          "Microsoft did not say which version of the file this is."
        );
      }
      const bytes = wordWithText(
        await content(request.access, request.fileId, ctl),
        request.text
      );
      const response = await call(`${itemPath(request.fileId)}/content`, ctl, {
        access: request.access,
        method: "PUT",
        headers: {
          ...graphJson,
          "content-type": officeOf.document.mediaType,
          // Over the version we read and no other: a newer one of theirs stays as it is.
          "if-match": version,
        },
        body: new Blob([new Uint8Array(bytes)]),
        limit: uploadCallLimitMs,
      });
      await response.body?.cancel();
    },
    async exportFile(request, ctl) {
      const { file, kind } = await officeFile(
        request.access,
        request.fileId,
        ctl
      );
      const office = officeOf[kind];
      const bytes = await content(request.access, request.fileId, ctl);
      return {
        file,
        bytes,
        mediaType: office.mediaType,
        name: nameFor(file.name, kind),
      };
    },
  };
  return port;
}
