/**
 * The catalogue snapshot (apps plan 3.2, `scripts/apps-catalogue.ts`), and the rules that read a
 * tool's schema. For each toolkit the operator names it reads `GET /toolkits/{slug}` and every page
 * of `GET /tools?toolkit_slug=`, and keeps per action: the slug, a capped name and summary, the
 * version, the hints, the argument keys exactly as named (never their descriptions, which are text
 * from outside: the cold review's steering finding), which arguments and output keys hold an
 * object's identifier, which arguments send a link outward, and a hash over the version, input
 * schema and hints. An action with a file in its input or its output is never offered (files are
 * staged outside zero retention), and neither is a deprecated one. No person's words go into it.
 *
 * The structural rules below read a schema's types, formats and key names. Each one only makes an
 * action stricter (withheld, a write, or a value that must be the person's own), apart from
 * `identifierArgs`, which lets a value our own read issued fill that argument; that rule also
 * requires a string or integer with no address, link or phone format, and excludes a key named as
 * a recipient. The snapshot (`catalogue/`) changes only by a reviewed deploy. The repository ships
 * it empty, since the service's catalogue is not ours to publish: an operator reads their own with
 * `pnpm apps:catalogue` and their own key, and until then no app is offered.
 */
import { z } from "zod";
import type { JsonValue } from "@core/control-plane/types";
import type { AppConnectKind } from "@core/ports/apps";
import { canonicalJson } from "@core/ports/json-walk";
import type { ComposioWire } from "./wire";

const nameChars = 80;
const summaryChars = 300;
const appSlug = /^[a-z0-9_]{1,64}$/u;
const actionSlug = /^[A-Z0-9_]{1,128}$/u;

const keyFieldSchema = z.strictObject({
  name: z.string(),
  label: z.string(),
  secret: z.boolean(),
  required: z.boolean(),
});

const catalogueActionSchema = z.strictObject({
  action: z.string().regex(actionSlug),
  name: z.string().max(nameChars),
  summary: z.string().max(summaryChars),
  version: z.string(),
  tags: z.array(z.string()),
  argumentKeys: z.array(z.string()),
  required: z.array(z.string()),
  identifierArgs: z.array(z.string()),
  identifierOutputs: z.array(z.string()),
  urlArgs: z.array(z.string()),
  schemaHash: z.string().regex(/^[0-9a-f]{64}$/u),
});
export type CatalogueAction = z.infer<typeof catalogueActionSchema>;

/**
 * Why an action is not offered: a file in its input or output, deprecated, a slug outside the
 * pattern, or `barred`, an exact slug on the reviewed `appCatalogue.barredActions` (DCAT3: an action
 * that sends to a list or an audience is never offered, whatever its hints say).
 */
const withheldSchema = z.strictObject({
  action: z.string(),
  why: z.enum(["file", "deprecated", "unnamed", "barred"]),
});

const catalogueToolkitSchema = z.strictObject({
  app: z.string().regex(appSlug),
  name: z.string().max(nameChars),
  version: z.string(),
  ours: z.string().optional(),
  connect: z.array(z.enum(["key", "oauth-own", "oauth-managed"])),
  managedScopes: z.array(z.string()),
  keyFields: z.array(keyFieldSchema),
  revokeSupported: z.strictObject({
    key: z.boolean().nullable(),
    oauth: z.boolean().nullable(),
  }),
  actions: z.array(catalogueActionSchema),
  withheld: z.array(withheldSchema),
});
export type CatalogueToolkit = z.infer<typeof catalogueToolkitSchema>;

export const catalogueSchema = z.strictObject({
  readOn: z.string(),
  source: z.string(),
  /** The account's per-minute limit when it was read: 2,000 is the free plan's (rate-limits page). */
  rateLimitPerMinute: z.number().nullable(),
  toolkits: z.array(catalogueToolkitSchema),
  absent: z.array(z.string()),
});
export type Catalogue = z.infer<typeof catalogueSchema>;

/**
 * How the snapshot is kept (DCAT2): a small index of every app, read when the adapter is made,
 * and one file per app with its actions, read the first time that app's actions are needed. The
 * whole snapshot no longer sits in the server's start-up, only the index does.
 */
