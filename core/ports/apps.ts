/**
 * A person's other apps, reached through a connection service's catalogue (CMB3, the apps plan
 * 3.1). The adapter keeps no token: the service holds each sign-in, and every call names our opaque
 * owner ref and the one connected account it may use. Every refusal is a `PortError` with one of
 * `appErrorCodes`, decided from a status and a machine-readable code, never from the service's
 * words.
 */
import type { JsonObject, JsonValue } from "../control-plane/types";
import type { Ctl } from "./common";

export type AppActionKind = "read" | "write";
/** `key`: typed on our own page. `oauth-own`: our own developer app. `oauth-managed`: the service's shared one-tap app. */
export type AppConnectKind = "key" | "oauth-own" | "oauth-managed";

/**
 * Whether a call needs the zero-retention proof (CMB1a). `proof-required`: every call is refused
 * unless the proof holds, and a shared one-tap app is refused outright. `founders-test`: the two
 * founders' own test accounts at status `internal`, where calls run without the proof and the
 * service keeps what each request and response said (a year by default). Only the composition sets
 * it, from the market's status; a request's own value is replaced there, and absent means strict.
 */
export type AppRetentionMode = "proof-required" | "founders-test";

/** What one call may do, set by the composition from the settings file for the market's status. */
export interface AppCallPolicy {
  readonly retention: AppRetentionMode;
  /** CMB9: the service's own check of each result for injected instructions, beside ours. Needs a paid plan. */
  readonly injectionCheckOnResults: boolean;
  readonly proof: {
    readonly canaryEveryMs: number;
    readonly staleAfterMs: number;
    readonly authConfigTtlMs: number;
    readonly afterCheckEveryCallUpTo: number;
    readonly afterCheckSampleOneIn: number;
  };
  /** Longest result shown at once, in characters; the caller hands over only that first part. */
  readonly maxResultChars: number;
  /**
   * The most of a read's answer read on past the read cap, its first part kept (RLY61): past this
   * the read fails as too large. Bytes read, never bytes held.
   */
  readonly readScanBytes: number;
  /**
   * The relay's own reading (OLK): how long the account's and its sign-in's state, read before a
   * relayed request, stand before they are read again.
   */
  readonly relay: { readonly checkTtlMs: number };
}

export interface AppEntry {
  readonly app: string;
  readonly name: string;
  /** Every way this app can be connected here, the first preferred. */
  readonly connect: readonly AppConnectKind[];
  /**
   * The provider id of our own connector for this app, where we have one (CMB10). The caller offers
   * the catalogue's entry only at `internal` and only while that connector is unavailable.
   */
  readonly ours?: string | undefined;
}

export interface AppAction {
  readonly app: string;
  readonly action: string;
  readonly version: string;
  readonly name: string;
  readonly summary: string;
  /** From the service's hints, our structural rules and the reviewed overrides: never looser than `write`. */
  readonly kind: AppActionKind;
  /** The argument keys exactly as the schema names them: a question's labels are these, never its prose. */
  readonly argumentKeys: readonly string[];
  /**
   * Arguments the schema marks as the identifier of an object (a string or integer named as an id,
   * never an address, a link, a number to call or a recipient). Only these may take a value our own
   * read issued (the cold review's HIGH finding); every other value must be the person's own.
   */
  readonly identifierArgs: readonly string[];
  /** Keys in the output schema that hold an object's identifier: the only values a read may issue. */
  readonly identifierOutputs: readonly string[];
  /** Over the version, input schema and hints; a run whose live schema differs is refused. */
  readonly schemaHash: string;
  /** Always false for an offered action: anything with a file in or out is never offered. */
  readonly returnsFile: boolean;
}

export interface AppKeyField {
  readonly name: string;
  readonly label: string;
  readonly secret: boolean;
  readonly required: boolean;
}

export interface AppAccountRef {
  /** `u_` and 64 hex characters, keyed from our user id; anything else is refused before a request. */
  readonly owner: string;
  readonly accountId: string;
  readonly app: string;
}

/**
 * A spend hold for one call (the cold review's cost finding): the adapter reserves the call's list
 * price before anything is sent and settles what it actually used after, so calls running at once
 * cannot pass a ceiling between them. A false from `reserve` refuses the call.
 */
