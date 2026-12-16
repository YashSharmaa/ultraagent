/**
 * Google Drive API v3, Sheets API v4 and Docs API v1 over REST, on the `drive.file` scope, read
 * from their references (decisions WA1 to WA4). That scope reaches only the files this app made
 * or the person opened with it, so `list` is never a look round their Drive.
 *
 * - **Making a file** is one upload of a file we made, with the Google kind named in its metadata,
 *   so Drive converts it: a workbook or a CSV into a Sheet, a Word file into a Doc, a deck into
 *   Slides (`files.create`, multipart up to 5 MB, a resumable session above it). It goes in the
 *   folder named, or in the folder this app makes in their Drive for itself under the product's
 *   name, never the root (`parents`, `supportsAllDrives`; field round 2, DFO1). Only `files.create` ever writes a
 *   file here, so nothing of theirs is written over (DFO5).
 * - **For forgetting** (field round 2, B10): a file's `parents`, a file we made moved to their bin
 *   (`trashed`, the one PATCH here, which changes no bytes), and a Sheet's range cleared.
 * - **A link they shared** is read by its id (`files.get`), which `drive.file` reaches only for a
 *   file or folder this app made or they picked for it; any other is `connector.not_found`.
 * - **A file as it is** (field round 3a, F2Y7a): a PDF, a picture, a filled form or an edited copy
 *   is the same upload with no Google kind named, so Drive keeps it byte for byte, and its read-back
 *   is the file's own bytes (`alt=media`). `files.create` always makes a new file, so a name
 *   already in the folder is never written over.
 * - **Reading** is Drive's own export for a Doc and Slides, as plain text, and a Sheet's every tab
 *   through the Sheets API's values, each as CSV (OWN64), since Drive's CSV export is the first.
 * - **Adding rows** is `spreadsheets.values.append` with `valueInputOption=RAW`, so a value that
 *   reads like a formula goes in as the words it is and never runs (WA4). **Adding words** to a
 *   Doc is one `insertText` at the end of its body.
 * - **The whole file** for the coding workspace is Drive's export in the Office format.
 *
 * Each call carries the person's own access token. Nothing read is kept here.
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
import type { RepeatSafety } from "@core/ports/pacing";
import type { ConnectorAccess } from "@core/ports/connector";
import { workFileKinds } from "@core/ports/files";
import type {
  FilesPort,
  WorkFile,
  WorkFileCell,
  WorkFileKind,
} from "@core/ports/files";

const driveApi = "https://www.googleapis.com/drive/v3";
const uploadApi = "https://www.googleapis.com/upload/drive/v3";
const sheetsApi = "https://sheets.googleapis.com/v4";
const docsApi = "https://docs.googleapis.com/v1";
const callLimitMs = 20_000;
/** Drive's limit on a multipart upload; above it a resumable session takes the bytes. */
const multipartLimit = 5 * 1024 * 1024;
/** What we put in Drive in one go at most: far above any workbook we make. */
const uploadLimit = 50 * 1024 * 1024;
/** Drive exports at most 10 MB of a Google file. */
const exportLimit = 10 * 1024 * 1024;
/**
 * One tab's values as the Sheets API answers them, read alone where every tab at once was past
 * the read cap (RLY55), sized so a tab the 10 MB export could hold never fails here (RLY60). Asked
 * with `prettyPrint=false`: Google indents its answers by default, a cell to a line, which puts
 * about 12 bytes on an empty cell. Compact, against the export's CSV, byte for byte: an empty cell
 * is `"",` against `,` (3 to 1); a cell is quoted and comma'd as CSV quotes one with a comma, a
 * quote or a line break, and a quote is `\"` in JSON against `""` in CSV (1 to 1); a row's
 * brackets are 3 bytes against CSV's line break of 2; a character Google escapes, any of < > & = '
 * and a control character, is `\u003c` against 1 byte (6 to 1); a character past ASCII is at most
 * 6 against its 2 to 4 bytes of UTF-8 (3 to 1). A cell of n escaped characters is 6n + 3 against
 * n + 1, under 6 for every n, so 6 to 1 is the worst honest ratio: six times the export's 10 MB,
 * and a megabyte for the envelope. Its text is held only while this one tab is read.
 */