export const catalogueIndexSchema = z.strictObject({
  readOn: z.string(),
  source: z.string(),
  rateLimitPerMinute: z.number().nullable(),
  toolkits: z.array(
    catalogueToolkitSchema.omit({ actions: true, withheld: true }).extend({
      offeredCount: z.number().int().min(0),
      withheldCount: z.number().int().min(0),
    })
  ),
  absent: z.array(z.string()),
});
export type CatalogueIndex = z.infer<typeof catalogueIndexSchema>;
export type CatalogueIndexEntry = CatalogueIndex["toolkits"][number];

export const catalogueAppFileSchema = z.strictObject({
  app: z.string().regex(appSlug),
  version: z.string(),
  actions: z.array(catalogueActionSchema),
  withheld: z.array(withheldSchema),
});
export type CatalogueAppFile = z.infer<typeof catalogueAppFileSchema>;

/** One app's whole entry, from its index line and its own file, which must agree. */
export function joinedToolkit(
  entry: CatalogueIndexEntry,
  file: CatalogueAppFile
): CatalogueToolkit {
  if (
    file.app !== entry.app ||
    file.version !== entry.version ||
    file.actions.length !== entry.offeredCount ||
    file.withheld.length !== entry.withheldCount
  ) {
    throw new Error(
      `The catalogue file for ${entry.app} disagrees with the index.`
    );
  }
  const { offeredCount: _offered, withheldCount: _withheld, ...rest } = entry;
  return catalogueToolkitSchema.parse({
    ...rest,
    actions: file.actions,
    withheld: file.withheld,
  });
}

/** The snapshot as its index and one file per app (the inverse of `joinedToolkit`). */
function splitCatalogue(catalogue: Catalogue) {
  return {
    index: catalogueIndexSchema.parse({
      readOn: catalogue.readOn,
      source: catalogue.source,
      rateLimitPerMinute: catalogue.rateLimitPerMinute,
      toolkits: catalogue.toolkits.map(({ actions, withheld, ...rest }) => ({
        ...rest,
        offeredCount: actions.length,
        withheldCount: withheld.length,
      })),
      absent: catalogue.absent,
    }),
    apps: catalogue.toolkits.map((toolkit) =>
      catalogueAppFileSchema.parse({
        app: toolkit.app,
        version: toolkit.version,
        actions: toolkit.actions,
        withheld: toolkit.withheld,
      })
    ),
  };
}

/**
 * Every action on the reviewed barred list taken out of what is offered and kept as withheld,
 * `barred` (DCAT3). Exact slugs only: a reviewer names each one; nothing here reads its words.
 */
function withBarred(
  toolkit: CatalogueToolkit,
  barred: readonly string[]
): CatalogueToolkit {
  const bar = new Set(barred);
  const out = toolkit.actions.filter((action) => bar.has(action.action));
  if (out.length === 0) return toolkit;
  return {
    ...toolkit,
    actions: toolkit.actions.filter((action) => !bar.has(action.action)),
    withheld: [
      ...toolkit.withheld,
      ...out.map((action) => ({
        action: action.action,
        why: "barred" as const,
      })),
    ].toSorted((a, b) => a.action.localeCompare(b.action)),
  };
}

// Schema reading -----------------------------------------------------------------------------

const schemaNodeSchema = z.looseObject({
  type: z.union([z.string(), z.array(z.string())]).optional(),
  format: z.string().optional(),
  contentEncoding: z.string().optional(),
  contentMediaType: z.string().optional(),
  file_uploadable: z.boolean().optional(),
  file_downloadable: z.boolean().optional(),
  $ref: z.string().optional(),
  properties: z.record(z.string(), z.json()).optional(),
  items: z.json().optional(),
  anyOf: z.array(z.json()).optional(),
  oneOf: z.array(z.json()).optional(),
  allOf: z.array(z.json()).optional(),
  required: z.array(z.string()).optional(),
  $defs: z.record(z.string(), z.json()).optional(),
  description: z.string().optional(),
});
type SchemaNode = z.infer<typeof schemaNodeSchema>;

function nodeOf(value: JsonValue | undefined): SchemaNode | undefined {
  return schemaNodeSchema.safeParse(value).data;
}

