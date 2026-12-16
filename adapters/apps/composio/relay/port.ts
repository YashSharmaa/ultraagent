/**
 * The relay (OLK3): our own Outlook adapters' Graph requests, carried through the session proxy of
 * Composio's tool router on the Outlook account a person connected through it, never with a token
 * of ours. Built inside `createComposioAppsPort`, so it shares that instance's wire, proof, account
 * and sign-in reads and session cache; only `compose/gated-ports/connectors.ts` reaches it.
 *
 * Each request, in order, refuses before anything is sent unless: the owner ref is the opaque
 * one, the app is `outlook`, and the request is a row of `outlook-routes.ts`; no retention breach
 * has tripped; the policy is `founders-test` (the founders and testers at `internal`, CMB1a: the
 * service keeps what it carries in its logs, a year by default, and a proxied answer has no log id
 * an after-check could read, so the proof can never hold here); the account is theirs, Outlook's,
 * active, on an enabled sign-in (read again after `policy.relay.checkTtlMs`); and its price and one
 * of the month's relayed calls are reserved on the hold. Then the relay session, read back first,
 * carries it once, never retried. What comes back is Graph's own status, `content-type`,
 * `retry-after` and JSON body; `binary_data`, a file's inline bytes, a staged file's keys, a
 * blocked call and every refusal of the service's become our closed codes, with no word of the
 * service's. Graph's body is people's mail, so its words are never read for a link: a link to the
 * service's own site in a mail is their words, not a file (OLK15).
 */
import { z } from "zod";
import type { JsonObject, JsonValue } from "@core/control-plane/types";
import { PortError, VendorStatusError } from "@core/ports/common";
import { jsonRecordOf } from "@core/ports/json-walk";
import { AnswerTooLargeError } from "@core/ports/read-body";
import type { Ctl } from "@core/ports/common";
import {
  appErrorCodes,
  appOwnerRefPattern,
  strictAppCallPolicy,
} from "@core/ports/apps";
import type {
  AppAccountRef,
  AppCallPolicy,
  AppRelayPort,
  AppRelayRequest,
} from "@core/ports/apps";
import { appCallPricing, priceClassOf, routeOf } from "../prices";
import { sessionKey } from "../session";
import type { SessionSpec } from "../session";
import type { ComposioWire } from "../wire";
import { relayRefusalOf, sessionNotFoundCode } from "../wire";
import { carriesFileBytes } from "../inline-files";
import { outlookRouteOf } from "./outlook-routes";

/** The one app the relay carries. */
const relayedApp = "outlook";

/** What the relay shares with the rest of the adapter's instance. */
export interface RelayShared {
  readonly wire: ComposioWire;
  readonly now: () => number;
  /** A breach the proof found stops every call, the relay's too. */
  readonly tripped: () => string | undefined;
  /** The instance's session cache, keyed by `sessionKey`, so a disconnect drops relay sessions. */
  readonly sessions: Map<string, string>;
  readonly readAccount: (
    ref: AppAccountRef,
    ctl: Ctl
  ) => Promise<{
    readonly status: string;
    readonly auth_config: { readonly id: string };
  }>;
  readonly readAuthConfig: (
    id: string,
    policy: AppCallPolicy,
    ctl: Ctl
  ) => Promise<{ readonly managed: boolean; readonly enabled: boolean }>;
  readonly createSession: (spec: SessionSpec, ctl: Ctl) => Promise<string>;
  /** Undefined when it reads back as asked, `gone`, or why it differs. */
  readonly checkSession: (
    spec: SessionSpec,
    sessionId: string,
    ctl: Ctl
  ) => Promise<string | undefined>;
  readonly deleteSession: (sessionId: string, ctl: Ctl) => Promise<void>;
  /**
   * A staged file's own keys in an answer, at any depth. Never the adapter's link check, which
   * reads every text for the service's own site: here the body is the app's, people's mail
   * included, and a file comes only as `binary_data` (OLK15).
   */
  readonly holdsStagedFileKey: (value: JsonValue | undefined) => boolean;
}

/** The service's answer to a relayed request (docs.composio.dev/docs/proxy-execute, 2026-11-27). */
const relayedSchema = z.looseObject({
  result_type: z.string(),
  status: z.number().int().optional(),
});

/**
 * The answer's own fields the schema leaves out: Graph's body, its headers and any file, each read
 * in place from the body the wire checked as it came in, never copied again (RLY8).
 */
function carriedOf(body: JsonValue | undefined) {
  const envelope = jsonRecordOf(body);
  return {
    data: envelope?.data,
    headers: jsonRecordOf(envelope?.headers),
    binaryData: envelope?.binary_data,
  };
}

const refuse = (code: string, message: string) => new PortError(code, message);

const sessionPath = (sessionId: string) =>
  `/tool_router/session/${encodeURIComponent(sessionId)}/proxy_execute`;

