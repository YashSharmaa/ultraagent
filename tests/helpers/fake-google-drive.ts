/**
 * Google Drive v3, Sheets v4 and Docs v1 in their own wire format, in memory, so the real adapter
 * parses real bytes (wave 9, 9E). Drive under `drive.file`: a file this app made, or one marked as
 * opened with it, is reachable, and any other answers `appNotAuthorizedToFile` as Drive does.
 *
 * - `files.create` by a multipart upload, or a resumable session's `Location` and one PUT, with
 *   the upload converted as Drive converts it: CSV and a workbook's sheets into a Sheet's tabs (a
 *   workbook read with the same ZIP reader our media adapter uses), a Word file or plain text into
 *   a Doc's words, a deck's slides into Slides.
 * - `files.list` with `name contains`, `files.get` and `files.export` (CSV of a Sheet's first tab,
 *   plain text of a Doc or Slides; an Office export is the bytes the file was made from).
 * - `spreadsheets.get` for the tab names and `values.append`, which records its
 *   `valueInputOption` so a test can hold the adapter to RAW; `documents.batchUpdate`'s
 *   `insertText` at the end of the body.
 *
 * A token is accepted when `accepts` says so, and one without `drive.file` gets Google's 403
 * `insufficientPermissions`. Nothing here reaches Google. Shapes from the three APIs' references
 * (retrieved 2026-11-11).
 */
import { z } from "zod";
import {
  InflationBudget,
  readZipDirectory,
  readZipEntry,
} from "@adapters/media/local-media/zip";

const metadataSchema = z.looseObject({
  name: z.string().default("Untitled"),
  mimeType: z.string().default(""),
  parents: z.array(z.string()).optional(),
  appProperties: z.record(z.string(), z.string()).optional(),
});
const appendBodySchema = z.looseObject({
  values: z
    .array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])))
    .default([]),
});
const batchSchema = z.looseObject({
  requests: z
    .array(
      z.looseObject({
        insertText: z
          .looseObject({
            text: z.string().default(""),
            endOfSegmentLocation: z.looseObject({}).optional(),
          })
          .optional(),
      })
    )
    .default([]),
});

const sheetKind = "application/vnd.google-apps.spreadsheet";
const docKind = "application/vnd.google-apps.document";
const slidesKind = "application/vnd.google-apps.presentation";
const folderKind = "application/vnd.google-apps.folder";
const xlsx =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const docx =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const pptx =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";

export interface FakeDriveFile {
  readonly id: string;
  name: string;
  readonly mimeType: string;
  modifiedTime: string;
  /** Made by this app, or opened with it: what `drive.file` reaches. */
  readonly reachable: boolean;
  readonly tabs: { title: string; rows: string[][] }[];
  text: string;
  readonly slides: string[];
  /** What it was made from, handed back by an Office export. */
  readonly source?: { readonly bytes: Uint8Array; readonly mediaType: string };
  /** Where it is: the folders it sits in, `root` for My Drive's top (field round 2). */
  readonly parents: readonly string[];
  /** The query string the upload came with, so a test can hold the adapter to `supportsAllDrives`. */
  readonly uploadedWith?: string;
  readonly appProperties?: Readonly<Record<string, string>>;
  /** In their bin, as `files.update` with `trashed: true` leaves it: still theirs to take back. */
  trashed?: boolean;
}

export interface FakeDriveSeed {
  readonly id: string;
  readonly name: string;
  readonly kind: "spreadsheet" | "document" | "presentation" | "folder";
  readonly reachable?: boolean;
  readonly tabs?: readonly { title: string; rows: string[][] }[];
  readonly text?: string;
  readonly slides?: readonly string[];
}

export interface FakeDriveAppend {
  readonly fileId: string;
  readonly range: string;
  readonly valueInputOption: string | null;
  readonly values: readonly (readonly unknown[])[];
}

function google(status: number, reason: string, message: string) {
  return Response.json(
    {
      error: {
        code: status,
        message,
        errors: [{ domain: "global", reason, message }],
        status:
          status === 404
            ? "NOT_FOUND"
            : status === 403
              ? "PERMISSION_DENIED"
              : status === 401
                ? "UNAUTHENTICATED"
                : "INVALID_ARGUMENT",
      },
    },
    { status }
  );
}

