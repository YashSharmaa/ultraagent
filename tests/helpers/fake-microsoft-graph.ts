/**
 * A fake of Microsoft Graph's drive API (OneDrive and SharePoint), in its wire format, for the
 * `microsoft-graph` files adapter (field round 1, B6). Its answers are Graph's documented example
 * responses (`graph-fixtures.ts`), filled in per file. It serves:
 *
 * - `GET /me/drive/special/approot` (made on first use) and its `children`;
 * - `GET /shares/{u!…}/driveItem`, which decodes the sharing token itself and answers only with
 *   `Prefer: redeemSharingLink`, so a test holds the adapter to the header;
 * - `GET /drives/{d}/items/{i}` and `…/content`, which answers 302 to a download host as Graph
 *   does, and records any token that follows it there;
 * - `PUT …/items/{parent}:/{name}:/content` with `@microsoft.graph.conflictBehavior` (no value
 *   means Graph's default, replace, which it counts in `overwrites`), and `PUT …/items/{i}/content`
 *   with `If-Match`;
 * - `POST …:/{name}:/createUploadSession` and the session's own address on `*.up.1drv.com`,
 *   which checks each byte range (in order, a multiple of 320 KiB but the last, under 60 MiB)
 *   and records any token sent there;
 * - the workbook API's `worksheets`, `usedRange` and `range(address=…)` PATCH.
 *
 * A token is accepted when `accepts` says so; one without a files scope gets Graph's 403
 * `accessDenied`. Nothing here reaches Microsoft.
 */
import { unzipSync, strFromU8 } from "fflate";
import { z } from "zod";
import { graphFixtures } from "./graph-fixtures";

const graphHost = "graph.microsoft.com";
const downloadHost = "public.dm.files.1drv.com";
const sessionHost = "sn3302.up.1drv.com";
const range320k = 320 * 1024;
const rangeMax = 60 * 1024 * 1024;

export const fakeGraphDrive = "8f1b2c3d4e5f6a7b";

export interface FakeGraphItem {
  readonly driveId: string;
  readonly id: string;
  name: string;
  readonly parentId: string | undefined;
  readonly folder: boolean;
  bytes: Uint8Array | undefined;
  size: number;
  modified: string;
  version: number;
  /** Each tab's rows, for the workbook API. */
  readonly tabs: { name: string; rows: unknown[][] }[];
}

export interface FakeGraphPatch {
  readonly fileId: string;
  readonly tab: string;
  readonly address: string;
  readonly values: unknown;
  readonly numberFormat: unknown;
}

interface Session {
  readonly driveId: string;
  readonly parentId: string;
  readonly name: string;
  readonly conflict: string;
  readonly total: number;
  received: number;
}

const patchSchema = z.looseObject({
  values: z.array(z.array(z.unknown())),
  numberFormat: z.array(z.array(z.string())).optional(),
});
const sessionBodySchema = z.looseObject({
  item: z
    .looseObject({
      "@microsoft.graph.conflictBehavior": z.string().optional(),
      name: z.string().optional(),
    })
    .default({}),
});

function graphError(status: number, code: string, message: string) {
  return Response.json(
    {
      error: {
        code,
        message,
        innerError: {
          date: "2026-11-15T09:00:00",
          "request-id": "00000000-fake-0000-0000-000000000000",
          "client-request-id": "00000000-fake-0000-0000-000000000000",
        },
      },
    },
    { status }
  );
}

function sharingUrlOf(token: string) {
  if (!token.startsWith("u!")) return undefined;
  const base64 = token.slice(2).replaceAll("_", "/").replaceAll("-", "+");
  return Buffer.from(base64, "base64").toString("utf8");
}