const tabAnswerLimit = 6 * exportLimit + 1024 * 1024;
const fileFields = "id,name,mimeType,webViewLink,modifiedTime";
/** What is put in a Drive as it is (F2Y7a): a PDF, a picture, or an Office or CSV file kept as one. */
const rawKinds =
  /^(?:application\/pdf|image\/(?:png|jpeg|webp|gif|heic)|text\/csv|application\/vnd\.openxmlformats-officedocument\.(?:wordprocessingml\.document|spreadsheetml\.sheet|presentationml\.presentation))$/u;
const folderKind = "application/vnd.google-apps.folder";
/** Marks the folder as ours, so one they made with the same name is never taken for it. */
const appFolderMark = { key: "madeBy", value: "agent-app-folder" } as const;

const googleKinds: Readonly<Record<WorkFileKind, string>> = {
  document: "application/vnd.google-apps.document",
  spreadsheet: "application/vnd.google-apps.spreadsheet",
  presentation: "application/vnd.google-apps.presentation",
};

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

/** What Drive converts into each kind, from its `importFormats`. Anything else is refused here. */
const importsInto: Readonly<Record<WorkFileKind, readonly string[]>> = {
  spreadsheet: [
    officeOf.spreadsheet.mediaType,
    "text/csv",
    "application/vnd.oasis.opendocument.spreadsheet",
  ],
  document: [
    officeOf.document.mediaType,
    "text/plain",
    "application/vnd.oasis.opendocument.text",
  ],
  presentation: [officeOf.presentation.mediaType],
};

/** How each kind reads as words: Drive's own export of it. */
const readsAs: Readonly<Record<WorkFileKind, string>> = {
  document: "text/plain",
  spreadsheet: "text/csv",
  presentation: "text/plain",
};

const fileSchema = z.looseObject({
  id: z.string().min(1),
  name: z.string().default(""),
  mimeType: z.string().default(""),
  webViewLink: z.string().optional(),
  modifiedTime: z.string().optional(),
});

const listSchema = z.looseObject({ files: z.array(fileSchema).default([]) });
const folderSchema = z.looseObject({ id: z.string().min(1) });
const parentsSchema = z.looseObject({
  parents: z.array(z.string()).default([]),
});
const trashedSchema = z.looseObject({ trashed: z.boolean().default(false) });
const folderListSchema = z.looseObject({
  files: z.array(folderSchema).default([]),
});

/** A Sheet's tabs read at most, each by its values (OWN64). */
const mostTabs = 30;

const valueRangesSchema = z.looseObject({
  valueRanges: z
    .array(
      z.looseObject({
        values: z
          .array(z.array(z.union([z.string(), z.number(), z.boolean()])))
          .default([]),
      })
    )
    .default([]),
});