function decoded(text: string) {
  return text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
}

function csvOf(rows: readonly (readonly string[])[]) {
  return rows
    .map((row) =>
      row
        .map((cell) =>
          /[",\n]/u.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell
        )
        .join(",")
    )
    .join("\r\n");
}

function rowsOfCsv(text: string) {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? "";
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') quoted = false;
      else cell += char;
    } else if (char === '"') quoted = true;
    else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += char;
  }
  if (cell !== "" || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

async function zipTexts(bytes: Uint8Array, pattern: RegExp) {
  const entries = readZipDirectory(bytes).filter((entry) =>
    pattern.test(entry.name)
  );
  const budget = new InflationBudget(64 * 1024 * 1024);
  const read: { name: string; text: string }[] = [];
  for (const entry of entries) {
    // oxlint-disable-next-line eslint/no-await-in-loop -- One shared budget, read in order.
    const buffer = await readZipEntry(bytes, entry, budget);
    read.push({ name: entry.name, text: buffer.toString("utf8") });
  }
  return read;
}

function columnOf(reference: string) {
  const letters = /^[A-Z]+/u.exec(reference)?.[0] ?? "A";
  let column = 0;
  for (const letter of letters)
    column = column * 26 + letter.charCodeAt(0) - 64;
  return column - 1;
}

/** A workbook's sheets, by the shared strings and each sheet's cells, as Drive's import reads it. */
async function tabsOfWorkbook(bytes: Uint8Array) {
  const parts = await zipTexts(
    bytes,
    /^xl\/(?:sharedStrings|workbook|worksheets\/sheet\d+)\.xml$/u
  );
  const textOf = (name: string) =>
    parts.find((part) => part.name === name)?.text ?? "";
  const shared = [
    ...textOf("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/gu),
  ].map(([, inner]) =>
    decoded(
      [...(inner ?? "").matchAll(/<t[^>]*>([\s\S]*?)<\/t>/gu)]
        .map(([, text]) => text ?? "")
        .join("")
    )
  );
  const names = [
    ...textOf("xl/workbook.xml").matchAll(/<sheet\b[^>]*\bname="([^"]*)"/gu),
  ].map(([, name]) => decoded(name ?? ""));
  return names.map((title, index) => {
    const xml = textOf(`xl/worksheets/sheet${String(index + 1)}.xml`);
    const rows = [...xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/gu)].map(
      ([, inner]) => {
        const row: string[] = [];
        for (const [, attributes, body] of (inner ?? "").matchAll(
          /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/gu
        )) {
          const reference =
            /\br="([A-Z]+)\d+"/u.exec(attributes ?? "")?.[1] ?? "A";
          const type = /\bt="([a-zA-Z]+)"/u.exec(attributes ?? "")?.[1];
          const value = /<v>([\s\S]*?)<\/v>/u.exec(body ?? "")?.[1];
          const inline = [...(body ?? "").matchAll(/<t[^>]*>([\s\S]*?)<\/t>/gu)]
            .map(([, text]) => text ?? "")
            .join("");
          const shown =
            type === "s"
              ? (shared[Number(value)] ?? "")
              : type === "inlineStr"
                ? decoded(inline)
                : decoded(value ?? "");
          const column = columnOf(reference);
          while (row.length < column) row.push("");
          row[column] = shown;
        }
        return row;
      }
    );
    return { title, rows };
  });
}

async function textOfWord(bytes: Uint8Array) {
  const [document] = await zipTexts(bytes, /^word\/document\.xml$/u);
  return [...(document?.text ?? "").matchAll(/<w:p\b[\s\S]*?<\/w:p>/gu)]
    .map(([paragraph]) =>
      decoded(
        [...paragraph.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/gu)]
          .map(([, text]) => text ?? "")
          .join("")
      )
    )
    .join("\n");
}