/** A `$ref` into the root's `$defs`, followed once per step. */
function resolved(
  node: SchemaNode | undefined,
  defs: Readonly<Record<string, JsonValue>>
): SchemaNode | undefined {
  const ref = node?.$ref;
  if (ref === undefined) return node;
  const name = /^#\/\$defs\/(.+)$/u.exec(ref)?.[1];
  return name === undefined ? undefined : nodeOf(defs[name]);
}

function typesOf(node: SchemaNode | undefined): readonly string[] {
  if (node === undefined) return [];
  const one = z.string().safeParse(node.type);
  return one.success
    ? [one.data]
    : (z.array(z.string()).safeParse(node.type).data ?? []);
}

/** Every alternative and item a node stands for, itself first, to a fixed depth. */
function variants(
  node: SchemaNode | undefined,
  defs: Readonly<Record<string, JsonValue>>,
  depth = 0
): readonly SchemaNode[] {
  const here = resolved(node, defs);
  if (here === undefined || depth > 6) return [];
  const nested = [
    ...(here.anyOf ?? []),
    ...(here.oneOf ?? []),
    ...(here.allOf ?? []),
    ...(here.items === undefined ? [] : [here.items]),
  ].flatMap((child) => variants(nodeOf(child), defs, depth + 1));
  return [here, ...nested];
}

/** A key named as an object's identifier: `id`, `ids`, `…_id(s)`, `…Id(s)`. */
const identifierKey = /^(?:ids?|.+_ids?|.*[a-z0-9]Ids?)$/u;
/** A key named as a link or a hook address. Only ever makes an action a write. */
const linkKey =
  /^(?:urls?|uris?|webhooks?|.+_(?:url|uri|webhook)s?|.*[a-z0-9](?:Url|Uri|Webhook)s?)$/u;
/** A key named as a file. Only ever withholds an action. */
const fileKey =
  /^(?:files?|attachments?|.+_(?:file|attachment)s?|.*[a-z0-9](?:File|Attachment)s?)$/u;
/**
 * A key named as who receives something. Only ever takes a key out of `identifierArgs`, so a value
 * there must be the person's own (CMB3: never a recipient from a record).
 */
const recipientKey =
  /(?:^|_)(?:to|cc|bcc|recipients?)(?:_|$)|^(?:to|cc|bcc|recipients?)[A-Z]|[a-z0-9](?:To|Cc|Bcc|Recipients?)(?:[A-Z_]|$)/u;

/**
 * Whether an argument's key may be an identifier at all: named as one, and not named as who
 * receives something. Applied when the snapshot is made and again whenever it is loaded, so a
 * snapshot made before a rule tightened can never hand out a key the rule now refuses (CMX1).
 */
export function identifierArgKey(key: string) {
  return identifierKey.test(key) && !recipientKey.test(key);
}

const outwardFormats: ReadonlySet<string> = new Set([
  "uri",
  "url",
  "iri",
  "uri-reference",
  "email",
  "idn-email",
  "hostname",
  "phone",
]);
const fileFormats: ReadonlySet<string> = new Set([
  "binary",
  "byte",
  "base64",
  "file",
]);

function isFileNode(node: SchemaNode) {
  return (
    node.file_uploadable === true ||
    node.file_downloadable === true ||
    node.contentEncoding !== undefined ||
    node.contentMediaType !== undefined ||
    (node.format !== undefined && fileFormats.has(node.format))
  );
}

/** Whether any part of a schema, to a fixed depth, carries a file. */
function carriesFile(
  node: SchemaNode | undefined,
  defs: Readonly<Record<string, JsonValue>>,
  depth = 0
): boolean {
  if (depth > 6) return false;
  return variants(node, defs).some(
    (variant) =>
      isFileNode(variant) ||
      Object.entries(variant.properties ?? {}).some(
        ([key, child]) =>
          fileKey.test(key) || carriesFile(nodeOf(child), defs, depth + 1)
      )
  );
}