export interface AppSpendHold {
  reserve(micros: number): Promise<boolean>;
  settle(reservedMicros: number, usedMicros: number): void;
  /**
   * Which ceiling refused the last `reserve` (OLK): money, or a count the service's plan allows,
   * so a relayed request can say `apps.plan_limit` rather than `apps.spend_ceiling`.
   */
  readonly refusedBy?: (() => "spend" | "plan" | undefined) | undefined;
}

export type AppRunResult =
  | {
      readonly ok: true;
      readonly data: JsonValue;
      /** The service's log id, for our own trace; never shown to anyone. */
      readonly callRef: string;
      /**
       * The whole result is longer than `maxResultChars`, or was past the read cap and only its
       * first part was kept (RLY61): the caller hands over the first part alone (CMX4).
       */
      readonly oversize: boolean;
    }
  | {
      readonly ok: false;
      readonly vendorStatus?: number | undefined;
      /** A closed code from `appErrorCodes` or the app's own failure, never the service's words. */
      readonly error: string;
    };

export interface AppRunRequest extends AppAccountRef {
  readonly action: string;
  readonly version: string;
  readonly kind: AppActionKind;
  readonly arguments: JsonObject;
  /** For a write: the hash the person was shown. The live schema must still match it. */
  readonly schemaHash?: string | undefined;
  readonly policy?: AppCallPolicy | undefined;
  readonly hold?: AppSpendHold | undefined;
}

export interface AppCatalogPort {
  /** From the reviewed snapshot; the caller applies its own allowlist. */
  listApps(ctl: Ctl): Promise<readonly AppEntry[]>;
  actionsOf(
    request: { readonly app: string },
    ctl: Ctl
  ): Promise<readonly AppAction[]>;
  /** The snapshot's entry, checked against the live schema: a changed one is refused. */
  describe(
    request: { readonly app: string; readonly action: string },
    ctl: Ctl
  ): Promise<AppAction>;
  keyFields(
    request: { readonly app: string },
    ctl: Ctl
  ): Promise<readonly AppKeyField[]>;
  /**
   * The ways each of these apps can be connected now, of those its entry lists and in that order:
   * each one the service has set up and enabled for it, that this call's policy may use (the
   * round-2 diagnosis's y4 fold-in, decision SXSF-13). A link is made for the first of these, never
   * for a sign-in nobody enabled, which would fail only once pressed, and every place that says how
   * an app connects reads the same answer, one for them all (step F's cold check). An app with no
   * way has an empty list; one the service or the market does not offer is left out.
   */
  connectWays(
    request: {
      readonly apps: readonly string[];
      readonly policy?: AppCallPolicy | undefined;
    },
    ctl: Ctl
  ): Promise<
    readonly {
      readonly app: string;
      readonly ways: readonly AppConnectKind[];
    }[]
  >;
  startConnect(
    request: {
      readonly owner: string;
      readonly app: string;
      readonly policy?: AppCallPolicy | undefined;
    },
    ctl: Ctl
  ): Promise<{
    readonly url: string;
    readonly accountId: string;
    readonly expiresAt: number;
  }>;
  connectWithKey(
    request: {
      readonly owner: string;
      readonly app: string;
      readonly fields: Readonly<Record<string, string>>;
      readonly policy?: AppCallPolicy | undefined;
    },
    ctl: Ctl
  ): Promise<{ readonly accountId: string }>;
  completeConnect(
    request: { readonly owner: string; readonly sessionUri: string },
    ctl: Ctl
  ): Promise<{ readonly accountId: string; readonly app: string }>;
  shownAs(request: AppAccountRef, ctl: Ctl): Promise<string | undefined>;
  run(request: AppRunRequest, ctl: Ctl): Promise<AppRunResult>;
  /**
   * Revoke where the app allows it, then delete at the service. Resolves only once the service has
   * answered the delete (200, or 404 for one already gone); otherwise it throws, so the caller keeps
   * its row as `deleting` and its sweep tries again (the cold review's disconnect finding).
   */
  disconnect(
    request: AppAccountRef,
    ctl: Ctl
  ): Promise<{ readonly revoke: "revoked" | "unsupported" | "failed" }>;
  forgetOwner(
    request: { readonly owner: string },
    ctl: Ctl
  ): Promise<{ readonly deleted: number; readonly failed: number }>;
  retentionProof(
    request: { readonly policy?: AppCallPolicy | undefined },
    ctl: Ctl
  ): Promise<{
    readonly proven: boolean;
    readonly at?: number | undefined;
    readonly reason?: string | undefined;
  }>;
}