async function slidesOfDeck(bytes: Uint8Array) {
  const slides = await zipTexts(bytes, /^ppt\/slides\/slide\d+\.xml$/u);
  return slides
    .toSorted(
      (a, b) =>
        Number(/(\d+)\.xml$/u.exec(a.name)?.[1]) -
        Number(/(\d+)\.xml$/u.exec(b.name)?.[1])
    )
    .map(({ text }) =>
      [...text.matchAll(/<a:p\b[\s\S]*?<\/a:p>/gu)]
        .map(([paragraph]) =>
          decoded(
            [...paragraph.matchAll(/<a:t>([\s\S]*?)<\/a:t>/gu)]
              .map(([, run]) => run ?? "")
              .join("")
          )
        )
        .filter((line) => line !== "")
        .join("\n")
    );
}

function linkOf(file: Pick<FakeDriveFile, "id" | "mimeType">) {
  if (file.mimeType === folderKind) {
    return `https://drive.google.com/drive/folders/${file.id}`;
  }
  // A file kept as it is (a PDF, a picture) opens in Drive's own viewer.
  if (!file.mimeType.startsWith("application/vnd.google-apps.")) {
    return `https://drive.google.com/file/d/${file.id}/view?usp=drivesdk`;
  }
  const kind =
    file.mimeType === sheetKind
      ? "spreadsheets"
      : file.mimeType === slidesKind
        ? "presentation"
        : "document";
  return `https://docs.google.com/${kind}/d/${file.id}/edit?usp=drivesdk`;
}

function resource(file: FakeDriveFile) {
  return {
    kind: "drive#file",
    id: file.id,
    name: file.name,
    mimeType: file.mimeType,
    webViewLink: linkOf(file),
    modifiedTime: file.modifiedTime,
    parents: file.parents,
  };
}

function bytesIndexOf(haystack: Uint8Array, needle: Uint8Array, from: number) {
  outer: for (let at = from; at <= haystack.length - needle.length; at += 1) {
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (haystack[at + offset] !== needle[offset]) continue outer;
    }
    return at;
  }
  return -1;
}

/** The parts of a multipart/related body, each with its headers and its bytes. */
function partsOf(body: Uint8Array, boundary: string) {
  const encoder = new TextEncoder();
  const marker = encoder.encode(`--${boundary}`);
  const parts: { headers: Record<string, string>; bytes: Uint8Array }[] = [];
  let at = bytesIndexOf(body, marker, 0);
  while (at !== -1) {
    const start = at + marker.length;
    if (body[start] === 45 && body[start + 1] === 45) break;
    const next = bytesIndexOf(body, marker, start);
    if (next === -1) break;
    const part = body.subarray(start + 2, next - 2);
    const split = bytesIndexOf(part, encoder.encode("\r\n\r\n"), 0);
    const head = new TextDecoder().decode(part.subarray(0, split));
    const headers = Object.fromEntries(
      head
        .split("\r\n")
        .filter((line) => line.includes(":"))
        .map((line) => {
          const colon = line.indexOf(":");
          return [
            line.slice(0, colon).trim().toLowerCase(),
            line.slice(colon + 1).trim(),
          ];
        })
    );
    parts.push({ headers, bytes: part.subarray(split + 4) });
    at = next;
  }
  return parts;
}

export class FakeGoogleDrive {
  readonly hits: string[] = [];
  readonly appends: FakeDriveAppend[] = [];
  /** Each `values:clear`, as the range it named. */
  readonly clears: { readonly fileId: string; readonly range: string }[] = [];
  readonly files = new Map<string, FakeDriveFile>();
  readonly #accepts: (token: string) => boolean;
  readonly #withoutScope: (token: string) => boolean;
  readonly #sessions = new Map<
    string,
    {
      name: string;
      mimeType: string;
      source: string;
      parents: readonly string[] | undefined;
      query: string;
    }
  >();
  #next = 1;
  #clock = Date.parse("2026-11-11T09:00:00Z");