/** Every key in an output schema, to a fixed depth, that holds an identifier. */
function identifierKeysIn(
  node: SchemaNode | undefined,
  defs: Readonly<Record<string, JsonValue>>,
  found: Set<string>,
  depth = 0
) {
  if (depth > 6) return;
  for (const variant of variants(node, defs)) {
    for (const [key, child] of Object.entries(variant.properties ?? {})) {
      const childNode = nodeOf(child);
      if (identifierKey.test(key) && isIdentifierLike(childNode, defs)) {
        found.add(key);
      }
      identifierKeysIn(childNode, defs, found, depth + 1);
    }
  }
}

/** A string or integer (or a list of them) with no address, link or phone format. */
function isIdentifierLike(
  node: SchemaNode | undefined,
  defs: Readonly<Record<string, JsonValue>>
) {
  const all = variants(node, defs);
  if (all.length === 0) return false;
  const leaves = all.filter((variant) => !typesOf(variant).includes("array"));
  return (
    leaves.length > 0 &&
    leaves.every(
      (leaf) =>
        typesOf(leaf).length > 0 &&
        typesOf(leaf).every(
          (type) => type === "string" || type === "integer" || type === "null"
        ) &&
        (leaf.format === undefined || !outwardFormats.has(leaf.format))
    )
  );
}

function sendsOutward(
  key: string,
  node: SchemaNode | undefined,
  defs: Readonly<Record<string, JsonValue>>
) {
  return (
    linkKey.test(key) ||
    variants(node, defs).some(
      (variant) =>
        variant.format !== undefined &&
        (variant.format === "uri" ||
          variant.format === "url" ||
          variant.format === "iri" ||
          variant.format === "uri-reference")
    )
  );
}

export interface SchemaFacts {
  readonly argumentKeys: readonly string[];
  readonly required: readonly string[];
  readonly identifierArgs: readonly string[];
  readonly identifierOutputs: readonly string[];
  readonly urlArgs: readonly string[];
  readonly file: boolean;
}

/** What a tool's two schemas say, by the rules above. */
export function schemaFacts(
  input: JsonValue | undefined,
  output: JsonValue | undefined
): SchemaFacts {
  const inputNode = nodeOf(input);
  const inputDefs = inputNode?.$defs ?? {};
  const outputNode = nodeOf(output);
  const outputDefs = outputNode?.$defs ?? {};
  const properties = Object.entries(inputNode?.properties ?? {});
  const identifierArgs = properties
    .filter(
      ([key, child]) =>
        identifierArgKey(key) && isIdentifierLike(nodeOf(child), inputDefs)
    )
    .map(([key]) => key);
  const urlArgs = properties
    .filter(([key, child]) => sendsOutward(key, nodeOf(child), inputDefs))
    .map(([key]) => key);
  const outputs = new Set<string>();
  identifierKeysIn(outputNode, outputDefs, outputs);
  return {
    argumentKeys: properties.map(([key]) => key),
    required: inputNode?.required ?? [],
    identifierArgs,
    identifierOutputs: [...outputs].toSorted(),
    urlArgs,
    file:
      carriesFile(inputNode, inputDefs) || carriesFile(outputNode, outputDefs),
  };
}

// Hashing ------------------------------------------------------------------------------------

/**
 * Keys sorted at every depth: one walk on an explicit stack, byte for byte the text the recursive
 * form wrote, which copied each level with `z.json()` (RLY6; `core/ports/tests/json-walk.test.ts` holds the bytes).
 */
const canonical = canonicalJson;

/** SHA-256 over the slug, version, input schema and hints, as hex. */
export async function schemaHashOf(tool: {
  readonly action: string;
  readonly version: string;
  readonly input: JsonValue | undefined;
  readonly tags: readonly string[];
}): Promise<string> {
  const text = canonical({
    action: tool.action,
    version: tool.version,
    input: tool.input ?? null,
    tags: [...tool.tags].toSorted(),
  });
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text)
  );
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

// Reading the service ------------------------------------------------------------------------

export const toolSchema = z.looseObject({
  slug: z.string(),
  name: z.string().default(""),
  description: z.string().default(""),
  version: z.string().default(""),
  tags: z.array(z.string()).default([]),
  is_deprecated: z.boolean().default(false),
  input_parameters: z.json().optional(),
  output_parameters: z.json().optional(),
});
export type WireTool = z.infer<typeof toolSchema>;

