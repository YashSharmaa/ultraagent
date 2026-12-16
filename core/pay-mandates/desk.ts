/**
 * The payments desk: sets mandates on the person's yes, pays under them, asks outside them, signs a
 * record of each, sends a receipt, refunds, and never charges twice for one payment (decisions PM1
 * to PM14). Pure apart from what it is handed: the book, the providers the composition made
 * available for this market, the ledger's signing key, the settings and a clock.
 *
 * Idempotency, in three layers (PM6):
 * 1. One payment is one key: sha256 of the person and the caller's own request id. The book's
 *    `claim` makes the row once; a retry gets that row back, and a settled row is answered from the
 *    book with no call to the processor at all.
 * 2. A row still `claimed` (a crash, or a lost answer) asks the processor for a payment under the
 *    same key before charging, and two calls in this process share one charge.
 * 3. The processor's own idempotency carries the same key (Stripe's `Idempotency-Key`, PayPal's
 *    `PayPal-Request-Id`, Cashfree's `x-idempotency-key`, Razorpay's order receipt, PayU's txnid),
 *    so even a charge sent twice is one payment there.
 */
import { ap2OpenMandateSdJwt, ap2PaymentMandateSdJwt } from "./ap2";
import { canonicalOf } from "./canonical";
import type { PaymentCrypto } from "./canonical";
import { refuseCardData } from "./card-check";
import type { PayMandatesConfig } from "./config";
import {
  actionText,
  failedText,
  mandateQuestion,
  mandateSummary,
  offText,
  outsideQuestion,
  receiptText,
  refundText,
  scheduledText,
} from "./copy";
import { checkAgainstMandates } from "./evaluate";
import type { OutsideReason, Spent } from "./evaluate";
import type { PaymentBook } from "./ledger";
import { draftMandate, liveStatus, termsHashOf, withToken } from "./mandate";
import { signRecord } from "./records";
import { limitsFor } from "./schemes";
import type {
  ApprovalKind,
  ApprovalRecord,
  ChargeResult,
  LedgerEntry,
  Mandate,
  PaymentRequest,
  PaymentToken,
  SignedRecord,
} from "./types";
import { PortError } from "../ports/common";
import type { Ctl } from "../ports/common";
import type {
  AgentCommerceScheme,
  MandatePaymentsPort,
} from "../ports/mandate-payments";

export interface PaymentDeskDeps {
  readonly book: PaymentBook;
  /** Only the providers this market may use, each in test mode unless its live switch is on. */
  readonly providers: ReadonlyMap<string, MandatePaymentsPort>;
  readonly crypto: PaymentCrypto;
  readonly config: PayMandatesConfig;
  readonly now: () => number;
  /**
   * The payer's own contact details, for a processor that sends them with every debit of an
   * Indian e-mandate (Razorpay). Read from their profile at the moment of paying, never stored here.
   */
  readonly payerOf?:
    | ((personRef: string) => Promise<
        | {
            readonly name?: string | undefined;
            readonly email?: string | undefined;
            readonly phone?: string | undefined;
          }
        | undefined
      >)
    | undefined;
}

export type PayOutcome =
  | { readonly kind: "off"; readonly text: string }
  | { readonly kind: "refused"; readonly why: string }
  | {
      readonly kind: "ask";
      readonly text: string;
      readonly reasons: readonly OutsideReason[];
      /** Binds a later yes to exactly this payment, method and moment. */
      readonly yesHash: string;
      readonly askedAt: string;
      /** The saved method a yes would use. Absent: there is none, so hand the payment off. */
      readonly method?: string | undefined;
    }
  | {
      readonly kind: "paid";
      readonly text: string;
      readonly idempotencyKey: string;
      readonly providerPaymentId: string;
      readonly record?: SignedRecord | undefined;
    }
  | {
      readonly kind: "scheduled" | "pending" | "needs_person";
      readonly text: string;
      readonly idempotencyKey: string;
      readonly url?: string | undefined;
      readonly record?: SignedRecord | undefined;
    }
  | {
      readonly kind: "failed";
      readonly text: string;
      readonly idempotencyKey: string;
      readonly record?: SignedRecord | undefined;
    }
  /** The processor's answer never came. Nothing is assumed; the same call later finds out. */
  | { readonly kind: "unknown"; readonly idempotencyKey: string };

/** `PaymentDesk.issueSharedToken`: the one-payment credential for a seller, or why there is none. */
export type SharedTokenOutcome =
  | { readonly kind: "off"; readonly text: string }
  | { readonly kind: "refused"; readonly why: string }
  | {
      readonly kind: "issued";
      readonly credentialRef: string;
      /** `requires_action`: the person finishes their bank's step before the seller can charge. */
      readonly state: "active" | "requires_action";
      readonly idempotencyKey: string;
      readonly record?: SignedRecord | undefined;
    }
  /** The scheme's answer never came. Nothing is assumed; the same call later finds out. */
  | { readonly kind: "unknown"; readonly idempotencyKey: string };

/** `PaymentDesk.assess`: what paying this request would do, read with no side effect. */
export type Assessed =
  | { readonly kind: "off"; readonly text: string }
  | { readonly kind: "refused"; readonly why: string }
  /** The request is on the book already: paying it again resumes it, and asks nothing new. */
  | { readonly kind: "known" }
  | { readonly kind: "inside" }
  | {
      readonly kind: "outside";
      readonly reasons: readonly OutsideReason[];
      /** `outsideQuestion`: the desk's one question, with its reasons. */
      readonly question: string;
    };

export type RefundOutcome =
  | { readonly kind: "refused"; readonly why: string }
  | {
      readonly kind: "refunded" | "failed";
      readonly text: string;
      readonly idempotencyKey: string;
      readonly record?: SignedRecord | undefined;
    };

