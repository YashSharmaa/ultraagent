/**
 * The prompt registry, cached on this instance (design 4), as `ControlPlaneSource` caches the
 * plane: a snapshot refreshed every 5 s, a quiet process waiting at most 1 s for a new one, the last
 * good snapshot kept through a database outage, and nothing served by a process that has never read
 * the rows. No database read is on a turn's hot path. A turn pins one view the first time it asks,
 * and every later call on that turn gets the same view, so no call in a turn mixes versions; the
 * version set it carries labels the turn's model calls, spans and cost rows.
 */
import { frozenCopy } from "@core/control-plane/registry/frozen";
import { registryKillsOf } from "@core/control-plane/registry/kills";
import {
  buildSnapshot,
  seedSnapshot,
} from "@core/control-plane/registry/snapshot";
import type {
  RegistrySnapshot,
  RegistryView,
  RegistryWhere,
} from "@core/control-plane/registry/snapshot";
import { emptyRegistryRows } from "@core/control-plane/registry/types";
import type { RegistryRows, Seed } from "@core/control-plane/registry/types";
import { PortError } from "@core/ports/common";
import type {
  RegisteredSource,
  RegisteredText,
} from "@core/ports/registered-text";

export interface RegistrySourceOptions {
  readonly seeds: readonly Seed[];
  /** The raw CONTROL_PLANE_OVERRIDES value, for its `registry.<id>` kills. */
  readonly readEnvOverrides: () => string | undefined;
  /** Database rows. Left out, the seeds and the env's kills alone. */
  readonly readRows?: (() => Promise<RegistryRows>) | undefined;
  /** What a version set stands for, written once per set this process serves. */
  readonly recordSet?:
    | ((set: string, members: readonly string[]) => Promise<void>)
    | undefined;
  readonly now: () => number;
  readonly refreshMs?: number | undefined;
  /** As the control plane's: a server refuses, an operator's tool shows what it can. */
  readonly whenUnreadable?: "refuse" | "show-what-is-readable" | undefined;
}

const defaultRefreshMs = 5000;
const quietReadWaitMs = 1000;

/** One artifact's exact words, as the runtime gate asks after them: `id@version#digest`. */
function provenanceKey(source: RegisteredSource) {
  return `${source.id}@${String(source.version)}#${source.digest}`;
}
/** How long a turn keeps its view, and how many turns are held at once. */
const pinMs = 30 * 60 * 1000;
const mostPins = 5000;

async function firstOf(
  reading: Promise<RegistrySnapshot>,
  current: RegistrySnapshot
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gaveUp = new Promise<RegistrySnapshot>((resolve) => {
    timer = setTimeout(() => {
      resolve(current);
    }, quietReadWaitMs);
  });
  try {
    return await Promise.race([reading, gaveUp]);
  } finally {
    clearTimeout(timer);
  }
}

/** The registry could not be read, and this process never has: no registered text is served. */
class RegistryUnavailableError extends PortError {
  constructor(what: string) {
    super(
      "registry.unavailable",
      `The prompt registry is unavailable: ${what}`,
      {
        retryable: false,
      }
    );
    this.name = "RegistryUnavailableError";
  }
}

/**
 * The key `openRegistrySource` hands the constructor. Never exported, so the source, which makes
 * views of whatever seeds it is handed, is made by that function alone, which stays behind the mint
 * lint's owner list; `Reflect.construct` on a source's `constructor`, a subclass or an object built
 * from its prototype is refused at run time (decision PRG93).
 */
const openedHere: unique symbol = Symbol("registry.source");

export class RegistrySource {
  readonly #options: RegistrySourceOptions;
  readonly #refreshMs: number;
  #current: RegistrySnapshot | undefined;
  #freshUntil: number;
  #refreshing: Promise<RegistrySnapshot> | undefined;
  #builtFrom: string | undefined;
  #issues: readonly string[];
  readonly #pins: Map<
    string,
    { readonly view: RegistryView; readonly at: number }
  >;
  readonly #recorded: Set<string>;
  #deployed: RegistryView | undefined;
  #deployedWords: ReadonlySet<string> | undefined;
  /**
   * Each version set a view this source handed out, the active versions it held, and until when
   * they hold: a turn's pin still holds after its row moves on (PRG94), and no longer than the pin,
   * 30 minutes from when the view was handed out (PRG100).
   */
  readonly #served: Map<
    string,
    { readonly keys: ReadonlySet<string>; readonly until: number }
  >;