const toolPageSchema = z.looseObject({
  items: z.array(z.json()),
  next_cursor: z.string().nullable().optional(),
});

const fieldSchema = z.looseObject({
  name: z.string(),
  displayName: z.string().optional(),
  required: z.boolean().default(false),
  is_secret: z.boolean().default(false),
  user_visible: z.boolean().default(true),
});

const toolkitSchema = z.looseObject({
  slug: z.string(),
  name: z.string(),
  composio_managed_auth_schemes: z.array(z.string()).default([]),
  composio_managed_auth: z
    .array(
      z.looseObject({
        scopes: z
          .looseObject({ available: z.array(z.string()).default([]) })
          .optional(),
      })
    )
    .default([]),
  auth_config_details: z
    .array(
      z.looseObject({
        mode: z.string(),
        is_connection_revoke_supported: z.boolean().optional(),
        fields: z
          .looseObject({
            connected_account_initiation: z
              .looseObject({
                required: z.array(fieldSchema).default([]),
                optional: z.array(fieldSchema).default([]),
              })
              .optional(),
          })
          .optional(),
      })
    )
    .default([]),
  meta: z.looseObject({ version: z.string().optional() }).optional(),
});

/** The service's four hints (governance/tool-hints). */
export const hintTags: ReadonlySet<string> = new Set([
  "readOnlyHint",
  "createHint",
  "updateHint",
  "destructiveHint",
]);

const keyModes: ReadonlySet<string> = new Set([
  "API_KEY",
  "BEARER_TOKEN",
  "BASIC",
  "BASIC_WITH_JWT",
]);
const oauthModes: ReadonlySet<string> = new Set([
  "OAUTH2",
  "OAUTH1",
  "OAUTH1A",
]);

function capped(text: string, chars: number) {
  const flat = text.replaceAll(/\s+/gu, " ").trim();
  return flat.length <= chars ? flat : `${flat.slice(0, chars - 1)}…`;
}

/** The first sentence of a description, capped. */
function summaryOf(description: string) {
  const first = /^(.+?[.!?])(?:\s|$)/u.exec(description.trim())?.[1];
  return capped(first ?? description, summaryChars);
}

/** One tool as the snapshot keeps it, or why it is withheld. */
export async function catalogueAction(
  tool: WireTool
): Promise<
  | { readonly kept: CatalogueAction }
  | { readonly withheld: "file" | "deprecated" | "unnamed" }
> {
  if (!actionSlug.test(tool.slug)) return { withheld: "unnamed" };
  if (tool.is_deprecated || tool.tags.includes("deprecated")) {
    return { withheld: "deprecated" };
  }
  const facts = schemaFacts(tool.input_parameters, tool.output_parameters);
  if (facts.file) return { withheld: "file" };
  return {
    kept: {
      action: tool.slug,
      name: capped(tool.name, nameChars),
      summary: summaryOf(tool.description),
      version: tool.version,
      // Only the four hints are kept; the hash covers every tag the service gave.
      tags: tool.tags.filter((tag) => hintTags.has(tag)).toSorted(),
      argumentKeys: [...facts.argumentKeys],
      required: [...facts.required],
      identifierArgs: [...facts.identifierArgs],
      identifierOutputs: [...facts.identifierOutputs],
      urlArgs: [...facts.urlArgs],
      schemaHash: await schemaHashOf({
        action: tool.slug,
        version: tool.version,
        input: tool.input_parameters,
        tags: tool.tags,
      }),
    },
  };
}

