/**
 * A person's other apps through Composio's catalogue (apps plan 3.2, rulings CMB1a, CMB3, CMB9, CMB10).
 * Every call goes through a tool-router session of ours, never direct execution, and names our
 * opaque owner ref and the one connected account it may use; the session's readback is compared
 * with what we asked before every use, so one person's call never runs on another's account. Under
 * `proof-required` nothing is sent unless the zero-retention proof holds and the account's sign-in
 * is not Composio's shared app; under `founders-test` (the two founders at `internal`, CMB1a) calls
 * run without the proof and Composio keeps what they said. Either way an action with a file in or
 * out is never run, a staged file in a result is refused, a read runs only where the snapshot's
 * hints say it reads and the session's hint filter holds it to that, a write runs in a session
 * holding that one slug against the schema the person was shown, and nothing is retried.
 */
import { z } from "zod";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";
import type { AdapterDeps, Ctl } from "@core/ports/common";
import {
  holdsJsonKey,
  jsonRecordOf,
  jsonTextOf,
  someJsonNode,
} from "@core/ports/json-walk";
import { AnswerTooLargeError, answerCapOf } from "@core/ports/read-body";
import {
  appErrorCodes,
  appOwnerRefPattern,
  strictAppCallPolicy,
} from "@core/ports/apps";
import type {
  AppAccountRef,
  AppAction,
  AppCallPolicy,
  AppCatalogPort,
  AppConnectKind,
  AppEntry,
  AppRelayPort,
  AppRunRequest,
  AppRunResult,
} from "@core/ports/apps";
import { carriesFileBytes, isFileBytesKey } from "./inline-files";
import { appCallPricing, priceClassOf, routeOf } from "./prices";
import { RetentionProof, telltalesOf } from "./proof";
import { readbackMismatch, sessionBody, sessionKey } from "./session";
import type { SessionSpec } from "./session";
import {
  hintTags,
  identifierArgKey,
  schemaFacts,
  schemaHashOf,
  toolSchema,
} from "./snapshot";
import type {
  CatalogueAction,
  CatalogueIndexEntry,
  CatalogueToolkit,
} from "./snapshot";
import { createRelay } from "./relay/port";
import { storedIndex, storedToolkit } from "./stored";
import { ComposioWire, refusalOf, sessionNotFoundCode } from "./wire";

const writeHints = ["createHint", "updateHint", "destructiveHint"] as const;

/** Read only where the hints say read and nothing else, and no argument sends a link outward. */
export function kindOf(action: CatalogueAction): "read" | "write" {
  const tags = new Set(action.tags.filter((tag) => hintTags.has(tag)));
  return tags.has("readOnlyHint") &&
    writeHints.every((hint) => !tags.has(hint)) &&
    action.urlArgs.length === 0
    ? "read"
    : "write";
}

function asAction(app: string, action: CatalogueAction): AppAction {
  return {
    app,
    action: action.action,
    version: action.version,
    name: action.name,
    summary: action.summary,
    kind: kindOf(action),
    argumentKeys: action.argumentKeys,
    // The key rules again on load: a stale snapshot never names a recipient as an id (CMX1).
    identifierArgs: action.identifierArgs.filter(identifierArgKey),
    identifierOutputs: action.identifierOutputs,
    schemaHash: action.schemaHash,
    returnsFile: false,
  };
}

const accountSchema = z.looseObject({
  id: z.string(),
  status: z.string(),
  user_id: z.string(),
  toolkit: z.looseObject({ slug: z.string() }),
  auth_config: z.looseObject({ id: z.string() }),
  state: z
    .looseObject({
      val: z.looseObject({ displayName: z.string().optional() }).optional(),
    })
    .optional(),
});

const authConfigSchema = z.looseObject({
  id: z.string(),
  status: z.string(),
  is_composio_managed: z.boolean(),
  auth_scheme: z.string().optional(),
  toolkit: z.looseObject({ slug: z.string() }).optional(),
});

const listSchema = z.looseObject({
  items: z.array(z.json()),
  next_cursor: z.string().nullable().optional(),
});

/**
 * The service's answer to a run, but for its `data`: that is read in place from the body the wire
 * checked as it came in (`resultOf`), never copied again with `z.json()` (RLY8).
 */
const executeSchema = z.looseObject({
  error: z.string().nullable().optional(),
  log_id: z.string(),
  result_type: z.string(),
});

const linkSchema = z.looseObject({
  redirect_url: z.string(),
  connected_account_id: z.string(),
  expires_at: z.string().optional(),
});