  constructor(token: typeof openedHere, options: RegistrySourceOptions) {
    // Checked first, as `RegisteredText` checks its key (PRG23): a refused call hands no object out.
    if (token !== openedHere || new.target !== RegistrySource) {
      throw new TypeError("Only the prompt registry opens a registry source.");
    }
    // The seeds as handed now, frozen, so a caller changing its own array or a seed's words later
    // changes nothing this source serves.
    this.#options = { ...options, seeds: frozenCopy(options.seeds) };
    this.#refreshMs = options.refreshMs ?? defaultRefreshMs;
    this.#freshUntil = 0;
    this.#issues = [];
    this.#pins = new Map();
    this.#recorded = new Set();
    this.#served = new Map();
    Object.freeze(this);
  }

  /**
   * The deployed seeds alone, with no row read and no env kill: the words every kill sends an
   * artifact back to, so never words less reviewed than what this source serves. A system text
   * reads it, through `deployedPrompts` (`compose/stack.ts`), where the registry cannot be read
   * (batch 2, PRG47). Built here, in the registry's cached source, since only the registry may
   * make registered text (`local-registry/no-registered-text-mint`, PRG85; decision PRG90).
   */
  get deployed(): RegistryView {
    this.#deployed ??= seedSnapshot(this.#options.seeds).view();
    return this.#deployed;
  }

  /**
   * Whether every artifact a registered text came from is live here (the runtime gate's provenance
   * check, design 5.3, decision PRG94): the deployed seed at its version and digest, a version an
   * active row names in the latest snapshot, or one a view this source handed a turn held, so a
   * turn's pinned view still holds after its row moves on. That hold ends with the turn's pin, 30
   * minutes on, and at once when the latest snapshot kills the artifact, by the env or by a row in
   * any scope (decision PRG100). Text a stray seed set filled, an artifact no seed names, or words
   * whose digest differs from the live one's, is not held, whatever file made it.
   */
  holds(text: RegisteredText): boolean {
    return text.sources.every((source) => this.holdsSource(source));
  }

  /** Whether one artifact's exact words are live here, as `holds` asks of each (PRG94). */
  holdsSource(source: RegisteredSource): boolean {
    this.#deployedWords ??= new Set(
      this.deployed.artifacts.map((artifact) =>
        provenanceKey({
          id: artifact.id,
          version: artifact.version,
          digest: artifact.digest,
        })
      )
    );
    const key = provenanceKey(source);
    return (
      this.#deployedWords.has(key) ||
      this.#current?.serves(source.id, source.version, source.digest) ===
        true ||
      (this.#current?.killedAnywhere(source.id) !== true &&
        this.#servedHolds(key))
    );
  }