/** A header's value as the answer gives it: text, a number, or a list whose first is text. */
const headerValue = z.union([
  z.string(),
  z.number().transform(String),
  z
    .array(z.string())
    .min(1)
    .transform((values) => values[0] ?? ""),
]);

/** A header's value from the answer's own headers, by name in any case, as text. */
function headerOf(
  headers: Readonly<Record<string, JsonValue>> | undefined,
  name: string
) {
  const found = Object.entries(headers ?? {}).find(
    ([key]) => key.toLowerCase() === name
  )?.[1];
  return headerValue.safeParse(found).data;
}

/** The cache key of what the relay read of one account. */
const accountKey = (ref: AppAccountRef) => `${ref.owner}\n${ref.accountId}\n`;

/** Graph's own answer, rebuilt: its status, two of its headers and its JSON body, nothing more. */
function rebuilt(
  status: number,
  data: JsonValue | undefined,
  headers: Readonly<Record<string, JsonValue>> | undefined
) {
  const kept = new Headers();
  const retryAfter = headerOf(headers, "retry-after");
  if (retryAfter !== undefined) kept.set("retry-after", retryAfter);
  kept.set(
    "content-type",
    headerOf(headers, "content-type") ?? "application/json"
  );
  const empty = status === 204 || status === 205 || status === 304;
  return new Response(
    empty || data === undefined ? null : JSON.stringify(data),
    { status, headers: kept }
  );
}