/** States that hold money or may: they count against a mandate's budget until they fail. */
const holdsMoney: ReadonlySet<LedgerEntry["state"]> = new Set([
  "claimed",
  "succeeded",
  "pending",
  "scheduled",
  "requires_action",
]);

export class PaymentDesk {
  readonly #deps: PaymentDeskDeps;
  /** Charges under way in this process, by key, so two calls share one. */
  readonly #inflight = new Map<string, Promise<PayOutcome>>();
  /** One refund per key in this process: a second caller waits for the first one's answer. */
  readonly #refunding = new Map<string, Promise<RefundOutcome>>();
  /** Each person's records are appended one at a time, so the chain never forks. */
  readonly #recordQueue = new Map<string, Promise<unknown>>();

  constructor(deps: PaymentDeskDeps) {
    this.#deps = deps;
  }

  #iso() {
    return new Date(this.#deps.now()).toISOString();
  }

  // Mandates -----------------------------------------------------------------

  /** A draft from what the agent proposed, read back for the person's yes. Nothing is active yet. */
  async proposeMandate(input: {
    readonly personRef: string;
    readonly proposal: unknown;
  }) {
    if (!this.#deps.config.enabled)
      return { kind: "off", text: offText } as const;
    const draft = draftMandate({
      crypto: this.#deps.crypto,
      personRef: input.personRef,
      proposal: input.proposal,
      now: this.#deps.now(),
    });
    if (!draft.ok)
      return { kind: "invalid", problems: draft.problems } as const;
    await this.#deps.book.putMandate(draft.mandate);
    return this.#confirmQuestion(draft.mandate);
  }

  #confirmQuestion(mandate: Mandate) {
    return {
      kind: "confirm",
      mandateId: mandate.id,
      termsHash: mandate.termsHash,
      text: `${mandateSummary(mandate)}\n${mandateQuestion}`,
    } as const;
  }

  /** The processor's own page where they save a way to pay, with the mandate's limits. */
  async startSetup(
    input: {
      readonly personRef: string;
      readonly mandateId: string;
      readonly country: string;
      readonly returnUrl: string;
      readonly payer?: {
        readonly name?: string | undefined;
        readonly email?: string | undefined;
        readonly phone?: string | undefined;
      };
    },
    ctl: Ctl
  ) {
    if (!this.#deps.config.enabled)
      return { kind: "off", text: offText } as const;
    const mandate = await this.#own(input.personRef, input.mandateId);
    if (mandate?.status !== "draft") {
      return { kind: "refused", why: "no_draft" } as const;
    }
    const provider = this.#providerFor(input.country, mandate.currency);
    if (!provider) return { kind: "refused", why: "no_provider" } as const;
    const started = await provider.startSetup(
      {
        setupId: this.#deps.crypto.digest(`setup-v1\n${mandate.id}`),
        maxAmount: {
          amountMinor: mandate.perPaymentMaxMinor,
          currency: mandate.currency,
        },
        budget: {
          amountMinor: mandate.budgetMinor,
          currency: mandate.currency,
        },
        expiresAt: mandate.expiresAt,
        frequency: mandate.frequency,
        description: mandate.description,
        returnUrl: input.returnUrl,
        payer: input.payer,
      },
      ctl
    );
    return {
      kind: "setup",
      provider: provider.provider,
      setupRef: started.setupRef,
      url: started.url,
    } as const;
  }

  /** The saved method, attached to the draft: new terms, so the person's yes is asked again. */
  async finishSetup(
    input: {
      readonly personRef: string;
      readonly mandateId: string;
      readonly provider: string;
      readonly setupRef: string;
    },
    ctl: Ctl
  ) {
    const mandate = await this.#own(input.personRef, input.mandateId);
    const provider = this.#deps.providers.get(input.provider);
    if (mandate?.status !== "draft" || !provider) {
      return { kind: "refused", why: "no_draft" } as const;
    }
    const outcome = await provider.finishSetup(input.setupRef, ctl);
    if (outcome.state === "pending") return { kind: "pending" } as const;
    if (outcome.state === "failed") {
      return { kind: "refused", why: `setup_${outcome.reason}` } as const;
    }
    const next = withToken(this.#deps.crypto, mandate, outcome.token);
    await this.#deps.book.putMandate(next);
    return this.#confirmQuestion(next);
  }

  /** The person's yes to exactly the terms they were shown. */
  async confirmMandate(input: {
    readonly personRef: string;
    readonly mandateId: string;
    readonly termsHash: string;
  }) {
    if (!this.#deps.config.enabled)
      return { kind: "off", text: offText } as const;
    const mandate = await this.#own(input.personRef, input.mandateId);
    if (mandate?.status !== "draft") {
      return { kind: "refused", why: "no_draft" } as const;
    }
    const recomputed = termsHashOf(this.#deps.crypto, mandate);
    if (
      input.termsHash !== mandate.termsHash ||
      recomputed !== mandate.termsHash
    ) {
      return { kind: "refused", why: "terms_changed" } as const;
    }
    const at = this.#iso();
    const active: Mandate = { ...mandate, status: "active", confirmedAt: at };
    await this.#deps.book.putMandate(active);
    const record = await this.#record(
      {
        kind: "mandate_confirmed",
        personRef: active.personRef,
        at,
        mandateId: active.id,
        mandateTermsHash: active.termsHash,
        tokenRef: active.token?.tokenRef,
        provider: active.token?.provider,
      },
      () => ap2OpenMandateSdJwt(this.#deps.crypto, active)
    );
    return { kind: "active", mandate: active, record } as const;
  }

  /**
   * Revoked here first, so nothing new is paid under it. A processor that makes a debit we asked for
   * on its own is then told to stop the mandate (cold audit 116). `stopped` is false only when a
   * debit already asked for under it may still be made there: the stop was not taken, or that
   * processor is not reachable from here. Settling one under a revoked mandate only looks it up.
   */
  async revokeMandate(
    input: {
      readonly personRef: string;
      readonly mandateId: string;
    },
    ctl: Ctl
  ) {
    const mandate = await this.#own(input.personRef, input.mandateId);
    if (!mandate) return { kind: "refused", why: "no_mandate" } as const;
    const at = this.#iso();
    await this.#deps.book.putMandate({
      ...mandate,
      status: "revoked",
      revokedAt: at,
    });
    const record = await this.#record({
      kind: "mandate_revoked",
      personRef: mandate.personRef,
      at,
      mandateId: mandate.id,
      mandateTermsHash: mandate.termsHash,
    });
    return {
      kind: "revoked",
      record,
      stopped: await this.#stopAtProcessor(mandate, ctl),
    } as const;
  }