  /** Whether a view handed out within its pin held these words, dropping every hold that ended. */
  #servedHolds(key: string) {
    const now = this.#options.now();
    let held = false;
    for (const [set, served] of this.#served) {
      if (served.until <= now) {
        this.#served.delete(set);
        continue;
      }
      held ||= served.keys.has(key);
    }
    return held;
  }

  /** Problems reading a layer on the latest refresh, and rows that could not serve. */
  get sourceIssues(): readonly string[] {
    return [...this.#issues, ...(this.#current?.issues ?? [])];
  }

  /** The last snapshot read, without waiting. Undefined before the first read. */
  get latest() {
    return this.#current;
  }

  /**
   * The snapshot. The first call waits for the rows and throws rather than guess, since a kill
   * nobody read cannot be assumed lifted; later calls answer at once and refresh behind.
   */
  async snapshot(): Promise<RegistrySnapshot> {
    const current = this.#current;
    if (!current) return this.refresh();
    const staleFor = this.#options.now() - this.#freshUntil;
    if (staleFor < 0) return current;
    const reading = this.refresh().catch(() => {
      this.#issues = ["Could not refresh the prompt registry."];
      return this.#current ?? current;
    });
    return staleFor < this.#refreshMs ? current : firstOf(reading, current);
  }

  /** Reload now. Concurrent callers share one read. */
  refresh(): Promise<RegistrySnapshot> {
    this.#refreshing ??= this.#load().finally(() => {
      this.#refreshing = undefined;
    });
    return this.#refreshing;
  }

  /**
   * The view a turn reads, the same for every call on it: the first call pins it, and later ones,
   * whatever they ask, get that pin for the next 30 minutes. With no turn, the current view.
   */
  async forTurn(
    turnKey: string | undefined,
    where: RegistryWhere
  ): Promise<RegistryView> {
    const now = this.#options.now();
    const pinned = turnKey === undefined ? undefined : this.#pins.get(turnKey);
    if (pinned && now - pinned.at < pinMs) return pinned.view;
    const view = (await this.snapshot()).view(where);
    this.#noteSet(view);
    this.#noteServed(view, now);
    if (turnKey !== undefined) this.#pin(turnKey, view, now);
    return view;
  }

  /** The set a turn pinned, for its calls' labels. Undefined where the turn has read none. */
  pinnedSet(turnKey: string | undefined) {
    if (turnKey === undefined) return undefined;
    const pinned = this.#pins.get(turnKey);
    return pinned && this.#options.now() - pinned.at < pinMs
      ? pinned.view.set
      : undefined;
  }

  #pin(turnKey: string, view: RegistryView, now: number) {
    this.#pins.set(turnKey, { view, at: now });
    if (this.#pins.size <= mostPins) return;
    for (const [key, pin] of this.#pins) {
      if (this.#pins.size <= mostPins && now - pin.at < pinMs) break;
      this.#pins.delete(key);
    }
  }

  /**
   * The active versions a view held, for `holds` (PRG94), until the pin it was handed out under
   * ends (PRG100): a set handed out again holds until its latest pin ends. A set with no active
   * version holds nothing beyond the seeds.
   */
  #noteServed(view: RegistryView, now: number) {
    const until = now + pinMs;
    const kept = this.#served.get(view.set);
    if (kept !== undefined) {
      if (kept.until < until) {
        this.#served.set(view.set, { keys: kept.keys, until });
      }
      return;
    }
    const keys = new Set(
      view.artifacts
        .filter((artifact) => artifact.status === "active")
        .map((artifact) =>
          provenanceKey({
            id: artifact.id,
            version: artifact.version,
            digest: artifact.digest,
          })
        )
    );
    if (keys.size > 0) this.#served.set(view.set, { keys, until });
  }

  #noteSet(view: RegistryView) {
    const { recordSet } = this.#options;
    if (!recordSet || this.#recorded.has(view.set)) return;
    this.#recorded.add(view.set);
    void recordSet(view.set, view.members).catch(() => {
      // Tried again the next time a turn reads this set.
      this.#recorded.delete(view.set);
    });
  }

  async #load(): Promise<RegistrySnapshot> {
    const { readRows, whenUnreadable = "refuse" } = this.#options;
    const issues: string[] = [];
    let rows: RegistryRows = this.#current?.rows ?? emptyRegistryRows;
    let failed = false;
    if (readRows) {
      try {
        rows = await readRows();
      } catch {
        failed = true;
        issues.push("Could not read the prompt registry's rows.");
      }
    }
    // An unreadable env comes back as a kill of all, with its own issue on the snapshot: a kill
    // nobody could read holds, and `/ops` reads it the same way (decision PRG24).
    const kills = registryKillsOf(this.#options.readEnvOverrides());
    this.#issues = issues;
    if (!this.#current && whenUnreadable === "refuse") {
      if (kills.unreadable) {
        throw new RegistryUnavailableError(
          "CONTROL_PLANE_OVERRIDES could not be read."
        );
      }
      if (failed) {
        throw new RegistryUnavailableError(
          "its rows could not be read, and this process has never read them."
        );
      }
    }
    const builtFrom = JSON.stringify([
      rows,
      kills.all,
      [...kills.ids].toSorted(),
      kills.issues,
    ]);
    this.#freshUntil = this.#options.now() + this.#refreshMs;
    if (this.#current && builtFrom === this.#builtFrom) return this.#current;
    this.#current = buildSnapshot({
      seeds: this.#options.seeds,
      rows,
      kills,
    });
    this.#builtFrom = builtFrom;
    return this.#current;
  }
}

// Frozen once defined, so no method can be swapped for one that serves other views (PRG93). At
// module level, as snapshot.ts does, since Semgrep's parser reads no class static block.
Object.freeze(RegistrySource.prototype);
Object.freeze(RegistrySource);

/**
 * The prompt registry's cached source over these seeds: the one way to make one (PRG93). Named
 * only where `tools/oxlint/registry/owners.ts` lets it stand (the composition root), by
 * `local-registry/no-registered-text-mint`.
 */
export function openRegistrySource(options: RegistrySourceOptions) {
  return new RegistrySource(openedHere, options);
}