  constructor(options: {
    readonly accepts: (token: string) => boolean;
    /** A token Google knows but that was not granted `drive.file`. */
    readonly withoutScope?: (token: string) => boolean;
    readonly seed?: readonly FakeDriveSeed[];
    /** Where its ids start: a harness that keeps a run's files across restarts starts each past the last. */
    readonly firstId?: number;
  }) {
    this.#accepts = options.accepts;
    this.#next = options.firstId ?? 1;
    this.#withoutScope = options.withoutScope ?? (() => false);
    for (const seed of options.seed ?? []) {
      this.files.set(seed.id, {
        id: seed.id,
        name: seed.name,
        mimeType:
          seed.kind === "spreadsheet"
            ? sheetKind
            : seed.kind === "presentation"
              ? slidesKind
              : seed.kind === "folder"
                ? folderKind
                : docKind,
        parents: ["root"],
        modifiedTime: new Date(this.#clock).toISOString(),
        reachable: seed.reachable ?? true,
        tabs: (seed.tabs ?? []).map((tab) => ({
          title: tab.title,
          rows: tab.rows.map((row) => [...row]),
        })),
        text: seed.text ?? "",
        slides: [...(seed.slides ?? [])],
      });
    }
  }

  #now() {
    this.#clock += 60_000;
    return new Date(this.#clock).toISOString();
  }

  /** A folder's parents as Drive takes them: one it can reach, or My Drive's top when none. */
  #parentsOf(parents: readonly string[] | undefined) {
    const named = parents ?? [];
    for (const parent of named) {
      const folder = this.files.get(parent);
      if (folder?.mimeType !== folderKind || !folder.reachable)
        return undefined;
    }
    return named.length === 0 ? ["root"] : [...named];
  }