const mediaOf: ReadonlyMap<string, string> = new Map([
  [
    "docx",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ],
  ["xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
  [
    "pptx",
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  ],
]);

function tabsOf(bytes: Uint8Array) {
  try {
    const parts = unzipSync(bytes, {
      filter: ({ name }) =>
        name === "xl/workbook.xml" ||
        /^xl\/worksheets\/sheet\d+\.xml$/u.test(name),
    });
    const workbook = parts["xl/workbook.xml"];
    if (workbook === undefined) return [];
    return [
      ...strFromU8(workbook).matchAll(/<sheet\b[^>]*\bname="([^"]*)"/gu),
    ].map(([, name], at) => {
      const sheet = parts[`xl/worksheets/sheet${String(at + 1)}.xml`];
      const rows = [
        ...strFromU8(sheet ?? new Uint8Array()).matchAll(/<row\b/gu),
      ].map(() => ["x"]);
      return { name: (name ?? "").replaceAll("&apos;", "'"), rows };
    });
  } catch {
    return [];
  }
}

export class FakeMicrosoftGraph {
  readonly items = new Map<string, FakeGraphItem>();
  readonly hits: string[] = [];
  readonly patches: FakeGraphPatch[] = [];
  /** Each used-range read's `$select`, as it was asked (RLY55). */
  readonly usedRangeSelects: string[] = [];
  /** Uploads that replaced a file already there. The adapter never asks for one. */
  overwrites = 0;
  /** Requests that carried a token to a host Graph says to send none to. */
  tokensOffGraph = 0;
  /** Byte ranges an upload session took, as `start-end/total`. */
  readonly ranges: string[] = [];
  readonly cancelled: string[] = [];
  readonly #accepts: (token: string) => boolean;
  readonly #withoutScope: (token: string) => boolean;
  readonly #links = new Map<string, string>();
  readonly #sessions = new Map<string, Session>();
  readonly #downloads: "redirect" | "direct";
  readonly #bareUploads: boolean;
  #clock = Date.parse("2026-11-15T09:00:00Z");
  #next = 100;

  constructor(options: {
    readonly accepts: (token: string) => boolean;
    readonly withoutScope?: (token: string) => boolean;
    /** Graph answers `/content` with a 302; `direct` answers with the bytes, for the contract. */
    readonly downloads?: "redirect" | "direct";
    /** Upload answers as bare as Graph's documented example: no `parentReference`, no `webUrl`. */
    readonly bareUploads?: boolean;
  }) {
    this.#accepts = options.accepts;
    this.#withoutScope = options.withoutScope ?? (() => false);
    this.#downloads = options.downloads ?? "redirect";
    this.#bareUploads = options.bareUploads ?? false;
  }

  #now() {
    this.#clock += 60_000;
    return new Date(this.#clock).toISOString();
  }