const completedSchema = z.looseObject({
  connected_account_id: z.string(),
  toolkit_slug: z.string(),
});

const createdSchema = z.looseObject({ id: z.string() });
const sessionCreatedSchema = z.looseObject({ session_id: z.string() });

const keyModes: ReadonlySet<string> = new Set([
  "API_KEY",
  "BEARER_TOKEN",
  "BASIC",
  "BASIC_WITH_JWT",
]);
const everyStatus = "INITIALIZING,INITIATED,ACTIVE,FAILED,EXPIRED,INACTIVE";

/** A key Composio's file helpers put on a staged file (its SDK's `s3url`, `s3key`). */
const stagedKeys: ReadonlySet<string> = new Set([
  "s3url",
  "s3key",
  "s3_url",
  "s3_key",
]);

/**
 * Whether a value holds a staged file's own key at any depth: the shape Composio's file helpers
 * write, and never a person's words, since a key is the shape's and not its contents. The relay
 * asks this alone of an app's own body (OLK3): there a file comes only as `binary_data`
 * (docs.composio.dev/docs/proxy-execute, read 2026-11-27), and a link in someone's mail to the
 * service's own site is their words (OLK15).
 */
function holdsStagedFileKey(value: JsonValue | undefined): boolean {
  return holdsJsonKey(value, stagedKeys);
}