  /** Whether no debit asked for under this mandate can still be made at its processor. */
  async #stopAtProcessor(mandate: Mandate, ctl: Ctl) {
    const { token } = mandate;
    if (!token) return true;
    const provider = this.#deps.providers.get(token.provider);
    if (provider) {
      try {
        await provider.cancelMandate(token, ctl);
        return true;
      } catch {
        return false;
      }
    }
    // Its processor is not reachable from here: stopped only if nothing waits on a debit there.
    const entries = await this.#deps.book.entriesUnder(mandate.id);
    return !entries.some(
      (entry) => entry.state === "scheduled" || entry.state === "claimed"
    );
  }

  /**
   * One mandate as it stands now, by its id alone, for the mandate page (AGB-p6-p7-3): the page's
   * signed link names the id and the terms, and the mandate itself names whose it is.
   */
  async mandateById(mandateId: string): Promise<Mandate | undefined> {
    const mandate = await this.#deps.book.mandate(mandateId);
    return mandate === undefined
      ? undefined
      : { ...mandate, status: liveStatus(mandate, this.#deps.now()) };
  }

  async mandatesOf(personRef: string) {
    const now = this.#deps.now();
    const mandates = await this.#deps.book.mandatesOf(personRef);
    return mandates.map((mandate): Mandate =>
      Object.assign({}, mandate, { status: liveStatus(mandate, now) })
    );
  }

  // Payments -----------------------------------------------------------------

  keyFor(request: Pick<PaymentRequest, "personRef" | "requestId">) {
    return this.#deps.crypto.digest(
      `pay-key-v1\n${request.personRef}\n${request.requestId}`
    );
  }

  /** Pay under a mandate, or say what to ask. A retry with the same request id is the same payment. */
  async pay(request: PaymentRequest, ctl: Ctl): Promise<PayOutcome> {
    if (!this.#deps.config.enabled) return { kind: "off", text: offText };
    const problem = requestProblem(request);
    if (problem) return { kind: "refused", why: problem };
    refuseCardData(request, "request");
    const key = this.keyFor(request);
    const existing = await this.#deps.book.entry(key);
    if (existing) return this.#resume(existing, request, ctl);
    if (await this.#inFlight(request))
      return { kind: "refused", why: "earlier_unsettled" };

    const now = this.#deps.now();
    const mandates = await this.#deps.book.mandatesOf(request.personRef);
    const verdict = await this.#verdictOf(mandates, request, now);
    if (verdict.verdict === "outside") {
      const token = this.#methodForYes(mandates, request, verdict.nearest);
      const askedAt = new Date(now).toISOString();
      return {
        kind: "ask",
        text: outsideQuestion(request, verdict.reasons),
        reasons: verdict.reasons,
        yesHash: this.#yesHash(request, token, askedAt),
        askedAt,
        method: token?.display,
      };
    }
    const token = verdict.mandate.token;
    if (!token) return { kind: "refused", why: "no_saved_method" };
    return this.#execute({
      key,
      request,
      token,
      kind: "paid_under_mandate",
      mandate: verdict.mandate,
      ctl,
    });
  }

  /**
   * What `pay` would do with this request, with no side effect: nothing is claimed, charged or
   * kept (the founders' answer F11, C3F11). The tool asks its one question from this, with the
   * desk's own reasons, and pays on that yes only while the reasons are still those asked.
   */
  async assess(request: PaymentRequest): Promise<Assessed> {
    if (!this.#deps.config.enabled) return { kind: "off", text: offText };
    const problem = requestProblem(request);
    if (problem) return { kind: "refused", why: problem };
    if (await this.#deps.book.entry(this.keyFor(request))) {
      return { kind: "known" };
    }
    const mandates = await this.#deps.book.mandatesOf(request.personRef);
    const verdict = await this.#verdictOf(mandates, request, this.#deps.now());
    return verdict.verdict === "inside"
      ? { kind: "inside" }
      : {
          kind: "outside",
          reasons: verdict.reasons,
          question: outsideQuestion(request, verdict.reasons),
        };
  }

  /** A payment against their mandates, with what each has spent. */
  async #verdictOf(
    mandates: readonly Mandate[],
    request: PaymentRequest,
    now: number
  ) {
    const spentBy = new Map(
      await Promise.all(
        mandates.map(
          async (mandate) =>
            [
              mandate.id,
              await this.#deps.book.entriesUnder(mandate.id),
            ] as const
        )
      )
    );
    return checkAgainstMandates({
      mandates,
      request,
      now,
      indiaAfaFreeLimitMinor: this.#deps.config.indiaAfaFreeLimitMinor,
      spentFor: (mandate, since) =>
        spentSince(spentBy.get(mandate.id) ?? [], since),
    });
  }

  /** Pay what the person said yes to, after an `ask`. The yes binds the payment, method and moment. */
  async payWithYes(
    input: {
      readonly request: PaymentRequest;
      readonly yesHash: string;
      readonly askedAt: string;
    },
    ctl: Ctl
  ): Promise<PayOutcome> {
    if (!this.#deps.config.enabled) return { kind: "off", text: offText };
    const { request } = input;
    const problem = requestProblem(request);
    if (problem) return { kind: "refused", why: problem };
    refuseCardData(request, "request");
    const key = this.keyFor(request);
    const existing = await this.#deps.book.entry(key);
    if (existing) return this.#resume(existing, request, ctl);
    if (await this.#inFlight(request))
      return { kind: "refused", why: "earlier_unsettled" };
    const age = this.#deps.now() - Date.parse(input.askedAt);
    if (!(age >= 0 && age <= this.#deps.config.yesValidMinutes * 60_000)) {
      return { kind: "refused", why: "yes_expired" };
    }
    const mandates = await this.#deps.book.mandatesOf(request.personRef);
    // The card the question was asked with: the nearest mandate's, as `pay` chose it (finding 303).
    const verdict = await this.#verdictOf(mandates, request, this.#deps.now());
    const token = this.#methodForYes(
      mandates,
      request,
      verdict.verdict === "outside" ? verdict.nearest : verdict.mandate
    );
    if (!token) return { kind: "refused", why: "no_saved_method" };
    if (this.#yesHash(request, token, input.askedAt) !== input.yesHash) {
      return { kind: "refused", why: "yes_mismatch" };
    }
    return this.#execute({
      key,
      request,
      token,
      kind: "paid_with_yes",
      yesHash: input.yesHash,
      ctl,
    });
  }

  /**
   * A one-payment credential for one seller, under a mandate (agent protocols, P6; PM9,
   * AGB-p6-p7-4): a shared payment token the seller charges itself, carrying `limitsFor`'s limits
   * (this payment's amount at most, one use, the seller named) and an end no later than
   * `lifetimeMs` from now or the mandate's own. Only inside a mandate the person confirmed, and
   * only from its saved card; the caller has already asked the person, with the payee and the
   * amount, as every payment does (R2X8). One request id is one credential: a retry returns the
   * first. It holds the mandate's budget as a pending payment until it is spent or lapses.
   */
  async issueSharedToken(
    input: {
      readonly request: PaymentRequest;
      readonly scheme: AgentCommerceScheme;
      /** The seller's own id at the scheme, as the seller gave it to us. */
      readonly sellerRef: string;
      readonly lifetimeMs: number;
      readonly returnUrl?: string | undefined;
    },
    ctl: Ctl
  ): Promise<SharedTokenOutcome> {
    if (!this.#deps.config.enabled) return { kind: "off", text: offText };
    const { request } = input;
    const problem = requestProblem(request);
    if (problem) return { kind: "refused", why: problem };
    refuseCardData(request, "request");
    const key = this.#deps.crypto.digest(
      `shared-token-v1\n${this.keyFor(request)}`
    );
    const existing = await this.#deps.book.entry(key);
    if (existing) {
      return existing.state === "claimed" ||
        existing.providerPaymentId === undefined
        ? { kind: "unknown", idempotencyKey: key }
        : {
            kind: "issued",
            credentialRef: existing.providerPaymentId,
            state:
              existing.state === "requires_action"
                ? "requires_action"
                : "active",
            idempotencyKey: key,
          };
    }
    const now = this.#deps.now();
    const mandates = await this.#deps.book.mandatesOf(request.personRef);
    const verdict = await this.#verdictOf(mandates, request, now);
    if (verdict.verdict === "outside") {
      return { kind: "refused", why: "outside_mandate" };
    }
    const { mandate } = verdict;
    const token = mandate.token;
    if (token?.kind !== "card" || !token.tokenRef.startsWith("pm_")) {
      return { kind: "refused", why: "method_unsupported" };
    }
    const limits = limitsFor(mandate, request);
    const ends = Math.min(Date.parse(limits.expiresAt), now + input.lifetimeMs);
    const at = new Date(now).toISOString();
    const claimed = await this.#deps.book.claim({
      idempotencyKey: key,
      personRef: request.personRef,
      requestId: request.requestId,
      mandateId: mandate.id,
      provider: input.scheme.scheme,
      payee: request.payee,
      amount: request.amount,
      purpose: request.purpose,
      state: "claimed",
      refundedMinor: 0,
      createdAt: at,
      updatedAt: at,
      tokenRef: token.tokenRef,
      method: token.display,
    });
    if (!claimed.created) return { kind: "unknown", idempotencyKey: key };
    let credential;
    try {
      credential = await input.scheme.issue(
        {
          token,
          limits: { ...limits, expiresAt: new Date(ends).toISOString() },
          sellerRef: input.sellerRef,
          idempotencyKey: key,
          returnUrl: input.returnUrl,
        },
        ctl
      );
    } catch (error) {
      if (error instanceof PortError && !error.retryable) {
        await this.#deps.book.updateEntry({
          ...claimed.entry,
          state: "failed",
          updatedAt: this.#iso(),
        });
        return { kind: "refused", why: error.code };
      }
      // No answer, or one we could not read: a retry with the same key finds what was issued.
      return { kind: "unknown", idempotencyKey: key };
    }
    const state =
      credential.state === "deactivated"
        ? "failed"
        : credential.state === "requires_action"
          ? "requires_action"
          : "pending";
    const record = await this.#record(
      {
        kind: "credential_issued",
        personRef: request.personRef,
        at: this.#iso(),
        mandateId: mandate.id,
        mandateTermsHash: mandate.termsHash,
        payee: request.payee,
        amount: request.amount,
        purpose: request.purpose,
        provider: input.scheme.scheme,
        tokenRef: token.tokenRef,
        providerPaymentId: credential.credentialRef,
        idempotencyKey: key,
        outcome: state,
      },
      (signed) =>
        this.#paymentMandateOf(signed, { ...claimed.entry, state }, token)
    );
    await this.#deps.book.updateEntry({
      ...claimed.entry,
      state,
      providerPaymentId: credential.credentialRef,
      updatedAt: record.record.at,
      recordId: record.record.id,
    });
    if (state === "failed")
      return { kind: "refused", why: "credential_deactivated" };
    return {
      kind: "issued",
      credentialRef: credential.credentialRef,
      state:
        credential.state === "requires_action" ? "requires_action" : "active",
      idempotencyKey: key,
      record,
    };
  }

  /** Where a payment that was not final has got to: a scheduled debit, a pending one. */
  async settle(
    personRef: string,
    idempotencyKey: string,
    ctl: Ctl
  ): Promise<PayOutcome> {
    const entry = await this.#deps.book.entry(idempotencyKey);
    if (!entry || entry.personRef !== personRef)
      return { kind: "refused", why: "no_payment" };
    if (entry.state === "claimed") {
      return this.#resume(entry, entryRequest(entry), ctl);
    }
    if (
      entry.state === "succeeded" ||
      entry.state === "failed" ||
      !entry.providerPaymentId
    ) {
      return outcomeOf(entry, entryRequest(entry), undefined);
    }
    const provider = this.#deps.providers.get(entry.provider);
    if (!provider) return { kind: "refused", why: "provider_off" };
    if (entry.state === "scheduled" && entry.mandateId !== undefined) {
      const mandate = await this.#deps.book.mandate(entry.mandateId);
      if (mandate?.status === "revoked") {
        return this.#settleRevoked(entry, mandate, provider, ctl);
      }
    }
    const result = await provider.status(entry.providerPaymentId, ctl);
    if (result.status === entry.state) {
      return outcomeOf(entry, entryRequest(entry), undefined);
    }
    return this.#finalize(entry, result);
  }

  /**
   * A debit asked for under a mandate since revoked: only looked up, never asked for by a status
   * call, which for some processors makes the debit (cold audit 116). Made there before the stop,
   * it is said as it stands; still waiting there, it waits; not there at all, it was never made.
   */
  async #settleRevoked(
    entry: LedgerEntry,
    mandate: Mandate,
    provider: MandatePaymentsPort,
    ctl: Ctl
  ): Promise<PayOutcome> {
    const found = await provider.findByKey(
      {
        idempotencyKey: entry.idempotencyKey,
        amount: entry.amount,
        token: mandate.token,
      },
      ctl
    );
    if (found?.status === "scheduled") {
      return outcomeOf(entry, entryRequest(entry), undefined);
    }
    return this.#finalize(
      entry,
      found === undefined
        ? {
            status: "failed",
            providerPaymentId: entry.providerPaymentId ?? "",
            failureCode: "mandate_revoked",
          }
        : { ...found, providerPaymentId: entry.providerPaymentId ?? "" }
    );
  }

  // Refunds ------------------------------------------------------------------

  async refund(
    input: {
      readonly personRef: string;
      readonly paymentKey: string;
      /** Left out: whatever has not been refunded yet. */
      readonly amountMinor?: number | undefined;
      /** The currency the refund was asked in: it must be the payment's own (finding 249). */
      readonly currency?: string | undefined;
      /** The caller's own id for this refund, stable across retries. */
      readonly requestId: string;
      readonly reason?: string | undefined;
    },
    ctl: Ctl
  ): Promise<RefundOutcome> {
    const payment = await this.#deps.book.entry(input.paymentKey);
    if (!payment || payment.personRef !== input.personRef || payment.refundOf) {
      return { kind: "refused", why: "no_payment" } as const;
    }
    if (
      input.currency !== undefined &&
      input.currency !== payment.amount.currency
    ) {
      return { kind: "refused", why: "currency" } as const;
    }
    const refundKey = this.#deps.crypto.digest(
      `refund-key-v1\n${input.paymentKey}\n${input.requestId}`
    );
    // Between this read and the write nothing awaits, so of eight runs at once one refunds and the
    // others wait for its answer: the processor hears it once and it is counted once (F2Y7d).
    const running = this.#refunding.get(refundKey);
    if (running) return running;
    const work = this.#refundOnce(input, payment, refundKey, ctl).finally(
      () => {
        this.#refunding.delete(refundKey);
      }
    );
    this.#refunding.set(refundKey, work);
    return work;
  }

  async #refundOnce(
    input: Parameters<PaymentDesk["refund"]>[0],
    payment: LedgerEntry,
    refundKey: string,
    ctl: Ctl
  ): Promise<RefundOutcome> {
    const done = await this.#deps.book.entry(refundKey);
    if (done && done.state !== "claimed") {
      return {
        kind: done.state === "failed" ? "failed" : "refunded",
        text: refundText(
          done.amount,
          payment.payee.name,
          done.state !== "succeeded"
        ),
        idempotencyKey: refundKey,
      } as const;
    }
    if (payment.state !== "succeeded" || !payment.providerPaymentId) {
      return { kind: "refused", why: "not_paid" } as const;
    }
    // A refund of it under another request id whose answer was lost may yet land, so it counts
    // against what is left: a retry under a new id never refunds twice (R2Y2). A pending one is
    // in `refundedMinor` already, so it is not counted again here (finding 117).
    const inFlight = (await this.#deps.book.entriesOf(payment.personRef))
      .filter(
        (entry) =>
          entry.refundOf === payment.idempotencyKey &&
          entry.idempotencyKey !== refundKey &&
          entry.state === "claimed"
      )
      .reduce((sum, entry) => sum + entry.amount.amountMinor, 0);
    const left = payment.amount.amountMinor - payment.refundedMinor - inFlight;
    const amountMinor = input.amountMinor ?? left;
    if (
      !Number.isInteger(amountMinor) ||
      amountMinor <= 0 ||
      amountMinor > left
    ) {
      return { kind: "refused", why: "over_refund" } as const;
    }
    const provider = this.#deps.providers.get(payment.provider);
    if (!provider) return { kind: "refused", why: "provider_off" } as const;
    const at = this.#iso();
    const amount = { amountMinor, currency: payment.amount.currency };
    const claimed = await this.#deps.book.claim({
      idempotencyKey: refundKey,
      personRef: payment.personRef,
      requestId: input.requestId,
      provider: payment.provider,
      payee: payment.payee,
      amount,
      purpose: `refund: ${payment.purpose}`,
      state: "claimed",
      refundedMinor: 0,
      createdAt: at,
      updatedAt: at,
      refundOf: payment.idempotencyKey,
    });
    if (!claimed.created && claimed.entry.state !== "claimed") {
      return this.#refundOnce(input, payment, refundKey, ctl);
    }
    const result = await provider.refund(
      {
        providerPaymentId: payment.providerPaymentId,
        captureRef: payment.captureRef,
        amount,
        idempotencyKey: refundKey,
        reason: input.reason,
      },
      ctl
    );
    const state = result.status;
    await this.#deps.book.updateEntry({
      ...claimed.entry,
      state,
      providerPaymentId: result.providerRefundId,
      updatedAt: this.#iso(),
    });
    if (state !== "failed") {
      const fresh =
        (await this.#deps.book.entry(payment.idempotencyKey)) ?? payment;
      await this.#deps.book.updateEntry({
        ...fresh,
        refundedMinor: fresh.refundedMinor + amountMinor,
        updatedAt: this.#iso(),
      });
    }
    const record = await this.#record({
      kind: "refund",
      personRef: payment.personRef,
      at: this.#iso(),
      mandateId: payment.mandateId,
      payee: payment.payee,
      amount,
      purpose: payment.purpose,
      provider: payment.provider,
      providerPaymentId: payment.providerPaymentId,
      providerRefundId: result.providerRefundId,
      idempotencyKey: refundKey,
      outcome: state === "failed" ? "failed" : "refunded",
    });
    return {
      kind: state === "failed" ? "failed" : "refunded",
      text: refundText(amount, payment.payee.name, state !== "succeeded"),
      idempotencyKey: refundKey,
      record,
    } as const;
  }

  /** The person asked us to forget: mandates, payments and records go (PM12). */
  async forget(personRef: string) {
    return this.#deps.book.forget(personRef);
  }

  // Inside -------------------------------------------------------------------

  /**
   * Another payment of theirs to the same payee, for the same amount, that may yet go through: a
   * claim whose answer was lost, or one pending, scheduled or waiting on them. A new request id
   * for it is the same payment tried again, so it charges nothing until the first is known (R2Y2).
   */
  async #inFlight(request: PaymentRequest) {
    const entries = await this.#deps.book.entriesOf(request.personRef);
    return entries.some(
      (entry) =>
        entry.refundOf === undefined &&
        entry.requestId !== request.requestId &&
        entry.payee.id === request.payee.id &&
        entry.amount.amountMinor === request.amount.amountMinor &&
        entry.amount.currency === request.amount.currency &&
        (entry.state === "claimed" ||
          entry.state === "pending" ||
          entry.state === "scheduled" ||
          entry.state === "requires_action")
    );
  }

  async #own(personRef: string, mandateId: string) {
    const mandate = await this.#deps.book.mandate(mandateId);
    return mandate?.personRef === personRef ? mandate : undefined;
  }

  #providerFor(country: string, currency: string) {
    const { providersByCountry, fallbackProviders } = this.#deps.config;
    const order = providersByCountry[country] ?? fallbackProviders;
    for (const id of order) {
      const provider = this.#deps.providers.get(id);
      if (provider?.currencies.includes(currency)) return provider;
    }
    return undefined;
  }

  /** The method a yes would use: the nearest mandate's, else the newest saved one that can pay this. */
  #methodForYes(
    mandates: readonly Mandate[],
    request: PaymentRequest,
    nearest: Mandate | undefined
  ): PaymentToken | undefined {
    const now = this.#deps.now();
    const usable = (mandate: Mandate | undefined) => {
      const token = mandate?.token;
      if (!mandate || !token) return undefined;
      if (mandate.status === "revoked" || liveStatus(mandate, now) === "draft")
        return undefined;
      const provider = this.#deps.providers.get(token.provider);
      return provider?.currencies.includes(request.amount.currency)
        ? token
        : undefined;
    };
    const first = usable(nearest);
    if (first) return first;
    const newest = mandates.toSorted((a, b) =>
      a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0
    );
    for (const mandate of newest) {
      const token = usable(mandate);
      if (token) return token;
    }
    return undefined;
  }

  #yesHash(
    request: PaymentRequest,
    token: PaymentToken | undefined,
    askedAt: string
  ) {
    return this.#deps.crypto.digest(
      `payment-yes-v1\n${canonicalOf({
        personRef: request.personRef,
        requestId: request.requestId,
        payee: { id: request.payee.id, name: request.payee.name },
        amount: request.amount,
        purpose: request.purpose,
        destination: request.destination,
        token: token
          ? { provider: token.provider, tokenRef: token.tokenRef }
          : null,
        askedAt,
      })}`
    );
  }

  async #execute(input: {
    readonly key: string;
    readonly request: PaymentRequest;
    readonly token: PaymentToken;
    readonly kind: ApprovalKind;
    readonly mandate?: Mandate | undefined;
    readonly yesHash?: string | undefined;
    readonly ctl: Ctl;
  }): Promise<PayOutcome> {
    const { request, token } = input;
    const provider = this.#deps.providers.get(token.provider);
    if (!provider) return { kind: "refused", why: "provider_off" };
    if (!provider.currencies.includes(request.amount.currency)) {
      return { kind: "refused", why: "currency" };
    }
    if (request.destination?.kind === "partner" && !provider.partnerPayouts) {
      return { kind: "refused", why: "partner_unsupported" };
    }
    const at = this.#iso();
    const claimed = await this.#deps.book.claim({
      idempotencyKey: input.key,
      personRef: request.personRef,
      requestId: request.requestId,
      mandateId: input.mandate?.id,
      yesHash: input.yesHash,
      provider: provider.provider,
      payee: request.payee,
      amount: request.amount,
      purpose: request.purpose,
      state: "claimed",
      refundedMinor: 0,
      createdAt: at,
      updatedAt: at,
      tokenRef: token.tokenRef,
      method: token.display,
    });
    if (!claimed.created)
      return this.#resume(claimed.entry, request, input.ctl);
    return this.#chargeOnce(claimed.entry, request, token, provider, input.ctl);
  }

  /** One charge per key in this process: a second caller waits for the first one's answer. */
  #chargeOnce(
    entry: LedgerEntry,
    request: PaymentRequest,
    token: PaymentToken,
    provider: MandatePaymentsPort,
    ctl: Ctl
  ): Promise<PayOutcome> {
    const running = this.#inflight.get(entry.idempotencyKey);
    if (running) return running;
    const work = (async (): Promise<PayOutcome> => {
      try {
        // A row left claimed may already have a payment at the processor: find it first.
        const earlier = await provider.findByKey(
          { idempotencyKey: entry.idempotencyKey, amount: entry.amount, token },
          ctl
        );
        const result =
          earlier ??
          (await provider.charge(
            {
              token,
              amount: entry.amount,
              description: request.purpose.slice(0, 200),
              idempotencyKey: entry.idempotencyKey,
              destination: request.destination ?? { kind: "platform" },
              payer: await this.#deps.payerOf?.(entry.personRef),
            },
            ctl
          ));
        return await this.#finalize(entry, result);
      } catch (error) {
        // No answer, or one we could not read: the row stays claimed and nothing is assumed.
        // No answer, a timeout, or one we could not read: the processor may have charged.
        const unknown =
          error instanceof PortError
            ? error.retryable
            : error instanceof TypeError ||
              (error instanceof Error && error.name === "AbortError");
        if (unknown) {
          return { kind: "unknown", idempotencyKey: entry.idempotencyKey };
        }
        // A definite refusal (a bad token, a closed account): nothing was charged.
        if (error instanceof PortError) {
          return await this.#finalize(entry, {
            status: "failed",
            providerPaymentId: "",
            failureCode: error.code,
          });
        }
        throw error;
      } finally {
        this.#inflight.delete(entry.idempotencyKey);
      }
    })();
    this.#inflight.set(entry.idempotencyKey, work);
    return work;
  }

  async #resume(
    entry: LedgerEntry,
    request: PaymentRequest,
    ctl: Ctl
  ): Promise<PayOutcome> {
    if (
      entry.personRef !== request.personRef ||
      entry.payee.id !== request.payee.id ||
      entry.amount.amountMinor !== request.amount.amountMinor ||
      entry.amount.currency !== request.amount.currency
    ) {
      // The same request id for a different payment is a caller's bug, never a second charge.
      return { kind: "refused", why: "request_id_reused" };
    }
    if (entry.state !== "claimed") return outcomeOf(entry, request, undefined);
    const running = this.#inflight.get(entry.idempotencyKey);
    if (running) return running;
    const provider = this.#deps.providers.get(entry.provider);
    if (!provider)
      return { kind: "unknown", idempotencyKey: entry.idempotencyKey };
    const token = await this.#tokenOf(entry);
    if (!token) {
      // Nothing to charge with; only a lookup can settle it.
      const earlier = await provider.findByKey(
        { idempotencyKey: entry.idempotencyKey, amount: entry.amount },
        ctl
      );
      return earlier
        ? this.#finalize(entry, earlier)
        : { kind: "unknown", idempotencyKey: entry.idempotencyKey };
    }
    return this.#chargeOnce(entry, request, token, provider, ctl);
  }

  async #tokenOf(entry: LedgerEntry) {
    const mandates = await this.#deps.book.mandatesOf(entry.personRef);
    const now = this.#deps.now();
    // Only a mandate still in force lends its method: a revoked one pays nothing more, even a
    // payment whose first answer was lost (finding 304). That one is only looked up.
    return mandates
      .filter(
        (mandate) =>
          mandate.status !== "revoked" && liveStatus(mandate, now) === "active"
      )
      .map((mandate) => mandate.token)
      .find(
        (token) =>
          token !== undefined &&
          token.provider === entry.provider &&
          token.tokenRef === entry.tokenRef
      );
  }

  async #finalize(
    entry: LedgerEntry,
    result: ChargeResult
  ): Promise<PayOutcome> {
    const at = this.#iso();
    const mandate = entry.mandateId
      ? await this.#deps.book.mandate(entry.mandateId)
      : undefined;
    const instrument = await this.#instrumentOf(entry, mandate);
    const record = await this.#record(
      {
        kind: entry.mandateId ? "paid_under_mandate" : "paid_with_yes",
        personRef: entry.personRef,
        at,
        mandateId: entry.mandateId,
        mandateTermsHash: mandate?.termsHash,
        yesHash: entry.yesHash,
        payee: entry.payee,
        amount: entry.amount,
        purpose: entry.purpose,
        provider: entry.provider,
        tokenRef: entry.tokenRef,
        providerPaymentId: result.providerPaymentId,
        idempotencyKey: entry.idempotencyKey,
        outcome: result.status,
      },
      (signed) => this.#paymentMandateOf(signed, entry, instrument)
    );
    const next: LedgerEntry = {
      ...entry,
      state: result.status,
      providerPaymentId: result.providerPaymentId,
      captureRef: result.captureRef ?? entry.captureRef,
      receiptUrl: result.receiptUrl ?? entry.receiptUrl,
      debitOn: result.debitOn ?? entry.debitOn,
      updatedAt: at,
      recordId: record.record.id,
    };
    await this.#deps.book.updateEntry(next);
    return outcomeOf(next, entryRequest(next), record, result.actionUrl);
  }

  /**
   * One payment's closed AP2 Payment Mandate, for a payment that went or may go: its transaction id
   * is what the person said yes to, the mandate's terms or the one question. None for a failure.
   */
  #paymentMandateOf(
    record: ApprovalRecord,
    entry: LedgerEntry,
    token: PaymentToken | undefined
  ) {
    const transactionId = record.mandateTermsHash ?? record.yesHash;
    if (
      record.outcome === "failed" ||
      transactionId === undefined ||
      token === undefined
    ) {
      return undefined;
    }
    return ap2PaymentMandateSdJwt(this.#deps.crypto, {
      request: entryRequest(entry),
      token,
      transactionId,
      at: record.at,
    });
  }

  /**
   * The saved method a payment went to, as a mandate of theirs keeps it, for the AP2 export's
   * instrument. None found, and the payment has no AP2 export: the export never guesses its kind.
   */
  async #instrumentOf(entry: LedgerEntry, mandate: Mandate | undefined) {
    const same = (token: PaymentToken | undefined) =>
      token?.provider === entry.provider && token.tokenRef === entry.tokenRef;
    if (entry.tokenRef === undefined) return undefined;
    if (same(mandate?.token)) return mandate?.token;
    const mandates = await this.#deps.book.mandatesOf(entry.personRef);
    return mandates.map((one) => one.token).find(same);
  }

  /**
   * Appends one signed record. `ap2`, when given, makes the same approval in AP2's own form from the
   * record as signed, and the book keeps it beside the record (in the database, `pay_records.ap2`),
   * so the person's chain holds both and reads both back (AGB-p6-p7-2). The chat's receipt is words
   * and carries neither.
   */
  async #record(
    fields: Omit<ApprovalRecord, "v" | "id" | "prevHash">,
    ap2?: (record: ApprovalRecord) => string | undefined
  ): Promise<SignedRecord> {
    const previous =
      this.#recordQueue.get(fields.personRef) ?? Promise.resolve();
    const work = previous
      .catch(() => undefined)
      .then(async () => {
        const records = await this.#deps.book.recordsOf(fields.personRef);
        const record: ApprovalRecord = {
          v: 1,
          id: this.#deps.crypto.randomId(),
          prevHash: records.at(-1)?.hash ?? null,
          ...fields,
        };
        const bare = signRecord(this.#deps.crypto, record);
        const exported = ap2?.(record);
        const signed: SignedRecord =
          exported === undefined ? bare : { ...bare, ap2: exported };
        await this.#deps.book.appendRecord(signed);
        return signed;
      });
    this.#recordQueue.set(fields.personRef, work);
    return work;
  }
}