  #key(driveId: string, id: string) {
    return `${driveId}/${id}`;
  }

  /** A folder or file put there by the test, as if the person or someone sharing it had. */
  seed(item: {
    readonly driveId?: string;
    readonly id?: string;
    readonly name: string;
    readonly parentId?: string;
    readonly folder?: boolean;
    readonly bytes?: Uint8Array;
    /** A sharing link that opens it. */
    readonly link?: string;
  }) {
    const driveId = item.driveId ?? fakeGraphDrive;
    const id =
      item.id ?? `${driveId.toUpperCase()}!${String((this.#next += 1))}`;
    const made: FakeGraphItem = {
      driveId,
      id,
      name: item.name,
      parentId: item.parentId,
      folder: item.folder ?? false,
      bytes: item.bytes,
      size: item.bytes?.byteLength ?? 0,
      modified: this.#now(),
      version: 1,
      tabs: item.bytes ? tabsOf(item.bytes) : [],
    };
    this.items.set(this.#key(driveId, id), made);
    if (item.link !== undefined)
      this.#links.set(item.link, this.#key(driveId, id));
    return made;
  }

  #webUrl(item: FakeGraphItem) {
    return item.driveId === fakeGraphDrive
      ? `https://onedrive.live.com/?cid=${item.driveId}&id=${encodeURIComponent(item.id)}`
      : `https://contoso.sharepoint.com/sites/Team/Shared%20Documents/${encodeURIComponent(item.name)}`;
  }

  etagOf(item: FakeGraphItem) {
    return `"{${item.id}},${String(item.version)}"`;
  }

  /** A driveItem as Graph's documented example shapes it, filled in for this one. */
  resource(item: FakeGraphItem, bare = false) {
    const extension = /\.([a-z]+)$/u.exec(item.name)?.[1] ?? "";
    const base = {
      ...graphFixtures.driveItem,
      id: item.id,
      name: item.name,
      eTag: this.etagOf(item),
      cTag: `"c:{${item.id}},${String(item.version)}"`,
      lastModifiedDateTime: item.modified,
      size: item.size,
      ...(item.folder
        ? { folder: { childCount: this.#childrenOf(item).length } }
        : {
            file: {
              mimeType: mediaOf.get(extension) ?? "application/octet-stream",
              hashes: { quickXorHash: "AAAAAAAAAAAAAAAAAAAAAAAAAAA=" },
            },
          }),
    };
    if (bare) {
      return { id: item.id, name: item.name, size: item.size, file: {} };
    }
    return {
      ...base,
      webUrl: this.#webUrl(item),
      parentReference: {
        driveId: item.driveId,
        driveType:
          item.driveId === fakeGraphDrive ? "personal" : "documentLibrary",
        id: item.parentId,
      },
    };
  }

  #childrenOf(folder: FakeGraphItem) {
    return [...this.items.values()].filter(
      (item) => item.driveId === folder.driveId && item.parentId === folder.id
    );
  }

  #appRoot(create: boolean) {
    const found = [...this.items.values()].find(
      (item) =>
        item.driveId === fakeGraphDrive &&
        item.id === `${fakeGraphDrive.toUpperCase()}!approot`
    );
    if (found !== undefined || !create) return found;
    return this.seed({
      id: `${fakeGraphDrive.toUpperCase()}!approot`,
      name: "Fake app",
      folder: true,
    });
  }

  #put(
    driveId: string,
    parentId: string,
    wanted: string,
    conflict: string,
    bytes: Uint8Array | undefined,
    size: number
  ): FakeGraphItem | Response {
    const parent = this.items.get(this.#key(driveId, parentId));
    if (parent === undefined || !parent.folder) {
      return graphError(
        404,
        "itemNotFound",
        "The resource could not be found."
      );
    }
    const taken = (name: string) =>
      this.#childrenOf(parent).find(
        (child) => child.name.toLowerCase() === name.toLowerCase()
      );
    let name = wanted;
    const existing = taken(name);
    if (existing !== undefined) {
      if (conflict === "fail") {
        return graphError(
          409,
          "nameAlreadyExists",
          "The specified item name already exists."
        );
      }
      if (conflict === "rename") {
        const dot = wanted.lastIndexOf(".");
        const [stem, extension] =
          dot > 0 ? [wanted.slice(0, dot), wanted.slice(dot)] : [wanted, ""];
        for (let at = 1; taken(name) !== undefined; at += 1) {
          name = `${stem} ${String(at)}${extension}`;
        }
      } else {
        this.overwrites += 1;
        existing.bytes = bytes;
        existing.size = size;
        existing.version += 1;
        existing.modified = this.#now();
        return existing;
      }
    }
    const made = this.seed({ driveId, name, parentId, bytes });
    made.size = size;
    return made;
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    this.hits.push(`${method} ${url.host}${url.pathname}`);
    const token = (request.headers.get("authorization") ?? "").replace(
      /^Bearer /u,
      ""
    );
    if (url.host === downloadHost) {
      if (token !== "") this.tokensOffGraph += 1;
      const item = this.items.get(
        decodeURIComponent(url.pathname.slice("/download/".length))
      );
      if (item?.bytes === undefined) return new Response(null, { status: 404 });
      return new Response(new Uint8Array(item.bytes));
    }
    if (url.host === sessionHost) return this.#session(request, url, token);
    if (url.host !== graphHost) return new Response(null, { status: 404 });
    if (!this.#accepts(token)) {
      return graphError(
        401,
        "InvalidAuthenticationToken",
        "Access token validation failure."
      );
    }
    if (this.#withoutScope(token)) {
      return graphError(403, "accessDenied", "Access denied");
    }
    const path = decodeURIComponent(url.pathname.replace(/^\/v1\.0/u, ""));
    return this.#graph(request, method, path, url);
  }

  async #graph(request: Request, method: string, path: string, url: URL) {
    if (method === "GET" && path === "/me/drive/special/approot") {
      const root = this.#appRoot(true);
      return root
        ? Response.json(this.resource(root))
        : new Response(null, { status: 500 });
    }
    if (method === "GET" && path === "/me/drive/special/approot/children") {
      const root = this.#appRoot(false);
      if (root === undefined) {
        return graphError(
          404,
          "itemNotFound",
          "The resource could not be found."
        );
      }
      return Response.json({
        "@odata.context": graphFixtures.childrenContext,
        value: this.#childrenOf(root).map((child) => this.resource(child)),
      });
    }
    const share = /^\/shares\/([^/]+)\/driveItem$/u.exec(path);
    if (method === "GET" && share) {
      if (request.headers.get("prefer") !== "redeemSharingLink") {
        return graphError(
          403,
          "accessDenied",
          "The sharing link has not been redeemed."
        );
      }
      const key = this.#links.get(sharingUrlOf(share[1] ?? "") ?? "");
      const item = key === undefined ? undefined : this.items.get(key);
      if (item === undefined) {
        return graphError(
          404,
          "itemNotFound",
          "The sharing link no longer exists."
        );
      }
      return Response.json(this.resource(item));
    }
    const upload =
      /^\/drives\/([^/]+)\/items\/([^/:]+):\/([^/]+):\/(content|createUploadSession)$/u.exec(
        path
      );
    if (upload) {
      const [, driveId = "", parentId = "", name = "", verb] = upload;
      if (method === "PUT" && verb === "content") {
        const bytes = new Uint8Array(await request.arrayBuffer());
        const conflict =
          url.searchParams.get("@microsoft.graph.conflictBehavior") ??
          "replace";
        const made = this.#put(
          driveId,
          parentId,
          name,
          conflict,
          bytes,
          bytes.byteLength
        );
        if (made instanceof Response) return made;
        return Response.json(this.resource(made, this.#bareUploads), {
          status: 201,
        });
      }
      if (method === "POST" && verb === "createUploadSession") {
        const body = sessionBodySchema.parse(await request.json());
        const id = `fe6987415ace7X4e1eF866337${String((this.#next += 1))}`;
        this.#sessions.set(id, {
          driveId,
          parentId,
          name: body.item.name ?? name,
          conflict: body.item["@microsoft.graph.conflictBehavior"] ?? "fail",
          total: -1,
          received: 0,
        });
        return Response.json({
          ...graphFixtures.uploadSession,
          uploadUrl: `https://${sessionHost}/up/${id}`,
        });
      }
    }
    const book =
      /^\/drives\/([^/]+)\/items\/([^/]+)\/workbook\/worksheets(?:\/([^/]+?))?(?:\/(usedRange\(valuesOnly=true\)|range\(address='([A-Z]+\d+:[A-Z]+\d+)'\)))?$/u.exec(
        path
      );
    if (book) {
      const [, driveId = "", itemId = "", tabName, verb, address] = book;
      const item = this.items.get(this.#key(driveId, itemId));
      if (item === undefined)
        return graphError(404, "itemNotFound", "Not found.");
      if (tabName === undefined) {
        return Response.json({
          value: item.tabs.map((tab, position) => ({
            id: `{${String(position)}}`,
            name: tab.name,
            position,
            visibility: "Visible",
          })),
        });
      }
      const tab = item.tabs.find((each) => each.name === tabName);
      if (tab === undefined)
        return graphError(404, "ItemNotFound", "The worksheet does not exist.");
      if (method === "GET" && verb?.startsWith("usedRange")) {
        const rows = tab.rows.length;
        const columns = Math.max(1, ...tab.rows.map((row) => row.length));
        // Graph's `$select`, honoured as Graph does: only the fields it names come back.
        const select = url.searchParams.get("$select");
        this.usedRangeSelects.push(select ?? "");
        const whole = {
          address: `${tab.name}!A1:${String.fromCharCode(64 + columns)}${String(Math.max(rows, 1))}`,
          rowIndex: 0,
          columnIndex: 0,
          rowCount: Math.max(rows, 1),
          columnCount: columns,
          values: rows === 0 ? [[""]] : tab.rows,
        };
        const wanted = select === null ? undefined : new Set(select.split(","));
        return Response.json(
          Object.fromEntries(
            Object.entries(whole).filter(
              ([key]) => wanted === undefined || wanted.has(key)
            )
          )
        );
      }
      if (method === "PATCH" && address !== undefined) {
        const body = patchSchema.parse(await request.json());
        this.patches.push({
          fileId: `${driveId}/${itemId}`,
          tab: tab.name,
          address,
          values: body.values,
          numberFormat: body.numberFormat,
        });
        tab.rows.push(...body.values);
        return Response.json({
          address: `${tab.name}!${address}`,
          values: body.values,
        });
      }
    }
    const one = /^\/drives\/([^/]+)\/items\/([^/:]+)(\/content)?$/u.exec(path);
    if (one) {
      const [, driveId = "", itemId = "", content] = one;
      const item = this.items.get(this.#key(driveId, itemId));
      if (item === undefined) {
        return graphError(
          404,
          "itemNotFound",
          "The resource could not be found."
        );
      }
      if (method === "GET" && content === undefined)
        return Response.json(this.resource(item));
      if (method === "GET") {
        if (this.#downloads === "direct") {
          return new Response(new Uint8Array(item.bytes ?? new Uint8Array()));
        }
        return new Response(null, {
          status: 302,
          headers: {
            location: `https://${downloadHost}/download/${encodeURIComponent(this.#key(driveId, itemId))}`,
          },
        });
      }
      if (method === "PUT") {
        const expected = this.etagOf(item);
        if (request.headers.get("if-match") !== expected) {
          return graphError(
            412,
            "resourceModified",
            "ETag does not match current item's value"
          );
        }
        item.bytes = new Uint8Array(await request.arrayBuffer());
        item.size = item.bytes.byteLength;
        item.version += 1;
        item.modified = this.#now();
        return Response.json(this.resource(item));
      }
    }
    return graphError(
      400,
      "invalidRequest",
      `The fake has no route for ${method} ${path}.`
    );
  }

  async #session(request: Request, url: URL, token: string) {
    if (token !== "") this.tokensOffGraph += 1;
    const id = url.pathname.replace(/^\/up\//u, "");
    const session = this.#sessions.get(id);
    if (session === undefined)
      return graphError(404, "itemNotFound", "No such session.");
    if (request.method === "DELETE") {
      this.#sessions.delete(id);
      this.cancelled.push(id);
      return new Response(null, { status: 204 });
    }
    const header = /^bytes (\d+)-(\d+)\/(\d+)$/u.exec(
      request.headers.get("content-range") ?? ""
    );
    const body = new Uint8Array(await request.arrayBuffer());
    if (header === null)
      return graphError(400, "invalidRequest", "Content-Range is missing.");
    const [start, end, total] = z
      .tuple([z.coerce.number(), z.coerce.number(), z.coerce.number()])
      .parse(header.slice(1));
    const length = end - start + 1;
    const last = end + 1 === total;
    if (
      start !== session.received ||
      length !== body.byteLength ||
      length >= rangeMax ||
      (!last && length % range320k !== 0) ||
      (session.total !== -1 && session.total !== total)
    ) {
      return graphError(
        416,
        "invalidRange",
        "The range is not the one expected."
      );
    }
    this.ranges.push(`${String(start)}-${String(end)}/${String(total)}`);
    this.#sessions.set(id, { ...session, total, received: end + 1 });
    if (!last) {
      return Response.json(
        {
          ...graphFixtures.uploadProgress,
          nextExpectedRanges: [`${String(end + 1)}-`],
        },
        { status: 202 }
      );
    }
    const made = this.#put(
      session.driveId,
      session.parentId,
      session.name,
      session.conflict,
      undefined,
      total
    );
    // On a conflict at the last range Graph keeps the session until it lapses, as documented.
    if (made instanceof Response) return made;
    this.#sessions.delete(id);
    return Response.json(this.resource(made, this.#bareUploads), {
      status: 201,
    });
  }
}
