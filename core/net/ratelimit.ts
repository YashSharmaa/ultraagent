/**
 * Per-site rate limits (wave 3c plan, N3). An agent that reaches a site hundreds of times an hour
 * can get the person's account there banned, and a reference coding harness limits only its own
 * providers. So every site has a budget here, for all of our readers together and for each person
 * on their own, as token buckets that refill with time. A site that answers 429 is left alone for
 * a while. It protects other people's sites and the person's own accounts there, so it holds at
 * every market status, `internal` included, and is sized so that ordinary use never meets it
 * (decision RS4). Pure, with the clock passed in: the instance belongs to the composition root.
 */

export interface BucketBudget {
  /** How many requests may go at once. */
  readonly burst: number;
  /** How long one request takes to come back. */
  readonly refillMs: number;
}

export const siteRateLimits = {
  /** One site, from every reader in this process. */
  site: { burst: 12, refillMs: 1000 },
  /** One site, for one person: 8 at once, then one every 20 s, so at most about 190 an hour. */
  person: { burst: 8, refillMs: 20_000 },
  /**
   * How long a site that answered 429 without saying is left alone, and the least for one that
   * said less. A shop's firewall that has said 429 keeps saying it for a while, and asking again a
   * minute later only extends the block (the live baby-cot run: over 10 minutes; decision SH2).
   */
  backOffMs: 5 * 60_000,
  /** The longest a site's own `Retry-After` keeps it alone. */
  maxBackOffMs: 30 * 60_000,
  /** The longest a request waits its turn. Past this it is refused, and says so. */
  waitMs: 2500,
  /** Buckets kept before the idle ones go. */
  buckets: 5000,
} as const;

interface Bucket {
  tokens: number;
  at: number;
  /** Nothing goes before this. */
  closedUntil: number;
}

/**
 * Who reads a site: our server's own fetches (pages, pictures, files), or a browser we drive. A
 * site may answer each differently, since they may leave by different addresses.
 */
export type SiteReader = "server" | "browser";

export type RateVerdict =
  | { readonly go: true; readonly waitMs: number }
  | {
      readonly go: false;
      readonly retryInMs: number;
      /** The site is left alone by this reader because it answered it 429, not our budget spent. */
      readonly closed: boolean;
    };

export class SiteRateLimiter {
  readonly #buckets = new Map<string, Bucket>();
  readonly #site: BucketBudget;
  readonly #person: BucketBudget;
  readonly #waitMs: number;

  constructor(
    budget: {
      readonly site?: BucketBudget;
      readonly person?: BucketBudget;
      readonly waitMs?: number;
    } = {}
  ) {
    this.#site = budget.site ?? siteRateLimits.site;
    this.#person = budget.person ?? siteRateLimits.person;
    this.#waitMs = budget.waitMs ?? siteRateLimits.waitMs;
  }

  #bucket(key: string, budget: BucketBudget, now: number) {
    const held = this.#buckets.get(key);
    if (held) {
      held.tokens = Math.min(
        budget.burst,
        held.tokens + (now - held.at) / budget.refillMs
      );
      held.at = now;
      // Used most recently goes last, so the idle ones are the first to go.
      this.#buckets.delete(key);
      this.#buckets.set(key, held);
      return held;
    }
    const fresh = { tokens: budget.burst, at: now, closedUntil: 0 };
    this.#buckets.set(key, fresh);
    while (this.#buckets.size > siteRateLimits.buckets) {
      const [oldest] = this.#buckets.keys();
      if (oldest === undefined) break;
      this.#buckets.delete(oldest);
    }
    return fresh;
  }

  /**
   * Take a request for this site, and this person when there is one. It goes now, goes after a
   * short wait (its turn is held for it), or is refused with how long until it could go. The
   * budgets are shared by every reader; a 429's closure is the reader's it answered (CO-1).
   */
  take(
    site: string,
    person: string | undefined,
    now: number,
    reader: SiteReader = "server"
  ): RateVerdict {
    const buckets = [
      {
        bucket: this.#bucket(`site:${site}`, this.#site, now),
        budget: this.#site,
      },
      ...(person === undefined
        ? []
        : [
            {
              bucket: this.#bucket(
                `person:${person}:${site}`,
                this.#person,
                now
              ),
              budget: this.#person,
            },
          ]),
    ];
    const closedUntil = this.#closure(site, reader, now).closedUntil;
    const waitMs = Math.max(
      closedUntil - now,
      ...buckets.map(({ bucket, budget }) =>
        bucket.tokens >= 1 ? 0 : (1 - bucket.tokens) * budget.refillMs
      )
    );
    if (waitMs > this.#waitMs) {
      return {
        go: false,
        retryInMs: Math.ceil(waitMs),
        closed: closedUntil > now,
      };
    }
    for (const { bucket } of buckets) bucket.tokens -= 1;
    return { go: true, waitMs: Math.ceil(waitMs) };
  }

  /** Where a 429 to this reader is kept: its tokens are never read. */
  #closure(site: string, reader: SiteReader, now: number) {
    return this.#bucket(`closed:${reader}:${site}`, this.#site, now);
  }

  /**
   * The site said too many to this reader: that reader does not ask it again for this long, or for
   * as long as it asked when that is longer, up to `maxBackOffMs`. Only that reader: our server's
   * fetch of a store's page drew a 429, and it shut the person's browser out of the cart (CO-1).
   */
  backOff(
    site: string,
    now: number,
    forMs: number = siteRateLimits.backOffMs,
    reader: SiteReader = "server"
  ) {
    const bucket = this.#closure(site, reader, now);
    const held = Math.min(forMs, siteRateLimits.maxBackOffMs);
    bucket.closedUntil = Math.max(bucket.closedUntil, now + held);
  }
}