export function createRelay(shared: RelayShared): AppRelayPort & {
  /** Drops what the relay read of these accounts, by owner (and account) prefix. */
  readonly forget: (prefix: string) => void;
} {
  /** The account and its sign-in as last read, by owner and account. */
  const checked = new Map<
    string,
    { readonly at: number; readonly managed: boolean }
  >();
  /** A relay session being made, so requests sent at once share one. */
  const making = new Map<string, Promise<string>>();

  /** Theirs, Outlook's, active, on an enabled sign-in: read again once `checkTtlMs` has passed. */
  const accountState = async (
    request: AppRelayRequest,
    policy: AppCallPolicy,
    ctl: Ctl
  ) => {
    const key = accountKey(request);
    const held = checked.get(key);
    if (
      held !== undefined &&
      shared.now() - held.at < policy.relay.checkTtlMs
    ) {
      return held;
    }
    checked.delete(key);
    const account = await shared.readAccount(request, ctl);
    if (account.status !== "ACTIVE") {
      throw refuse(
        appErrorCodes.reconnect,
        "That connection needs connecting again."
      );
    }
    const signIn = await shared.readAuthConfig(
      account.auth_config.id,
      {
        ...policy,
        proof: {
          ...policy.proof,
          authConfigTtlMs: Math.min(
            policy.proof.authConfigTtlMs,
            policy.relay.checkTtlMs
          ),
        },
      },
      ctl
    );
    if (!signIn.enabled) {
      throw refuse(
        appErrorCodes.reconnect,
        "That app's sign-in is switched off."
      );
    }
    const read = { at: shared.now(), managed: signIn.managed };
    checked.set(key, read);
    return read;
  };

  /** The relay session for this account, made or reused, read back before this use. */
  const relaySession = async (spec: SessionSpec, ctl: Ctl) => {
    const key = sessionKey(spec);
    const cached = shared.sessions.get(key);
    if (cached !== undefined) {
      const mismatch = await shared.checkSession(spec, cached, ctl);
      if (mismatch === undefined) return cached;
      shared.sessions.delete(key);
      if (mismatch !== "gone") {
        await shared.deleteSession(cached, ctl);
        throw refuse(
          appErrorCodes.sessionMismatch,
          `The relay's session read back differently (${mismatch}).`
        );
      }
    }
    const already = making.get(key);
    if (already !== undefined) return already;
    const made = (async () => {
      const id = await shared.createSession(spec, ctl);
      const mismatch = await shared.checkSession(spec, id, ctl);
      if (mismatch !== undefined) {
        await shared.deleteSession(id, ctl);
        throw refuse(
          appErrorCodes.sessionMismatch,
          `The relay's session read back differently (${mismatch}).`
        );
      }
      shared.sessions.set(key, id);
      return id;
    })();
    making.set(key, made);
    void made.then(
      () => making.delete(key),
      () => making.delete(key)
    );
    return made;
  };

  const relay = async (
    request: AppRelayRequest,
    ctl: Ctl
  ): Promise<Response> => {
    if (!appOwnerRefPattern.test(request.owner)) {
      throw refuse(
        appErrorCodes.ownerMismatch,
        "An owner ref must be the opaque keyed one."
      );
    }
    if (request.app !== relayedApp || outlookRouteOf(request) === undefined) {
      throw refuse(
        appErrorCodes.routeRefused,
        "That request is not one our Outlook adapters make."
      );
    }
    if (shared.tripped() !== undefined) {
      throw refuse(
        appErrorCodes.retentionBreach,
        "Calls are stopped: a log kept content."
      );
    }
    const policy = request.policy ?? strictAppCallPolicy;
    // The service keeps what it carries, and a relayed answer has no log to check: only the
    // founders' own testing at `internal` may relay at all (CMB1a, OLK7).
    if (policy.retention !== "founders-test") {
      throw refuse(
        appErrorCodes.retentionUnproven,
        "A relayed request is never covered by zero retention."
      );
    }
    const { hold } = request;
    if (hold === undefined) {
      throw refuse(
        appErrorCodes.spendCeiling,
        "A relayed request needs a spend hold."
      );
    }
    const state = await accountState(request, policy, ctl);
    const route = routeOf(priceClassOf(relayedApp, state.managed), false, true);
    const price =
      appCallPricing({
        kind: "app-call",
        route,
        calls: 1,
        state: "finished",
      }) ?? 0;
    if (!(await hold.reserve(price))) {
      throw hold.refusedBy?.() === "plan"
        ? refuse(
            appErrorCodes.planLimit,
            "This month's relayed calls are used up."
          )
        : refuse(
            appErrorCodes.spendCeiling,
            "That would pass the spend ceiling."
          );
    }
    let used = 0;
    let accounted: "finished" | "abandoned" | undefined;
    try {
      const spec: SessionSpec = {
        owner: request.owner,
        app: relayedApp,
        accountId: request.accountId,
        readOnly: false,
        injectionCheck: policy.injectionCheckOnResults,
        relay: true,
      };
      const sessionId = await relaySession(spec, ctl);
      const url = new URL(request.url);
      const parameters: JsonValue[] = [
        ...[...url.searchParams].map(([name, value]) => ({
          name,
          value,
          type: "query",
        })),
        ...Object.entries(request.headers).map(([name, value]) => ({
          name,
          value,
          type: "header",
        })),
      ];
      const sent: JsonObject = {
        toolkit_slug: relayedApp,
        endpoint: `${url.origin}${url.pathname}`,
        method: request.method,
        parameters,
      };
      if (request.body !== undefined) sent.body = request.body;
      let answer;
      try {
        answer = await shared.wire.send("POST", sessionPath(sessionId), {
          body: sent,
          signal: ctl.signal,
        });
      } catch (cause) {
        used = price;
        // Answered past the cap (RLY9): it reached Outlook and came back, and nothing of it is
        // handed over. Its own code, never "did not answer", so a read can ask again for less.
        if (cause instanceof AnswerTooLargeError) {
          accounted = "finished";
          throw cause;
        }
        // Sent and never answered: it may have reached Outlook, and it is never sent again.
        accounted = "abandoned";
        if (ctl.signal.aborted) throw cause;
        throw new VendorStatusError(
          appErrorCodes.unavailable,
          "The connection service did not answer.",
          { status: 0, reason: "unreachable", retryable: false }
        );
      }
      const result = relayedSchema.safeParse(answer.body);
      const answered = answer.status >= 200 && answer.status < 300;
      if (!answered && !result.success) {
        if (answer.status >= 500) {
          used = price;
          accounted = "abandoned";
        }
        if (
          answer.status === 404 ||
          answer.vendorCode === sessionNotFoundCode
        ) {
          shared.sessions.delete(sessionKey(spec));
        }
        if (answer.status === 422) checked.delete(accountKey(request));
        throw relayRefusalOf(answer, answer.retryAfterMs);
      }
      used = price;
      accounted = "finished";
      if (!result.success) {
        throw refuse(
          appErrorCodes.unavailable,
          "The relayed answer did not read."
        );
      }
      const relayed = { ...result.data, ...carriedOf(answer.body) };
      if (relayed.binaryData !== undefined && relayed.binaryData !== null) {
        throw refuse(appErrorCodes.fileRefused, "The answer carried a file.");
      }
      if (relayed.result_type !== "completed") {
        throw refuse(
          relayed.result_type === "blocked" ||
            relayed.result_type === "input_required"
            ? appErrorCodes.policyRefused
            : appErrorCodes.unavailable,
          "The relayed request did not complete."
        );
      }
      // Graph's own body: a staged file's keys or a file's inline bytes are refused, and a link in
      // someone's words is not a file. Found after the request ran, so `fileRefused`, never the
      // code of a file refused before sending (OLK15).
      if (
        shared.holdsStagedFileKey(relayed.data) ||
        carriesFileBytes(relayed.data)
      ) {
        throw refuse(appErrorCodes.fileRefused, "The answer carried a file.");
      }
      const status = relayed.status;
      if (status === undefined || status < 200 || status > 599) {
        throw refuse(
          appErrorCodes.unavailable,
          "The relayed answer had no status."
        );
      }
      return rebuilt(status, relayed.data, relayed.headers);
    } finally {
      hold.settle(price, used);
      if (accounted !== undefined) {
        ctl.account?.({ kind: "app-call", route, calls: 1, state: accounted });
      }
    }
  };

  return {
    relay,
    forget: (prefix) => {
      for (const key of checked.keys()) {
        if (key.startsWith(prefix)) checked.delete(key);
      }
    },
  };
}