  async #made(
    name: string,
    mimeType: string,
    source: { bytes: Uint8Array; mediaType: string },
    where: { parents: readonly string[] | undefined; query: string }
  ): Promise<FakeDriveFile | Response> {
    const media = source.mediaType.split(";")[0]?.trim() ?? "";
    const parents = this.#parentsOf(where.parents);
    if (parents === undefined) {
      return google(404, "notFound", "File not found: parent.");
    }
    const id = `1FakeDrive${String(this.#next).padStart(6, "0")}xYz`;
    this.#next += 1;
    // No Google kind named: Drive keeps the file as it is, under the type it was sent as.
    const kept = mimeType === "";
    const file: FakeDriveFile = {
      id,
      name,
      mimeType: kept ? media || "application/octet-stream" : mimeType,
      modifiedTime: this.#now(),
      reachable: true,
      tabs: [],
      text: "",
      slides: [],
      source: { bytes: source.bytes.slice(), mediaType: media },
      parents,
      uploadedWith: where.query,
    };
    try {
      if (kept) {
        // Nothing to convert: its bytes are what `alt=media` hands back.
      } else if (mimeType === sheetKind && media === "text/csv") {
        file.tabs.push({
          title: "Sheet1",
          rows: rowsOfCsv(new TextDecoder().decode(source.bytes)),
        });
      } else if (mimeType === sheetKind && media === xlsx) {
        file.tabs.push(...(await tabsOfWorkbook(source.bytes)));
      } else if (mimeType === docKind && media === "text/plain") {
        file.text = new TextDecoder().decode(source.bytes);
      } else if (mimeType === docKind && media === docx) {
        file.text = await textOfWord(source.bytes);
      } else if (mimeType === slidesKind && media === pptx) {
        file.slides.push(...(await slidesOfDeck(source.bytes)));
      } else {
        return google(400, "badContent", "Unsupported conversion.");
      }
    } catch {
      return google(400, "badContent", "The file could not be converted.");
    }
    this.files.set(id, file);
    return file;
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    this.hits.push(`${method} ${url.host}${url.pathname}`);
    const token = (request.headers.get("authorization") ?? "").replace(
      /^Bearer /u,
      ""
    );
    if (!this.#accepts(token)) {
      return google(401, "authError", "Invalid Credentials");
    }
    if (this.#withoutScope(token)) {
      return google(
        403,
        "insufficientPermissions",
        "Request had insufficient authentication scopes."
      );
    }
    const path = url.pathname;
    const reach = (id: string) => {
      const file = this.files.get(decodeURIComponent(id));
      if (file === undefined) {
        return google(404, "notFound", `File not found: ${id}.`);
      }
      if (!file.reachable) {
        return google(
          403,
          "appNotAuthorizedToFile",
          "The user has not granted the app access to the file."
        );
      }
      return file;
    };

    if (
      url.host === "www.googleapis.com" &&
      path === "/upload/drive/v3/files"
    ) {
      const type = url.searchParams.get("uploadType");
      if (method === "POST" && type === "multipart") {
        const boundary =
          /boundary=([^;]+)/u.exec(
            request.headers.get("content-type") ?? ""
          )?.[1] ?? "";
        const parts = partsOf(
          new Uint8Array(await request.arrayBuffer()),
          boundary
        );
        const [meta, media] = parts;
        if (meta === undefined || media === undefined) {
          return google(400, "badRequest", "Expected two parts.");
        }
        const metadata = metadataSchema.parse(
          JSON.parse(new TextDecoder().decode(meta.bytes))
        );
        const made = await this.#made(
          metadata.name,
          metadata.mimeType,
          {
            bytes: media.bytes,
            mediaType: media.headers["content-type"] ?? "",
          },
          { parents: metadata.parents, query: url.search }
        );
        return made instanceof Response ? made : Response.json(resource(made));
      }
      if (method === "POST" && type === "resumable") {
        const metadata = metadataSchema.parse(await request.json());
        const session = `session-${String(this.#next)}`;
        this.#next += 1;
        this.#sessions.set(session, {
          name: metadata.name,
          mimeType: metadata.mimeType,
          source: request.headers.get("x-upload-content-type") ?? "",
          parents: metadata.parents,
          query: url.search,
        });
        return new Response(null, {
          status: 200,
          headers: {
            location: `https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&upload_id=${session}`,
          },
        });
      }
      if (method === "PUT" && type === "resumable") {
        const session = this.#sessions.get(
          url.searchParams.get("upload_id") ?? ""
        );
        if (session === undefined) {
          return google(404, "notFound", "No such upload session.");
        }
        const made = await this.#made(
          session.name,
          session.mimeType,
          {
            bytes: new Uint8Array(await request.arrayBuffer()),
            mediaType: request.headers.get("content-type") ?? session.source,
          },
          { parents: session.parents, query: session.query }
        );
        return made instanceof Response ? made : Response.json(resource(made));
      }
    }

    // A metadata-only `files.create`: a folder, as Drive makes one.
    if (
      url.host === "www.googleapis.com" &&
      path === "/drive/v3/files" &&
      method === "POST"
    ) {
      const metadata = metadataSchema.parse(await request.json());
      if (metadata.mimeType !== folderKind) {
        return google(400, "badRequest", "Only a folder is faked here.");
      }
      const parents = this.#parentsOf(metadata.parents);
      if (parents === undefined) {
        return google(404, "notFound", "File not found: parent.");
      }
      const id = `1FakeFolder${String(this.#next).padStart(6, "0")}xYz`;
      this.#next += 1;
      const folder: FakeDriveFile = {
        id,
        name: metadata.name,
        mimeType: folderKind,
        modifiedTime: this.#now(),
        reachable: true,
        tabs: [],
        text: "",
        slides: [],
        parents,
        appProperties: metadata.appProperties,
      };
      this.files.set(id, folder);
      return Response.json(resource(folder));
    }

    if (
      url.host === "www.googleapis.com" &&
      path === "/drive/v3/files" &&
      method === "GET"
    ) {
      const query = url.searchParams.get("q") ?? "";
      const property =
        /appProperties has \{ key='([^']*)' and value='([^']*)' \}/u.exec(
          query
        );
      const onlyFolders = query.includes(`mimeType = '${folderKind}'`);
      const words = /name contains '((?:[^'\\]|\\.)*)'/u
        .exec(query)?.[1]
        ?.replaceAll(/\\(.)/gu, "$1")
        .toLowerCase();
      const pageSize = Number(url.searchParams.get("pageSize") ?? "100");
      const found = [...this.files.values()]
        .filter((file) => file.reachable)
        .filter((file) => file.trashed !== true)
        .filter((file) => (file.mimeType === folderKind) === onlyFolders)
        .filter(
          (file) =>
            property === null ||
            file.appProperties?.[property[1] ?? ""] === property[2]
        )
        .filter(
          (file) =>
            words === undefined || file.name.toLowerCase().includes(words)
        )
        .toSorted((a, b) => b.modifiedTime.localeCompare(a.modifiedTime))
        .slice(0, pageSize);
      return Response.json({
        kind: "drive#fileList",
        files: found.map(resource),
      });
    }

    const exportPath = /^\/drive\/v3\/files\/([^/]+)\/export$/u.exec(path);
    if (url.host === "www.googleapis.com" && exportPath && method === "GET") {
      const file = reach(exportPath[1] ?? "");
      if (file instanceof Response) return file;
      const as = url.searchParams.get("mimeType");
      if (as === "text/csv" && file.mimeType === sheetKind) {
        return new Response(csvOf(file.tabs[0]?.rows ?? []), {
          headers: { "content-type": "text/csv" },
        });
      }
      if (as === "text/plain" && file.mimeType === docKind) {
        return new Response(file.text, {
          headers: { "content-type": "text/plain" },
        });
      }
      if (as === "text/plain" && file.mimeType === slidesKind) {
        return new Response(file.slides.join("\n\n"), {
          headers: { "content-type": "text/plain" },
        });
      }
      const office =
        file.mimeType === sheetKind
          ? xlsx
          : file.mimeType === slidesKind
            ? pptx
            : docx;
      if (as === office && file.source?.mediaType === office) {
        return new Response(new Uint8Array(file.source.bytes), {
          headers: { "content-type": office },
        });
      }
      return google(
        400,
        "badRequest",
        "Export only supports Docs Editors files."
      );
    }

    const filePath = /^\/drive\/v3\/files\/([^/]+)$/u.exec(path);
    if (url.host === "www.googleapis.com" && filePath && method === "GET") {
      const file = reach(filePath[1] ?? "");
      if (file instanceof Response) return file;
      if (url.searchParams.get("alt") === "media") {
        // A Google kind has no bytes of its own to download: Drive says to export it instead.
        if (file.mimeType.startsWith("application/vnd.google-apps.")) {
          return google(403, "fileNotDownloadable", "Use Export.");
        }
        return new Response(new Uint8Array(file.source?.bytes ?? []), {
          headers: { "content-type": file.mimeType },
        });
      }
      return Response.json(resource(file));
    }
    // `files.update` with only `trashed`: the one change faked, since it is the only one made.
    if (url.host === "www.googleapis.com" && filePath && method === "PATCH") {
      const file = reach(filePath[1] ?? "");
      if (file instanceof Response) return file;
      const body = z
        .looseObject({ trashed: z.boolean().optional() })
        .parse(await request.json());
      if (body.trashed === undefined || Object.keys(body).length !== 1) {
        return google(400, "badRequest", "Only the bin flag is faked.");
      }
      file.trashed = body.trashed;
      file.modifiedTime = this.#now();
      return Response.json({ ...resource(file), trashed: file.trashed });
    }

    const clearPath = /^\/v4\/spreadsheets\/([^/]+)\/values\/(.+):clear$/u.exec(
      path
    );
    if (
      url.host === "sheets.googleapis.com" &&
      clearPath &&
      method === "POST"
    ) {
      const file = reach(clearPath[1] ?? "");
      if (file instanceof Response) return file;
      const range = decodeURIComponent(clearPath[2] ?? "");
      const title =
        /^'((?:[^']|'')*)'/u.exec(range)?.[1]?.replaceAll("''", "'") ?? "";
      const tab = file.tabs.find((candidate) => candidate.title === title);
      const rows = /!A(\d+):[A-Z]+(\d+)$/u.exec(range);
      if (tab === undefined || rows === null) {
        return google(400, "badRequest", `Unable to parse range: ${range}`);
      }
      for (let at = Number(rows[1]); at <= Number(rows[2]); at += 1) {
        const row = tab.rows[at - 1];
        if (row) tab.rows[at - 1] = row.map(() => "");
      }
      this.clears.push({ fileId: file.id, range });
      return Response.json({ spreadsheetId: file.id, clearedRange: range });
    }

    const batchPath = /^\/v4\/spreadsheets\/([^/]+)\/values:batchGet$/u.exec(
      path
    );
    if (url.host === "sheets.googleapis.com" && batchPath && method === "GET") {
      const file = reach(batchPath[1] ?? "");
      if (file instanceof Response) return file;
      return Response.json({
        spreadsheetId: file.id,
        valueRanges: url.searchParams.getAll("ranges").map((range) => {
          const title =
            /^'((?:[^']|'')*)'$/u.exec(range)?.[1]?.replaceAll("''", "'") ??
            range;
          const tab = file.tabs.find((candidate) => candidate.title === title);
          return {
            range,
            majorDimension: "ROWS",
            values: tab?.rows ?? [],
          };
        }),
      });
    }

    const sheetPath = /^\/v4\/spreadsheets\/([^/]+)$/u.exec(path);
    if (url.host === "sheets.googleapis.com" && sheetPath && method === "GET") {
      const file = reach(sheetPath[1] ?? "");
      if (file instanceof Response) return file;
      return Response.json({
        spreadsheetId: file.id,
        sheets: file.tabs.map((tab, index) => ({
          properties: { sheetId: index, title: tab.title, index },
        })),
      });
    }

    const appendPath =
      /^\/v4\/spreadsheets\/([^/]+)\/values\/(.+):append$/u.exec(path);
    if (
      url.host === "sheets.googleapis.com" &&
      appendPath &&
      method === "POST"
    ) {
      const file = reach(appendPath[1] ?? "");
      if (file instanceof Response) return file;
      const range = decodeURIComponent(appendPath[2] ?? "");
      const title =
        /^'((?:[^']|'')*)'/u.exec(range)?.[1]?.replaceAll("''", "'") ?? range;
      const tab = file.tabs.find((candidate) => candidate.title === title);
      if (tab === undefined) {
        return google(400, "badRequest", `Unable to parse range: ${range}`);
      }
      const { values } = appendBodySchema.parse(await request.json());
      this.appends.push({
        fileId: file.id,
        range,
        valueInputOption: url.searchParams.get("valueInputOption"),
        values,
      });
      const first = tab.rows.length + 1;
      for (const row of values) {
        tab.rows.push(row.map((cell) => (cell === null ? "" : String(cell))));
      }
      file.modifiedTime = this.#now();
      const width = Math.max(0, ...values.map((row) => row.length));
      const lastColumn = String.fromCharCode(64 + Math.max(width, 1));
      const sheet = `'${title.replaceAll("'", "''")}'`;
      const updatedRange = `${sheet}!A${String(first)}:${lastColumn}${String(first + values.length - 1)}`;
      return Response.json({
        spreadsheetId: file.id,
        tableRange: `${sheet}!A1:${lastColumn}${String(first - 1)}`,
        updates: {
          spreadsheetId: file.id,
          updatedRange,
          updatedRows: values.length,
          updatedColumns: width,
          updatedCells: values.reduce((sum, row) => sum + row.length, 0),
        },
      });
    }

    const docPath = /^\/v1\/documents\/([^/]+):batchUpdate$/u.exec(path);
    if (url.host === "docs.googleapis.com" && docPath && method === "POST") {
      const file = reach(docPath[1] ?? "");
      if (file instanceof Response) return file;
      const body = batchSchema.parse(await request.json());
      for (const change of body.requests) {
        if (change.insertText?.endOfSegmentLocation === undefined) {
          return google(
            400,
            "badRequest",
            "Only an insert at the end is faked."
          );
        }
        file.text += change.insertText.text;
      }
      file.modifiedTime = this.#now();
      return Response.json({
        documentId: file.id,
        replies: [{}],
        writeControl: {},
      });
    }

    return google(404, "notFound", `No fake for ${method} ${url.host}${path}.`);
  }
}