/** A link to the service's own storage. */
function composioLink(text: string) {
  const host = /^https?:\/\/([^/?#]+)/iu.exec(text)?.[1]?.toLowerCase();
  return (
    host !== undefined &&
    (host === "composio.dev" || host.endsWith(".composio.dev"))
  );
}

/**
 * Whether a result carries a file Composio staged: a staged-file key, or a link to its own storage.
 * One walk over the value as it is, never a copy of each level (RLY3).
 */
export function carriesStagedFile(value: JsonValue | undefined): boolean {
  return someJsonNode(
    value,
    (node, key) =>
      (key !== undefined && stagedKeys.has(key.toLowerCase())) ||
      composioLink(jsonTextOf(node) ?? "")
  );
}

/** One billed call on the accounting seam: its price class rides on `route`. */
function accountFor(
  calls: number,
  route: string,
  ctl: Ctl,
  state: "finished" | "abandoned" = "finished"
) {
  ctl.account?.({ kind: "app-call", route, calls, state });
}

function refuse(code: string, message: string): PortError {
  return new PortError(code, message);
}

type AuthConfig = z.infer<typeof authConfigSchema>;

/** The configs listed for this app that a press of this way could use: ENABLED, of its scheme. */
function configsFor(
  items: readonly AuthConfig[],
  app: string,
  want: "sign-in" | "key"
) {
  return items.filter(
    (config) =>
      config.status === "ENABLED" &&
      (config.toolkit === undefined || config.toolkit.slug === app) &&
      // A link never opens a key form at the service (CMX5): a key is typed on our page alone,
      // so a sign-in needs a named scheme that is not a key's.
      (want === "key"
        ? keyModes.has(config.auth_scheme ?? "")
        : (config.auth_scheme ?? "") !== "" &&
          !keyModes.has(config.auth_scheme ?? ""))
  );
}

/** The one a press takes: our own kind first, the shared one only where the mode allows it. */
function chosenConfig(
  configs: readonly AuthConfig[],
  want: "sign-in" | "key",
  policy: AppCallPolicy
) {
  const own = configs.find((config) => !config.is_composio_managed);
  if (own !== undefined) return own;
  const shared = configs.find((config) => config.is_composio_managed);
  return shared !== undefined &&
    policy.retention === "founders-test" &&
    want === "sign-in"
    ? shared
    : undefined;
}

/** How a way of connecting asks for its config. */
const wantOf = (way: AppConnectKind) => (way === "key" ? "key" : "sign-in");

/** Pages of every config the project holds read for one answer, at most (SXSF-13). */
const configPages = 10;

function assertOwner(owner: string) {
  if (!appOwnerRefPattern.test(owner)) {
    throw refuse(
      appErrorCodes.ownerMismatch,
      "An owner ref must be the opaque keyed one."
    );
  }
}

const path = (template: string, ...ids: readonly string[]) => {
  let index = 0;
  return template.replaceAll("{}", () =>
    encodeURIComponent(ids[index++] ?? "")
  );
};

export function createComposioAppsPort(
  deps: AdapterDeps
): AppCatalogPort & AppRelayPort {
  const key = deps.env.COMPOSIO_API_KEY ?? "";
  const controlKey = deps.env.COMPOSIO_CONTROL_API_KEY;
  // Every relayed and app call's answer, read whole or not at all (RLY9).
  const maxAnswerBytes = answerCapOf(deps.vendorCalls);
  const wire = new ComposioWire(key, deps.fetch, maxAnswerBytes);
  const proof = new RetentionProof({
    wire,
    control:
      controlKey === undefined || controlKey.trim() === ""
        ? undefined
        : new ComposioWire(controlKey, deps.fetch, maxAnswerBytes),
    now: deps.now,
  });
  // DCAT2: the index alone at start; an app's actions on first use, kept on this instance.
  const index = storedIndex();
  const toolkits = new Map(index.toolkits.map((entry) => [entry.app, entry]));
  const loaded = new Map<string, Promise<CatalogueToolkit>>();
  /** Read sessions by owner, account, app and policy. */
  const sessions = new Map<string, string>();
  const authConfigs = new Map<
    string,
    {
      readonly at: number;
      readonly managed: boolean;
      readonly enabled: boolean;
    }
  >();

  const entryOf = (app: string): CatalogueIndexEntry => {
    const found = toolkits.get(app);
    if (found === undefined) {
      throw refuse(appErrorCodes.notOffered, "That app is not on the list.");
    }
    return found;
  };

  /** One app's whole entry: its own file is read once, the first time it is needed. */
  const toolkitOf = (app: string): Promise<CatalogueToolkit> => {
    const entry = entryOf(app);
    const already = loaded.get(app);
    if (already !== undefined) return already;
    const reading = storedToolkit(entry);
    // A read that failed is tried again next time, never kept.
    void reading.catch(() => loaded.delete(app));
    loaded.set(app, reading);
    return reading;
  };

  const actionOf = async (
    app: string,
    action: string
  ): Promise<CatalogueAction> => {
    const toolkit = await toolkitOf(app);
    const found = toolkit.actions.find((entry) => entry.action === action);
    if (found !== undefined) return found;
    if (
      toolkit.withheld.some(
        (entry) => entry.action === action && entry.why === "file"
      )
    ) {
      throw refuse(appErrorCodes.fileWithheld, "That action moves a file.");
    }
    throw refuse(appErrorCodes.notOffered, "That action is not on the list.");
  };

  /** The account as the service holds it, checked against the ref. */
  const readAccount = async (ref: AppAccountRef, ctl: Ctl) => {
    const answer = await wire.send(
      "GET",
      path("/connected_accounts/{}", ref.accountId),
      {
        signal: ctl.signal,
      }
    );
    if (answer.status === 404) {
      throw refuse(appErrorCodes.reconnect, "That connection is gone.");
    }
    if (answer.status !== 200) throw refusalOf(answer, answer.retryAfterMs);
    const account = accountSchema.safeParse(answer.body);
    if (!account.success) {
      throw refuse(
        appErrorCodes.ownerMismatch,
        "The connection's owner could not be read."
      );
    }
    if (
      account.data.user_id !== ref.owner ||
      account.data.id !== ref.accountId
    ) {
      throw refuse(
        appErrorCodes.ownerMismatch,
        "That connection is someone else's."
      );
    }
    if (account.data.toolkit.slug !== ref.app) {
      throw refuse(
        appErrorCodes.ownerMismatch,
        "That connection is for another app."
      );
    }
    return account.data;
  };

  const readAuthConfig = async (
    id: string,
    policy: AppCallPolicy,
    ctl: Ctl
  ) => {
    const cached = authConfigs.get(id);
    if (
      cached !== undefined &&
      deps.now() - cached.at < policy.proof.authConfigTtlMs
    ) {
      return cached;
    }
    const body = await wire.ok("GET", path("/auth_configs/{}", id), {
      signal: ctl.signal,
    });
    const config = authConfigSchema.safeParse(body);
    if (!config.success) {
      throw refuse(
        appErrorCodes.retentionUnproven,
        "The sign-in's kind could not be read."
      );
    }
    const read = {
      at: deps.now(),
      managed: config.data.is_composio_managed,
      enabled: config.data.status === "ENABLED",
    };
    authConfigs.set(id, read);
    return read;
  };

  const createSession = async (spec: SessionSpec, ctl: Ctl) => {
    const created = sessionCreatedSchema.safeParse(
      await wire.ok("POST", "/tool_router/session", {
        body: sessionBody(spec),
        signal: ctl.signal,
      })
    );
    if (!created.success) {
      throw refuse(
        appErrorCodes.sessionMismatch,
        "The session could not be read."
      );
    }
    return created.data.session_id;
  };

  const deleteSession = async (sessionId: string, ctl: Ctl) => {
    await wire
      .send("DELETE", path("/tool_router/session/{}", sessionId), {
        signal: ctl.signal,
      })
      .catch(() => undefined);
  };

  /** Forgets and deletes every cached session whose key starts so. */
  const dropSessions = async (prefix: string, ctl: Ctl) => {
    const dropped = [...sessions].filter(([cacheKey]) =>
      cacheKey.startsWith(prefix)
    );
    for (const [cacheKey] of dropped) sessions.delete(cacheKey);
    await Promise.all(
      dropped.map(([, sessionId]) => deleteSession(sessionId, ctl))
    );
  };

  /** Reads the session back; undefined when it is gone, a code when it differs. */
  const checkSession = async (
    spec: SessionSpec,
    sessionId: string,
    ctl: Ctl
  ) => {
    const answer = await wire.send(
      "GET",
      path("/tool_router/session/{}", sessionId),
      {
        signal: ctl.signal,
      }
    );
    if (answer.status === 404 || answer.vendorCode === sessionNotFoundCode)
      return "gone";
    if (answer.status !== 200) throw refusalOf(answer, answer.retryAfterMs);
    return readbackMismatch(spec, sessionId, answer.body);
  };

  /** A read session, made or reused, read back before this use. */
  const readSession = async (spec: SessionSpec, ctl: Ctl) => {
    const cacheKey = sessionKey(spec);
    const cached = sessions.get(cacheKey);
    if (cached !== undefined) {
      const mismatch = await checkSession(spec, cached, ctl);
      if (mismatch === undefined) return cached;
      sessions.delete(cacheKey);
      if (mismatch !== "gone") {
        await deleteSession(cached, ctl);
        throw refuse(
          appErrorCodes.sessionMismatch,
          `The session read back differently (${mismatch}).`
        );
      }
    }
    const made = await createSession(spec, ctl);
    const mismatch = await checkSession(spec, made, ctl);
    if (mismatch !== undefined) {
      await deleteSession(made, ctl);
      throw refuse(
        appErrorCodes.sessionMismatch,
        `The session read back differently (${mismatch}).`
      );
    }
    sessions.set(cacheKey, made);
    return made;
  };

  const run = async (
    request: AppRunRequest,
    ctl: Ctl
  ): Promise<AppRunResult> => {
    assertOwner(request.owner);
    const policy = request.policy ?? strictAppCallPolicy;
    const strict = policy.retention !== "founders-test";
    // A file's bytes written into the arguments go nowhere (the inline-bytes finding, OLK3).
    if (carriesFileBytes(request.arguments)) {
      throw refuse(appErrorCodes.fileWithheld, "The arguments carry a file.");
    }
    const action = await actionOf(request.app, request.action);
    if (request.kind === "read" && kindOf(action) !== "read") {
      throw refuse(
        appErrorCodes.notRead,
        "That action is not shown to only read."
      );
    }
    if (proof.tripped !== undefined) {
      throw refuse(
        appErrorCodes.retentionBreach,
        "Calls are stopped: a log kept content."
      );
    }
    // The account and its sign-in's kind are read first: metadata only, nothing of the call.
    const account = await readAccount(request, ctl);
    if (account.status !== "ACTIVE") {
      throw refuse(
        appErrorCodes.reconnect,
        "That connection needs connecting again."
      );
    }
    const authConfig = await readAuthConfig(
      account.auth_config.id,
      policy,
      ctl
    );
    if (!authConfig.enabled) {
      throw refuse(
        appErrorCodes.reconnect,
        "That app's sign-in is switched off."
      );
    }
    if (authConfig.managed && strict) {
      throw refuse(
        appErrorCodes.sharedAppRefused,
        "A shared sign-in is not covered by zero retention."
      );
    }
    if (strict) {
      const status = await proof.status(policy, ctl, (calls) => {
        accountFor(calls, routeOf("own", true), ctl);
      });
      if (!status.proven) {
        throw refuse(
          appErrorCodes.retentionUnproven,
          `Zero retention is not proved (${status.reason ?? "unknown"}).`
        );
      }
    }
    const isWrite = request.kind === "write" || kindOf(action) === "write";
    if (isWrite) {
      // The version cannot be pinned on a session or a call (seen live 2026-11-21: `toolkit_versions`
      // on a session and `version` on execute are both accepted and ignored), so the live schema is
      // read now and must still be the one the person was shown.
      const live = toolSchema.safeParse(
        await wire.ok("GET", path("/tools/{}", action.action), {
          signal: ctl.signal,
        })
      );
      if (!live.success)
        throw refuse(
          appErrorCodes.schemaChanged,
          "The action could not be read."
        );
      const liveHash = await schemaHashOf({
        action: live.data.slug,
        version: live.data.version,
        input: live.data.input_parameters,
        tags: live.data.tags,
      });
      if (
        liveHash !== action.schemaHash ||
        request.schemaHash !== action.schemaHash ||
        schemaFacts(live.data.input_parameters, live.data.output_parameters)
          .file
      ) {
        throw refuse(
          appErrorCodes.schemaChanged,
          "The action changed since it was shown."
        );
      }
    }
    const priceClass = priceClassOf(request.app, authConfig.managed);
    const route = routeOf(priceClass, strict);
    const price =
      appCallPricing({
        kind: "app-call",
        route,
        calls: 1,
        state: "finished",
      }) ?? 0;
    if (request.hold !== undefined && !(await request.hold.reserve(price))) {
      throw refuse(
        appErrorCodes.spendCeiling,
        "That would pass the spend ceiling."
      );
    }
    let used = 0;
    const spec: SessionSpec = {
      owner: request.owner,
      app: request.app,
      accountId: request.accountId,
      tools: isWrite ? [action.action] : undefined,
      readOnly: !isWrite,
      injectionCheck: policy.injectionCheckOnResults,
    };
    let writeSession: string | undefined;
    try {
      let sessionId: string;
      if (isWrite) {
        writeSession = await createSession(spec, ctl);
        const mismatch = await checkSession(spec, writeSession, ctl);
        if (mismatch !== undefined) {
          throw refuse(
            appErrorCodes.sessionMismatch,
            `The session read back differently (${mismatch}).`
          );
        }
        sessionId = writeSession;
      } else {
        sessionId = await readSession(spec, ctl);
      }
      // What a read's answer past the cap held anywhere in it, read as it streamed (RLY61).
      const streamed = { staged: false, bytes: false };
      let answer;
      try {
        answer = await wire.send(
          "POST",
          path("/tool_router/session/{}/execute", sessionId),
          {
            body: { tool_slug: action.action, arguments: request.arguments },
            signal: ctl.signal,
            // Its size on the call's span, an order of magnitude alone (RLY54).
            noteBytes: ctl.noteAnswerBytes,
            // A read past the cap keeps its first part, twice what the model is shown, so the
            // part shown is all there; a change is read whole or not at all.
            keepFirst: isWrite
              ? undefined
              : {
                  scanBytes: policy.readScanBytes,
                  keepChars: 2 * policy.maxResultChars,
                  scan: {
                    key: (name) => {
                      if (stagedKeys.has(name.toLowerCase())) {
                        streamed.staged = true;
                      }
                      if (isFileBytesKey(name)) streamed.bytes = true;
                    },
                    text: (head) => {
                      if (composioLink(head)) streamed.staged = true;
                    },
                  },
                },
          }
        );
      } catch (cause) {
        used = price;
        // Answered past the cap: it ran and was billed, and nothing of it is handed over (RLY9).
        if (cause instanceof AnswerTooLargeError) {
          accountFor(1, route, ctl);
          throw cause;
        }
        // Sent and never answered: it may have been billed, and it is never sent again.
        accountFor(1, route, ctl, "abandoned");
        throw cause;
      }
      if (answer.status < 200 || answer.status >= 300) {
        if (answer.status >= 500) {
          used = price;
          accountFor(1, route, ctl, "abandoned");
        }
        throw refusalOf(answer, answer.retryAfterMs);
      }
      used = price;
      accountFor(1, route, ctl);
      const ran = executeSchema.safeParse(answer.body);
      const result = jsonRecordOf(answer.body)?.data;
      if (!ran.success) {
        return {
          ok: false,
          vendorStatus: answer.status,
          error: appErrorCodes.unavailable,
        };
      }
      if (streamed.staged || carriesStagedFile(result)) {
        if (strict) proof.tripForStagedFile();
        throw refuse(
          appErrorCodes.fileRefused,
          "The result carried a staged file."
        );
      }
      // A file's bytes inline in the result, as an attachment's read gives them: never handed over.
      if (streamed.bytes || carriesFileBytes(result)) {
        throw refuse(
          appErrorCodes.fileRefused,
          "The result carried a file's bytes."
        );
      }
      if (strict && proof.afterCheckDue(policy)) {
        await proof.afterCheck(
          {
            logId: ran.data.log_id,
            action: action.action,
            sessionId,
            status: ran.data.result_type === "completed" ? "success" : "error",
            telltales: telltalesOf(request.arguments, result),
          },
          ctl.signal
        );
      }
      if (
        ran.data.result_type === "completed" &&
        (ran.data.error ?? null) === null
      ) {
        const data = result ?? null;
        return {
          ok: true,
          data,
          callRef: ran.data.log_id,
          oversize:
            answer.cut === true ||
            JSON.stringify(data).length > policy.maxResultChars,
        };
      }
      // A change the app was asked to make, answered neither done nor failed (still running, an
      // error beside a completion): it reached the app and may have gone through (LAH2), so it
      // reads as one with no clear answer, never as refused before it reached the app.
      return {
        ok: false,
        vendorStatus: answer.status,
        error:
          ran.data.result_type === "failed"
            ? appErrorCodes.appFailed
            : isWrite
              ? appErrorCodes.unavailable
              : appErrorCodes.policyRefused,
      };
    } finally {
      request.hold?.settle(price, used);
      if (writeSession !== undefined) await deleteSession(writeSession, ctl);
    }
  };

  /** An ENABLED auth config for this app that the mode allows, our own kinds first. */
  const authConfigFor = async (
    app: string,
    want: "sign-in" | "key",
    policy: AppCallPolicy,
    ctl: Ctl
  ) => {
    const body = await wire.ok("GET", "/auth_configs", {
      query: { toolkit_slug: app, limit: "50" },
      signal: ctl.signal,
    });
    const configs = configsFor(
      listSchema
        .parse(body)
        .items.flatMap((item) => authConfigSchema.safeParse(item).data ?? []),
      app,
      want
    );
    const chosen = chosenConfig(configs, want, policy);
    if (chosen !== undefined) return chosen;
    throw refuse(
      configs.some((config) => config.is_composio_managed)
        ? appErrorCodes.sharedAppRefused
        : appErrorCodes.notOffered,
      "No sign-in for that app may be used here."
    );
  };

  /**
   * Every config the project holds, each with the app it is for, in one listing, for a question
   * about many apps at once (SXSF-13). A listing longer than `configPages` is no answer: a way left
   * out of it would read as one nobody enabled.
   */
  const everyAuthConfig = async (ctl: Ctl) => {
    const items: AuthConfig[] = [];
    let cursor: string | undefined;
    /* oxlint-disable eslint/no-await-in-loop -- Pages name the next. */
    for (let page = 0; page < configPages; page += 1) {
      const first = { limit: "50" };
      const body = await wire.ok("GET", "/auth_configs", {
        query: cursor === undefined ? first : { ...first, cursor },
        signal: ctl.signal,
      });
      const listed = listSchema.parse(body);
      items.push(
        ...listed.items.flatMap(
          (item) => authConfigSchema.safeParse(item).data ?? []
        )
      );
      cursor = listed.next_cursor ?? undefined;
      if (cursor === undefined || cursor === "") return items;
    }
    /* oxlint-enable eslint/no-await-in-loop */
    throw refuse(
      appErrorCodes.unavailable,
      "The list of configs could not be read whole."
    );
  };

  // OLK3: our own Outlook adapters' requests, on an account the service holds, on this instance.
  const relayed = createRelay({
    wire,
    now: deps.now,
    tripped: () => proof.tripped,
    sessions,
    readAccount,
    readAuthConfig,
    createSession,
    checkSession,
    deleteSession,
    holdsStagedFileKey,
  });

  const deleteAccount = async (accountId: string, ctl: Ctl) => {
    const answer = await wire.send(
      "DELETE",
      path("/connected_accounts/{}", accountId),
      {
        query: { revoke_on_delete: "true" },
        signal: ctl.signal,
      }
    );
    if (answer.status === 200 || answer.status === 204 || answer.status === 404)
      return;
    throw refusalOf(answer, answer.retryAfterMs);
  };

  return {
    listApps: async (): Promise<readonly AppEntry[]> =>
      index.toolkits.map((entry): AppEntry => {
        const listed: AppEntry = {
          app: entry.app,
          name: entry.name,
          connect: entry.connect,
        };
        return entry.ours === undefined
          ? listed
          : Object.assign(listed, { ours: entry.ours });
      }),

    actionsOf: async ({ app }) =>
      (await toolkitOf(app)).actions.map((action) => asAction(app, action)),

    describe: async ({ app, action }, ctl) => {
      const entry = await actionOf(app, action);
      const live = toolSchema.safeParse(
        await wire.ok("GET", path("/tools/{}", action), { signal: ctl.signal })
      );
      if (!live.success)
        throw refuse(
          appErrorCodes.schemaChanged,
          "The action could not be read."
        );
      if (
        schemaFacts(live.data.input_parameters, live.data.output_parameters)
          .file
      ) {
        throw refuse(appErrorCodes.fileWithheld, "That action moves a file.");
      }
      const liveHash = await schemaHashOf({
        action: live.data.slug,
        version: live.data.version,
        input: live.data.input_parameters,
        tags: live.data.tags,
      });
      if (liveHash !== entry.schemaHash) {
        throw refuse(
          appErrorCodes.schemaChanged,
          "The action changed since the list was read."
        );
      }
      return asAction(app, entry);
    },

    keyFields: async ({ app }) => entryOf(app).keyFields,

    // Each way the snapshot lists for each app, kept only where an enabled config of that kind is set
    // up for the app and the policy may use it (`configsFor` and `chosenConfig`, the same check a
    // press then makes): a link for a sign-in nobody enabled failed only once pressed (decision
    // SXSF-13). One listing answers for every app asked, so each place an offer is described can ask
    // (step F's cold check). A config that names no app is no app's here. An app not on the list is
    // left out.
    connectWays: async ({ apps, policy }, ctl) => {
      const entries = apps.flatMap((app) => {
        const entry = toolkits.get(app);
        return entry === undefined ? [] : [entry];
      });
      if (entries.length === 0) return [];
      const configs = await everyAuthConfig(ctl);
      const set = policy ?? strictAppCallPolicy;
      return entries.map((entry) => {
        const its = configs.filter(
          (config) => config.toolkit?.slug === entry.app
        );
        return {
          app: entry.app,
          ways: entry.connect.filter(
            (way) =>
              chosenConfig(
                configsFor(its, entry.app, wantOf(way)),
                wantOf(way),
                set
              ) !== undefined
          ),
        };
      });
    },

    startConnect: async ({ owner, app, policy }, ctl) => {
      assertOwner(owner);
      entryOf(app);
      const config = await authConfigFor(
        app,
        "sign-in",
        policy ?? strictAppCallPolicy,
        ctl
      );
      const link = linkSchema.safeParse(
        await wire.ok("POST", "/connected_accounts/link", {
          body: { auth_config_id: config.id, user_id: owner },
          signal: ctl.signal,
        })
      );
      if (!link.success || !link.data.redirect_url.startsWith("https://")) {
        throw refuse(
          appErrorCodes.unavailable,
          "The connect link could not be read."
        );
      }
      const expiresAt =
        link.data.expires_at === undefined
          ? Number.NaN
          : Date.parse(link.data.expires_at);
      return {
        url: link.data.redirect_url,
        accountId: link.data.connected_account_id,
        expiresAt: Number.isFinite(expiresAt)
          ? expiresAt
          : deps.now() + 600_000,
      };
    },

    connectWithKey: async ({ owner, app, fields, policy }, ctl) => {
      assertOwner(owner);
      const declared = entryOf(app).keyFields;
      const names = new Set(declared.map((field) => field.name));
      if (
        Object.keys(fields).some((name) => !names.has(name)) ||
        declared.some(
          (field) => field.required && (fields[field.name] ?? "").trim() === ""
        )
      ) {
        throw refuse(
          appErrorCodes.badRequest,
          "Those are not that app's fields."
        );
      }
      const config = await authConfigFor(
        app,
        "key",
        policy ?? strictAppCallPolicy,
        ctl
      );
      const val: JsonObject = { ...fields };
      const answer = await wire.send("POST", "/connected_accounts", {
        body: {
          auth_config: { id: config.id },
          connection: {
            user_id: owner,
            state: { authScheme: config.auth_scheme ?? "API_KEY", val },
          },
        },
        signal: ctl.signal,
      });
      // The fields never go into an error: only the status and the service's numeric code.
      if (answer.status < 200 || answer.status >= 300)
        throw refusalOf(answer, answer.retryAfterMs);
      const created = createdSchema.safeParse(answer.body);
      if (!created.success)
        throw refuse(
          appErrorCodes.unavailable,
          "The connection could not be read."
        );
      return { accountId: created.data.id };
    },

    completeConnect: async ({ owner, sessionUri }, ctl) => {
      assertOwner(owner);
      const done = completedSchema.safeParse(
        await wire.ok("POST", "/connected_accounts/complete_auth", {
          body: { session_uri: sessionUri, user_id: owner },
          signal: ctl.signal,
        })
      );
      if (!done.success)
        throw refuse(
          appErrorCodes.unavailable,
          "The connection could not be read."
        );
      if (!toolkits.has(done.data.toolkit_slug)) {
        // Nothing may hold an account for an app that is not on the list.
        await deleteAccount(done.data.connected_account_id, ctl);
        throw refuse(appErrorCodes.notOffered, "That app is not on the list.");
      }
      return {
        accountId: done.data.connected_account_id,
        app: done.data.toolkit_slug,
      };
    },

    shownAs: async (ref, ctl) => {
      assertOwner(ref.owner);
      const account = await readAccount(ref, ctl);
      const name = account.state?.val?.displayName?.trim();
      return name === undefined || name === "" ? undefined : name.slice(0, 120);
    },

    run,

    relay: (request, ctl) => relayed.relay(request, ctl),

    disconnect: async (ref, ctl) => {
      assertOwner(ref.owner);
      let revoke: "revoked" | "unsupported" | "failed" = "failed";
      const prefix = `${ref.owner}\n${ref.accountId}\n`;
      // Nothing the relay read of the account stands once it is asked to go.
      relayed.forget(prefix);
      try {
        await readAccount(ref, ctl);
      } catch (error) {
        // Gone already: nothing to take back, and the delete below answers 404.
        if (
          !(
            error instanceof PortError && error.code === appErrorCodes.reconnect
          )
        )
          throw error;
        await deleteAccount(ref.accountId, ctl);
        await dropSessions(prefix, ctl);
        return { revoke };
      }
      const answer = await wire.send(
        "POST",
        path("/connected_accounts/{}/revoke", ref.accountId),
        {
          signal: ctl.signal,
        }
      );
      if (answer.status === 200) revoke = "revoked";
      else if (answer.status === 400) revoke = "unsupported";
      await deleteAccount(ref.accountId, ctl);
      await dropSessions(prefix, ctl);
      return { revoke };
    },

    forgetOwner: async ({ owner }, ctl) => {
      assertOwner(owner);
      relayed.forget(`${owner}\n`);
      let deleted = 0;
      let failed = 0;
      const tried = new Set<string>();
      /* oxlint-disable eslint/no-await-in-loop -- Pages name the next, and each delete is answered before the next so a failure is counted. */
      // The whole list first, then the deletes, so paging never skips what a delete moved; then
      // listed again, until a list shows nothing not yet tried (an attempt made meanwhile).
      for (let round = 0; round < 3; round += 1) {
        const found: { readonly id: string; readonly mine: boolean }[] = [];
        let cursor: string | undefined;
        for (let page = 0; page < 50; page += 1) {
          const first = {
            user_ids: owner,
            statuses: everyStatus,
            limit: "100",
          };
          const query = cursor === undefined ? first : { ...first, cursor };
          const body = await wire.ok("GET", "/connected_accounts", {
            query,
            signal: ctl.signal,
          });
          const listed = listSchema.parse(body);
          for (const item of listed.items) {
            const account = accountSchema.safeParse(item);
            if (!account.success || tried.has(account.data.id)) continue;
            tried.add(account.data.id);
            found.push({
              id: account.data.id,
              mine: account.data.user_id === owner,
            });
          }
          cursor = listed.next_cursor ?? undefined;
          if (cursor === undefined || cursor === "") break;
        }
        if (found.length === 0) break;
        for (const account of found) {
          if (!account.mine) {
            failed += 1;
            continue;
          }
          try {
            await deleteAccount(account.id, ctl);
            deleted += 1;
          } catch {
            failed += 1;
          }
        }
      }
      /* oxlint-enable eslint/no-await-in-loop */
      await dropSessions(`${owner}\n`, ctl);
      return { deleted, failed };
    },

    retentionProof: async ({ policy }, ctl) =>
      proof.status(policy ?? strictAppCallPolicy, ctl, (calls) => {
        accountFor(calls, routeOf("own", true), ctl);
      }),
  };
}