/** Rows as Drive's own CSV export writes them: a cell with a comma, a quote or a break quoted. */
function csvOf(rows: readonly (readonly (string | number | boolean)[])[]) {
  return rows
    .map((row) =>
      row
        .map((value) => {
          const cell = String(value);
          return /[",\r\n]/u.test(cell)
            ? `"${cell.replaceAll('"', '""')}"`
            : cell;
        })
        .join(",")
    )
    .join("\r\n");
}

const sheetsSchema = z.looseObject({
  sheets: z
    .array(
      z.looseObject({
        properties: z.looseObject({ title: z.string() }).optional(),
      })
    )
    .default([]),
});

const appendSchema = z.looseObject({
  updates: z
    .looseObject({
      updatedRange: z.string().default(""),
      updatedRows: z.number().int().nonnegative().default(0),
    })
    .default({ updatedRange: "", updatedRows: 0 }),
});

const errorSchema = z.looseObject({
  error: z
    .looseObject({
      status: z.string().optional(),
      errors: z
        .array(z.looseObject({ reason: z.string().optional() }))
        .default([]),
    })
    .optional(),
});

/** `drive.file` cannot reach a file this app neither made nor had opened with it. */
const unreachableReasons: ReadonlySet<string> = new Set([
  "appNotAuthorizedToFile",
  "fileNotDownloadable",
  "notFound",
]);

/**
 * What a status means. A 429, a 403 that names a rate or a quota, and a 5xx carry Google's reason
 * as a closed code and its named wait (`vendorLimitError`, GRL3); the body's reasons are read only
 * as codes, for a file this connection cannot reach.
 */
async function errorOf(response: Response, now: number) {
  const { status } = response;
  const failure = await vendorFailureOf(response.clone(), now);
  const body: unknown = await response.json().catch(() => undefined);
  const reasons = (errorSchema.safeParse(body).data?.error?.errors ?? []).map(
    ({ reason }) => reason ?? ""
  );
  if (status === 401) {
    return new PortError(
      "connector.unauthorized",
      "The access token was refused."
    );
  }
  // Drive names a rate on a 403 as Gmail does (`userRateLimitExceeded`, `rateLimitExceeded`).
  const limit = vendorLimitError(failure, "Google");
  if (limit) return limit;
  if (
    status === 404 ||
    reasons.some((reason) => unreachableReasons.has(reason))
  ) {
    return new PortError(
      "connector.not_found",
      "No file by that id that this connection can reach."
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
  return new PortError(
    "connector.status",
    `Google answered ${String(status)}.`
  );
}

function kindOf(mimeType: string): WorkFile["kind"] {
  const found = workFileKinds.find((kind) => googleKinds[kind] === mimeType);
  return found ?? "other";
}

function fileOf(file: z.infer<typeof fileSchema>): WorkFile {
  return {
    id: file.id,
    kind: kindOf(file.mimeType),
    name: file.name,
    url: file.webViewLink,
    modifiedAt: file.modifiedTime,
  };
}

/** A Drive search term's quotes and backslashes, escaped as its query language asks. */
function quoted(text: string) {
  return `'${text.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
}

/** A sheet's name in A1 notation: always quoted, a quote doubled. */
function tabRange(tab: string) {
  return `'${tab.replaceAll("'", "''")}'`;
}

/**
 * A cell as Sheets takes it with RAW input: a number stays a number, a boolean a boolean, and
 * every word goes in as written, a leading `=` included, which RAW never evaluates.
 */
function cellOf(cell: WorkFileCell) {
  if (cell === null) return "";
  return cell;
}

/** An answer past what one read takes (RLY9): the call fails, and nothing of it is kept. */
const tooLargeAnswer = {
  code: "connector.too_large",
  message: "Google's answer was more than one read takes.",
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
      "Google's answer did not parse."
    );
  }
  return parsed.data;
}

/** Bytes, read no further than `limit`. Past it, the call says so rather than run on. */
async function bytesOf(
  response: Response,
  limit: number,
  noteBytes: ((bytes: number) => void) | undefined
) {
  return readAllBytes(
    response,
    limit,
    {
      code: "connector.too_large",
      message: "That file is too large.",
    },
    noteBytes
  );
}

export function createGoogleDrivePort(deps: AdapterDeps): FilesPort {
  // Every JSON answer, read whole or not at all (RLY9).
  const answerCap = answerCapOf(deps.vendorCalls);
  const json = <T>(response: Response, schema: z.ZodType<T>, ctl: Ctl) =>
    jsonOf(response, schema, answerCap, ctl.noteAnswerBytes);
  const signalOf = (ctl: Ctl) =>
    AbortSignal.any([ctl.signal, AbortSignal.timeout(callLimitMs)]);

  /**
   * One request, tried again as `safety` allows (GRL2): a read by default, and anything else only
   * after a limit Google answered before doing anything, unless the caller says it lands once
   * however often it runs (a trash, a range cleared). A folder made twice, a file uploaded twice
   * or a row appended twice would be there twice.
   */
  async function send(
    access: ConnectorAccess,
    url: string,
    ctl: Ctl,
    init: {
      readonly method?: string;
      readonly headers?: Readonly<Record<string, string>>;
      readonly body?: BodyInit;
      readonly safety?: RepeatSafety;
    } = {}
  ) {
    return withVendorRetries(() => sendOnce(access, url, ctl, init), {
      ctl,
      now: deps.now,
      safety:
        init.safety ??
        ((init.method ?? "GET") === "GET" ? "safe" : "refused_only"),
      policy: deps.vendorCalls,
    });
  }

  async function sendOnce(
    access: ConnectorAccess,
    url: string,
    ctl: Ctl,
    init: {
      readonly method?: string;
      readonly headers?: Readonly<Record<string, string>>;
      readonly body?: BodyInit;
    }
  ) {
    const response = await deps
      .fetch(url, {
        method: init.method ?? "GET",
        headers: {
          authorization: `Bearer ${access.accessToken}`,
          ...init.headers,
        },
        body: init.body,
        signal: signalOf(ctl),
      })
      .catch((cause: unknown) => {
        throw new PortError("connector.unreachable", "Google did not answer.", {
          cause,
          retryable: true,
        });
      });
    if (!response.ok) throw await errorOf(response, deps.now());
    return response;
  }

  async function metadata(access: ConnectorAccess, fileId: string, ctl: Ctl) {
    const response = await send(
      access,
      `${driveApi}/files/${encodeURIComponent(fileId)}?fields=${fileFields}&supportsAllDrives=true`,
      ctl,
      { headers: { accept: "application/json" } }
    );
    return fileOf(await json(response, fileSchema, ctl));
  }

  async function exported(
    access: ConnectorAccess,
    file: WorkFile,
    mediaType: string,
    ctl: Ctl
  ) {
    const response = await send(
      access,
      `${driveApi}/files/${encodeURIComponent(file.id)}/export?mimeType=${encodeURIComponent(mediaType)}`,
      ctl
    );
    return bytesOf(response, exportLimit, ctl.noteAnswerBytes);
  }

  /**
   * A Sheet's every tab, by the Sheets API's values (OWN64): Drive's CSV export gives the first tab
   * alone, so targets on one tab and actuals on another were never read whole. One tab reads as the
   * export did; several each open with a line of their name. `drive.file` reaches a picked Sheet.
   */
  async function everyTab(access: ConnectorAccess, file: WorkFile, ctl: Ctl) {
    const id = encodeURIComponent(file.id);
    const listed = await send(
      access,
      `${sheetsApi}/spreadsheets/${id}?fields=sheets.properties.title`,
      ctl,
      { headers: { accept: "application/json" } }
    );
    const titles = (await json(listed, sheetsSchema, ctl)).sheets
      .flatMap(({ properties }) =>
        properties === undefined ? [] : [properties.title]
      )
      .slice(0, mostTabs);
    if (titles.length === 0) return "";
    const rangesOf = async (wanted: readonly string[], maxBytes: number) => {
      const query = new URLSearchParams({
        majorDimension: "ROWS",
        valueRenderOption: "FORMATTED_VALUE",
        // No indents, a cell to a line, on an answer sized against the export (RLY60).
        prettyPrint: "false",
      });
      for (const title of wanted) query.append("ranges", tabRange(title));
      const response = await send(
        access,
        `${sheetsApi}/spreadsheets/${id}/values:batchGet?${query.toString()}`,
        ctl,
        { headers: { accept: "application/json" } }
      );
      return (
        await jsonOf(response, valueRangesSchema, maxBytes, ctl.noteAnswerBytes)
      ).valueRanges;
    };
    let csvs: string[];
    try {
      const ranges = await rangesOf(titles, answerCap);
      csvs = titles.map((_title, at) => csvOf(ranges[at]?.values ?? []));
    } catch (cause) {
      if (!(cause instanceof AnswerTooLargeError)) throw cause;
      // Every tab at once was past the read cap (RLY55): one tab at a time, each made text before
      // the next is read, so one tab's answer is held at once and none is left out.
      csvs = [];
      /* oxlint-disable eslint/no-await-in-loop -- One tab's answer held at a time. */
      for (const title of titles) {
        const [range] = await rangesOf([title], tabAnswerLimit);
        csvs.push(csvOf(range?.values ?? []));
      }
      /* oxlint-enable eslint/no-await-in-loop */
    }
    const tabs = titles.map((title, at) => ({ title, csv: csvs[at] ?? "" }));
    if (tabs.length === 1) return tabs[0]?.csv ?? "";
    return tabs
      .map(({ title, csv }) => `# ${title}\r\n${csv}`)
      .join("\r\n\r\n");
  }

  /**
   * Our own folder in their Drive: the one this app made before, found by its mark, or made now.
   * `drive.file` lists only what this app made, so a folder of theirs is never found here.
   */
  async function appFolder(access: ConnectorAccess, name: string, ctl: Ctl) {
    const params = new URLSearchParams({
      q: [
        `mimeType = ${quoted(folderKind)}`,
        "trashed = false",
        `appProperties has { key=${quoted(appFolderMark.key)} and value=${quoted(appFolderMark.value)} }`,
      ].join(" and "),
      pageSize: "1",
      fields: "files(id)",
      spaces: "drive",
    });
    const found = await send(
      access,
      `${driveApi}/files?${params.toString()}`,
      ctl,
      {
        headers: { accept: "application/json" },
      }
    );
    const [held] = (await json(found, folderListSchema, ctl)).files;
    if (held !== undefined) return held.id;
    const made = await send(
      access,
      `${driveApi}/files?fields=id&supportsAllDrives=true`,
      ctl,
      {
        method: "POST",
        headers: {
          accept: "application/json",
          "content-type": "application/json; charset=UTF-8",
        },
        body: JSON.stringify({
          name: name.slice(0, 100) || "Files",
          mimeType: folderKind,
          appProperties: { [appFolderMark.key]: appFolderMark.value },
        }),
      }
    );
    return (await json(made, folderSchema, ctl)).id;
  }

  async function upload(
    access: ConnectorAccess,
    name: string,
    /** The Google kind it becomes, or none: kept exactly as it is. */
    kind: WorkFileKind | undefined,
    source: { readonly bytes: Uint8Array; readonly mediaType: string },
    parent: string,
    ctl: Ctl
  ) {
    // No Google kind named, and Drive keeps the file as it is.
    const meta = JSON.stringify(
      kind === undefined
        ? { name, parents: [parent] }
        : { name, mimeType: googleKinds[kind], parents: [parent] }
    );
    if (source.bytes.byteLength <= multipartLimit) {
      const boundary = `drive-${crypto.randomUUID()}`;
      const encoder = new TextEncoder();
      const body = new Blob([
        encoder.encode(
          `--${boundary}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\ncontent-type: ${source.mediaType}\r\n\r\n`
        ),
        new Uint8Array(source.bytes),
        encoder.encode(`\r\n--${boundary}--\r\n`),
      ]);
      const response = await send(
        access,
        `${uploadApi}/files?uploadType=multipart&supportsAllDrives=true&fields=${fileFields}`,
        ctl,
        {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": `multipart/related; boundary=${boundary}`,
          },
          body,
        }
      );
      return fileOf(await json(response, fileSchema, ctl));
    }
    // A resumable session: its address comes back in `Location`, and the bytes go there in one PUT.
    const session = await send(
      access,
      `${uploadApi}/files?uploadType=resumable&supportsAllDrives=true&fields=${fileFields}`,
      ctl,
      {
        method: "POST",
        headers: {
          "content-type": "application/json; charset=UTF-8",
          "x-upload-content-type": source.mediaType,
          "x-upload-content-length": String(source.bytes.byteLength),
        },
        body: meta,
      }
    );
    await session.body?.cancel();
    const location = session.headers.get("location");
    if (location === null || !location.startsWith(`${uploadApi}/`)) {
      throw new PortError(
        "connector.unreadable",
        "Google's upload session did not say where to send the file."
      );
    }
    const response = await send(access, location, ctl, {
      method: "PUT",
      headers: {
        accept: "application/json",
        "content-type": source.mediaType,
      },
      body: new Blob([new Uint8Array(source.bytes)]),
    });
    return fileOf(await json(response, fileSchema, ctl));
  }

  return {
    async create(request, ctl) {
      const { kind, source } = request;
      const mediaType = source.mediaType.split(";")[0]?.trim().toLowerCase();
      if (mediaType === undefined || !importsInto[kind].includes(mediaType)) {
        throw new PortError(
          "connector.unsupported",
          `Google cannot make a ${kind} from that kind of file.`
        );
      }
      if (source.bytes.byteLength > uploadLimit) {
        throw new PortError("connector.too_large", "That file is too large.");
      }
      const parent =
        request.folder.kind === "folder"
          ? request.folder.id
          : await appFolder(request.access, request.folder.name, ctl);
      return upload(
        request.access,
        request.name.slice(0, 200) || "Untitled",
        kind,
        { bytes: source.bytes, mediaType },
        parent,
        ctl
      );
    },
    async putAsIs(request, ctl) {
      const { source } = request;
      const mediaType =
        source.mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
      if (!rawKinds.test(mediaType)) {
        throw new PortError(
          "connector.unsupported",
          "That kind of file is not put in a Drive as it is here."
        );
      }
      if (source.bytes.byteLength > uploadLimit) {
        throw new PortError("connector.too_large", "That file is too large.");
      }
      const parent =
        request.folder.kind === "folder"
          ? request.folder.id
          : await appFolder(request.access, request.folder.name, ctl);
      return upload(
        request.access,
        request.name.slice(0, 200) || "Untitled",
        undefined,
        { bytes: source.bytes, mediaType },
        parent,
        ctl
      );
    },
    async bytesOf(request, ctl) {
      const file = await metadata(request.access, request.fileId, ctl);
      const response = await send(
        request.access,
        `${driveApi}/files/${encodeURIComponent(request.fileId)}?alt=media&supportsAllDrives=true`,
        ctl
      );
      return {
        file,
        bytes: await bytesOf(
          response,
          Math.min(request.maxBytes, uploadLimit),
          ctl.noteAnswerBytes
        ),
      };
    },
    async locate(request, ctl) {
      if (request.fileId === undefined) {
        throw new PortError(
          "connector.unsupported",
          "That is not a Google Drive link."
        );
      }
      const response = await send(
        request.access,
        `${driveApi}/files/${encodeURIComponent(request.fileId)}?fields=${fileFields}&supportsAllDrives=true`,
        ctl,
        { headers: { accept: "application/json" } }
      );
      const found = await json(response, fileSchema, ctl);
      return {
        file: fileOf(found),
        folder:
          found.mimeType === folderKind
            ? { kind: "folder", id: found.id }
            : undefined,
      };
    },
    async parentsOf(request, ctl) {
      const response = await send(
        request.access,
        `${driveApi}/files/${encodeURIComponent(request.fileId)}?fields=parents&supportsAllDrives=true`,
        ctl,
        { headers: { accept: "application/json" } }
      );
      return (await json(response, parentsSchema, ctl)).parents;
    },
    // Only the bin flag changes: the file's bytes and words stay as they were, and they can take
    // it back from their bin.
    async trash(request, ctl) {
      const response = await send(
        request.access,
        `${driveApi}/files/${encodeURIComponent(request.fileId)}?fields=trashed&supportsAllDrives=true`,
        ctl,
        {
          method: "PATCH",
          headers: {
            accept: "application/json",
            "content-type": "application/json; charset=UTF-8",
          },
          body: JSON.stringify({ trashed: true }),
          // In the bin twice is in the bin once.
          safety: "safe",
        }
      );
      return { trashed: (await json(response, trashedSchema, ctl)).trashed };
    },
    async clearRange(request, ctl) {
      const response = await send(
        request.access,
        `${sheetsApi}/spreadsheets/${encodeURIComponent(request.fileId)}/values/${encodeURIComponent(request.range)}:clear`,
        ctl,
        {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
          },
          body: "{}",
          // A range cleared twice is cleared once.
          safety: "safe",
        }
      );
      await response.body?.cancel();
    },
    async list(request, ctl) {
      const kinds = Object.values(googleKinds)
        .map((mimeType) => `mimeType = ${quoted(mimeType)}`)
        .join(" or ");
      const words = request.text.trim();
      const query = [
        "trashed = false",
        `(${kinds})`,
        ...(words === ""
          ? []
          : [`name contains ${quoted(words.slice(0, 100))}`]),
      ].join(" and ");
      const params = new URLSearchParams({
        q: query,
        orderBy: "modifiedTime desc",
        pageSize: String(Math.min(Math.max(request.maxResults, 1), 50)),
        fields: `files(${fileFields})`,
        spaces: "drive",
      });
      const response = await send(
        request.access,
        `${driveApi}/files?${params.toString()}`,
        ctl,
        { headers: { accept: "application/json" } }
      );
      return (await json(response, listSchema, ctl)).files.map(fileOf);
    },
    async read(request, ctl) {
      const file = await metadata(request.access, request.fileId, ctl);
      if (file.kind === "other") {
        throw new PortError(
          "connector.unsupported",
          "Only a Doc, a Sheet or Slides can be read here."
        );
      }
      const text =
        file.kind === "spreadsheet"
          ? await everyTab(request.access, file, ctl)
          : new TextDecoder().decode(
              await exported(request.access, file, readsAs[file.kind], ctl)
            );
      const limit = Math.max(request.maxChars, 1);
      return {
        file,
        text: text.slice(0, limit),
        truncated: text.length > limit,
      };
    },
    async appendRows(request, ctl) {
      const id = encodeURIComponent(request.fileId);
      let tab = request.tab;
      if (tab === undefined) {
        const response = await send(
          request.access,
          `${sheetsApi}/spreadsheets/${id}?fields=sheets.properties.title`,
          ctl,
          { headers: { accept: "application/json" } }
        );
        tab = (await json(response, sheetsSchema, ctl)).sheets[0]?.properties
          ?.title;
        if (tab === undefined) {
          throw new PortError(
            "connector.not_found",
            "That spreadsheet has no tab."
          );
        }
      }
      const range = encodeURIComponent(tabRange(tab));
      const response = await send(
        request.access,
        `${sheetsApi}/spreadsheets/${id}/values/${range}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`,
        ctl,
        {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            majorDimension: "ROWS",
            values: request.rows.map((row) => row.map(cellOf)),
          }),
        }
      );
      const done = await json(response, appendSchema, ctl);
      return {
        range: done.updates.updatedRange,
        rows: done.updates.updatedRows,
      };
    },
    async appendText(request, ctl) {
      const response = await send(
        request.access,
        `${docsApi}/documents/${encodeURIComponent(request.fileId)}:batchUpdate`,
        ctl,
        {
          method: "POST",
          headers: {
            accept: "application/json",
            "content-type": "application/json",
          },
          body: JSON.stringify({
            requests: [
              {
                insertText: {
                  endOfSegmentLocation: { segmentId: "" },
                  text: `\n${request.text}`,
                },
              },
            ],
          }),
        }
      );
      await response.body?.cancel();
    },
    async exportFile(request, ctl) {
      const file = await metadata(request.access, request.fileId, ctl);
      if (file.kind === "other") {
        throw new PortError(
          "connector.unsupported",
          "Only a Doc, a Sheet or Slides can be brought over here."
        );
      }
      const office = officeOf[file.kind];
      const bytes = await exported(request.access, file, office.mediaType, ctl);
      const base =
        file.name.replace(/\.(?:docx|xlsx|pptx|csv)$/iu, "") || "file";
      return {
        file,
        bytes,
        mediaType: office.mediaType,
        name: `${base}.${office.extension}`,
      };
    },
  };
}