/**
 * One request of our own Outlook adapters, carried on the account the service holds for the person
 * (OLK1, OLK3): exactly the method, address, headers and JSON body the adapter would have sent
 * with a token of ours, which the relay checks against its route table before anything leaves.
 * Only the composition calls it, from `compose/gated-ports/connectors.ts`; `stack.apps` has no
 * such method, so nothing else can.
 */
export interface AppRelayRequest extends AppAccountRef {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: JsonObject | undefined;
  /** Set by the composition from the market's status, never by a caller. */
  readonly policy?: AppCallPolicy | undefined;
  /** Required in practice: a relayed request with no hold is refused before it is sent. */
  readonly hold?: AppSpendHold | undefined;
}

/**
 * The relay (OLK3). The answer is the app's own HTTP answer, rebuilt with only its status, its
 * `content-type` and `retry-after` and its JSON body; every refusal of the service's is a
 * `PortError` with one of `appErrorCodes`, and nothing is retried.
 */
export interface AppRelayPort {
  relay(request: AppRelayRequest, ctl: Ctl): Promise<Response>;
}

/** Every closed code an apps refusal carries (apps plan 1.7, with the cold review's additions). */
export const appErrorCodes = {
  retentionUnproven: "apps.retention_unproven",
  retentionBreach: "apps.retention_breach",
  notRead: "apps.not_read",
  policyRefused: "apps.policy_refused",
  ownerMismatch: "apps.owner_mismatch",
  sessionMismatch: "apps.session_mismatch",
  schemaChanged: "apps.schema_changed",
  /** What came back carried a file: the call ran, and nothing of the file is handed over. */
  fileRefused: "apps.file_refused",
  /**
   * A file in or out, refused before anything was sent (OLK3, OLK10): an action that moves one, a
   * file's bytes in the arguments, a draft or send with files or an attachment's read on a held
   * account. Nothing ran, so nothing can have changed.
   */
  fileWithheld: "apps.file_withheld",
  sharedAppRefused: "apps.shared_app_refused",
  notOffered: "apps.not_offered",
  reconnect: "apps.reconnect",
  rate: "apps.rate",
  unavailable: "apps.unavailable",
  keyRefused: "apps.key_refused",
  spendCeiling: "apps.spend_ceiling",
  /** The app itself answered that the action failed. */
  appFailed: "apps.app_failed",
  badRequest: "apps.bad_request",
  /** A relayed request that is not one our own adapters make (OLK3): nothing was sent. */
  routeRefused: "apps.route_refused",
  /** The service's plan, or our own count under it, allows no more of these this month (OLK5). */
  planLimit: "apps.plan_limit",
  /**
   * The service refused to relay at all (a 401 or 403 on the relay route, or an address it would
   * not carry): our relay's own refusal, never our key's, so the catalogue does not page (OLK4).
   */
  proxyRefused: "apps.proxy_refused",
  /** More messages in one change than a relayed change may carry (OLK3). Nothing was sent. */
  tooMany: "apps.too_many",
  /**
   * The answer was more than one read takes (`vendorCalls.answerBytes`, RLY9): the call ran, and
   * nothing of what came back is handed over, never a part of it as if it were the whole.
   */
  tooLarge: "apps.too_large",
} as const;

/** The opaque owner ref the service may see: never a number, an address or our own id. */
export const appOwnerRefPattern = /^u_[0-9a-f]{64}$/u;

/** The strict policy, used wherever none is given: proof required, no hooks. */
export const strictAppCallPolicy = {
  retention: "proof-required",
  injectionCheckOnResults: false,
  proof: {
    canaryEveryMs: 900_000,
    staleAfterMs: 1_200_000,
    authConfigTtlMs: 300_000,
    afterCheckEveryCallUpTo: 2000,
    afterCheckSampleOneIn: 10,
  },
  maxResultChars: 12_000,
  readScanBytes: 256 * 1024 * 1024,
  relay: { checkTtlMs: 60_000 },
} as const satisfies AppCallPolicy;