function requestProblem(request: PaymentRequest) {
  if (
    !Number.isSafeInteger(request.amount.amountMinor) ||
    request.amount.amountMinor <= 0
  ) {
    return "amount";
  }
  if (!/^[A-Z]{3}$/u.test(request.amount.currency)) return "currency";
  if (!request.requestId.trim()) return "request_id";
  if (!request.payee.id.trim() || !request.payee.name.trim()) return "payee";
  return undefined;
}

function spentSince(entries: readonly LedgerEntry[], since: number): Spent {
  let amountMinor = 0;
  let count = 0;
  for (const entry of entries) {
    if (!holdsMoney.has(entry.state) || Date.parse(entry.createdAt) < since)
      continue;
    amountMinor += entry.amount.amountMinor;
    count += 1;
  }
  return { amountMinor, count };
}

function entryRequest(entry: LedgerEntry): PaymentRequest {
  return {
    personRef: entry.personRef,
    payee: entry.payee,
    amount: entry.amount,
    purpose: entry.purpose,
    requestId: entry.requestId,
  };
}

function outcomeOf(
  entry: LedgerEntry,
  request: PaymentRequest,
  record: SignedRecord | undefined,
  actionUrl?: string
): PayOutcome {
  const key = entry.idempotencyKey;
  switch (entry.state) {
    case "succeeded":
      return {
        kind: "paid",
        idempotencyKey: key,
        providerPaymentId: entry.providerPaymentId ?? "",
        record,
        text: receiptText({
          request,
          at: entry.updatedAt,
          reference: entry.providerPaymentId ?? key.slice(0, 12),
          method: entry.method ?? entry.provider,
          underMandate: entry.mandateId !== undefined,
          receiptUrl: entry.receiptUrl,
        }),
      };
    case "scheduled":
      return {
        kind: "scheduled",
        idempotencyKey: key,
        record,
        text: scheduledText(request, entry.debitOn),
      };
    case "requires_action":
      return {
        kind: "needs_person",
        idempotencyKey: key,
        record,
        url: actionUrl,
        text: actionText(request, actionUrl),
      };
    case "failed":
      return {
        kind: "failed",
        idempotencyKey: key,
        record,
        text: failedText(request),
      };
    case "pending":
      return {
        kind: "pending",
        idempotencyKey: key,
        record,
        text: scheduledText(request, undefined),
      };
    default:
      return { kind: "unknown", idempotencyKey: key };
  }
}