async function toolsOf(
  wire: ComposioWire,
  app: string,
  signal: AbortSignal
): Promise<readonly WireTool[]> {
  const tools: WireTool[] = [];
  let cursor: string | undefined;
  /* oxlint-disable eslint/no-await-in-loop -- Pages are read one after another, each naming the next. */
  for (let page = 0; page < 20; page += 1) {
    const query =
      cursor === undefined
        ? { toolkit_slug: app, limit: "1000" }
        : { toolkit_slug: app, limit: "1000", cursor };
    const body = await wire.ok("GET", "/tools", { query, signal });
    const parsedPage = toolPageSchema.parse(body);
    for (const item of parsedPage.items) {
      const tool = toolSchema.safeParse(item);
      if (tool.success) tools.push(tool.data);
    }
    cursor = parsedPage.next_cursor ?? undefined;
    if (cursor === undefined || cursor === "") break;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return tools;
}

/** One toolkit as the snapshot keeps it. A 404 is absent, not an error. */
async function catalogueToolkit(
  wire: ComposioWire,
  request: { readonly app: string; readonly ours?: string | undefined },
  signal: AbortSignal
): Promise<
  | {
      readonly toolkit: CatalogueToolkit;
      readonly rateLimit: number | undefined;
    }
  | undefined
> {
  if (!appSlug.test(request.app)) return undefined;
  const answer = await wire.send(
    "GET",
    `/toolkits/${encodeURIComponent(request.app)}`,
    { signal }
  );
  if (answer.status === 404) return undefined;
  if (answer.status !== 200) {
    throw new Error(
      `Toolkit ${request.app} answered ${String(answer.status)}.`
    );
  }
  const toolkit = toolkitSchema.parse(answer.body);
  const modes = toolkit.auth_config_details.map((detail) => detail.mode);
  // A sign-in at the app's own vendor is preferred to a key typed on our page, so it comes first
  // (decision SXSF-12): the snapshot's first way is the one a link takes where both are usable.
  const connect: AppConnectKind[] = [];
  if (
    toolkit.composio_managed_auth_schemes.some((mode) => oauthModes.has(mode))
  ) {
    connect.push("oauth-managed");
  }
  if (modes.some((mode) => keyModes.has(mode))) connect.push("key");
  const keyDetail = toolkit.auth_config_details.find((detail) =>
    keyModes.has(detail.mode)
  );
  const oauthDetail = toolkit.auth_config_details.find((detail) =>
    oauthModes.has(detail.mode)
  );
  const initiation = keyDetail?.fields?.connected_account_initiation;
  const keyFields = [
    ...(initiation?.required ?? []).map((field) => ({ field, required: true })),
    ...(initiation?.optional ?? []).map((field) => ({
      field,
      required: false,
    })),
  ]
    .filter(({ field }) => field.user_visible)
    .map(({ field, required }) => ({
      name: field.name,
      label: capped(field.displayName ?? field.name, nameChars),
      secret: field.is_secret,
      required,
    }));
  const actions: CatalogueAction[] = [];
  const withheld: { action: string; why: "file" | "deprecated" | "unnamed" }[] =
    [];
  const tools = await toolsOf(wire, request.app, signal);
  const outcomes = await Promise.all(
    tools.map((tool) => catalogueAction(tool))
  );
  outcomes.forEach((outcome, index) => {
    if ("kept" in outcome) actions.push(outcome.kept);
    else {
      withheld.push({
        action: (tools[index]?.slug ?? "").slice(0, 128),
        why: outcome.withheld,
      });
    }
  });
  const kept: CatalogueToolkit = {
    app: toolkit.slug,
    name: capped(toolkit.name, nameChars),
    version: toolkit.meta?.version ?? "",
    connect,
    managedScopes: toolkit.composio_managed_auth.flatMap(
      (managed) => managed.scopes?.available ?? []
    ),
    keyFields,
    revokeSupported: {
      key: keyDetail?.is_connection_revoke_supported ?? null,
      oauth: oauthDetail?.is_connection_revoke_supported ?? null,
    },
    actions: actions.toSorted((a, b) => a.action.localeCompare(b.action)),
    withheld: withheld.toSorted((a, b) => a.action.localeCompare(b.action)),
  };
  return {
    toolkit:
      request.ours === undefined ? kept : { ...kept, ours: request.ours },
    rateLimit: answer.rateLimit,
  };
}

/**
 * The whole snapshot. `apps` comes from the settings file; an app on `never` (every Google app, and
 * any other the founders bar) is never read, whatever else names it.
 */
export async function buildCatalogue(
  wire: ComposioWire,
  request: {
    readonly apps: readonly {
      readonly app: string;
      readonly ours?: string | undefined;
    }[];
    readonly never: readonly string[];
    /** Exact action slugs never offered (`appCatalogue.barredActions`, DCAT3). */
    readonly barred: readonly string[];
    readonly readOn: string;
  },
  signal: AbortSignal
): Promise<Catalogue> {
  const toolkits: CatalogueToolkit[] = [];
  const absent: string[] = [];
  let rateLimitPerMinute: number | null = null;
  // One app after another, so an operator's run stays well inside the per-minute limit.
  /* oxlint-disable eslint/no-await-in-loop -- Read one app at a time on purpose. */
  for (const entry of request.apps) {
    if (request.never.includes(entry.app)) continue;
    const read = await catalogueToolkit(wire, entry, signal);
    if (read === undefined) {
      absent.push(entry.app);
      continue;
    }
    toolkits.push(withBarred(read.toolkit, request.barred));
    rateLimitPerMinute = read.rateLimit ?? rateLimitPerMinute;
  }
  /* oxlint-enable eslint/no-await-in-loop */
  return catalogueSchema.parse({
    readOn: request.readOn,
    source:
      "GET /toolkits/{slug} and GET /tools?toolkit_slug= (Composio REST API v3.1)",
    rateLimitPerMinute,
    toolkits,
    absent,
  });
}

/**
 * A partial refresh laid over the kept snapshot (DCAT2): the apps read again replace their kept
 * entries, every other listed app keeps its own, an app no longer listed goes, and the barred list
 * is applied to every app again, so a slug barred later leaves the file with no read at all. The
 * file's date is the oldest read in it.
 */
export function mergedCatalogue(input: {
  readonly kept: Catalogue;
  readonly fresh: Catalogue;
  /** Every app listed now, in the settings' order. */
  readonly listed: readonly string[];
  readonly barred: readonly string[];
}): Catalogue {
  const { kept, fresh } = input;
  const freshApps = new Map(fresh.toolkits.map((entry) => [entry.app, entry]));
  const keptApps = new Map(kept.toolkits.map((entry) => [entry.app, entry]));
  const toolkits = input.listed.flatMap((app) => {
    const entry = freshApps.get(app) ?? keptApps.get(app);
    return entry === undefined ? [] : [withBarred(entry, input.barred)];
  });
  const present = new Set(toolkits.map((entry) => entry.app));
  const absent = [...new Set([...fresh.absent, ...kept.absent])].filter(
    (app) => input.listed.includes(app) && !present.has(app)
  );
  return catalogueSchema.parse({
    // The snapshot as the repository ships it was never read, so it has no date to keep.
    readOn:
      kept.readOn !== "" && kept.readOn < fresh.readOn
        ? kept.readOn
        : fresh.readOn,
    source: fresh.source,
    rateLimitPerMinute: fresh.rateLimitPerMinute ?? kept.rateLimitPerMinute,
    toolkits,
    absent,
  });
}

/**
 * The files the snapshot is kept in, by path under this adapter's folder, with their text: the
 * index, one file per app, and `catalogue/files.ts`, the loaders, one literal import per app so a
 * bundler keeps each app's file apart and loads it only when it is first needed.
 */
export function catalogueFileTexts(catalogue: Catalogue) {
  const { index, apps } = splitCatalogue(catalogue);
  const loaders = apps
    .map((file) => `  ${file.app}: () => import("./${file.app}.json"),`)
    .join("\n");
  // With no app, the one form the formatter keeps: the snapshot as the repository ships it.
  const object =
    apps.length === 0
      ? [
          "export const catalogueAppFiles = {} as const satisfies Readonly<",
          "  Record<string, () => Promise<object>>",
          ">;",
        ]
      : [
          "export const catalogueAppFiles = {",
          loaders,
          "} as const satisfies Readonly<Record<string, () => Promise<object>>>;",
        ];
  const files = [
    "/**",
    " * Written by `pnpm apps:catalogue` (`catalogueFileTexts` in `../snapshot.ts`), never by hand: one",
    " * loader per app, each a literal import, so an app's actions are read only when first needed.",
    " */",
    ...object,
    "",
  ].join("\n");
  return [
    { path: "catalogue/index.json", text: `${JSON.stringify(index)}\n` },
    ...apps.map((file) => ({
      path: `catalogue/${file.app}.json`,
      text: `${JSON.stringify(file)}\n`,
    })),
    { path: "catalogue/files.ts", text: files },
  ];
}
