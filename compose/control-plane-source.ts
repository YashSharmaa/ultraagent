import {
  buildEffectiveControlPlane,
  parseEnvOverrides,
} from "@core/control-plane/overrides";
import type {
  EffectiveControlPlane,
  OverrideEntry,
} from "@core/control-plane/overrides";
import type { Signoff } from "@core/compliance/ladder";
import type { ControlPlane, DataHandling } from "@core/control-plane/types";
import { PortError } from "@core/ports/common";

export interface ControlPlaneSourceOptions {
  readonly file: ControlPlane;
  readonly declarations: readonly DataHandling[];
  /** The raw CONTROL_PLANE_OVERRIDES value. */
  readonly readEnvOverrides: () => string | undefined;
  /** Database rows. Omit to run on the file and env layers alone. */
  readonly readDbOverrides?:
    | (() => Promise<readonly OverrideEntry[]>)
    | undefined;
  /** Who signed off on what. Left out, nothing has been signed. */
  readonly readSignoffs?: (() => Promise<readonly Signoff[]>) | undefined;
  readonly extraIssues?: (plane: ControlPlane) => readonly string[];
  readonly now: () => number;
  /** How long a read may be served before it refreshes. Toggles land within this. */
  readonly refreshMs?: number | undefined;
  /**
   * What to do when a process has never managed to read every layer. A server refuses
   * to serve. The operator's tool shows what it can and says so, because a read-only
   * view with a warning is exactly what someone needs during an outage.
   */
  readonly whenUnreadable?: "refuse" | "show-what-is-readable" | undefined;
}

const defaultRefreshMs = 5000;

/** How long someone waits for a new plane on a process that has been quiet. */
const quietReadWaitMs = 1000;

/** The new plane if it comes in time, and otherwise the one we have. */
async function firstOf(
  reading: Promise<EffectiveControlPlane>,
  current: EffectiveControlPlane
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const gaveUp = new Promise<EffectiveControlPlane>((resolve) => {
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

/**
 * The control plane could not be read, so nothing may be served. A kill switch that
 * nobody could read cannot be assumed to be off.
 */
class ControlPlaneUnavailableError extends PortError {
  constructor(what: string) {
    super(
      "control_plane.unavailable",
      `The control plane is unavailable: ${what}`,
      {
        retryable: false,
      }
    );
    this.name = "ControlPlaneUnavailableError";
  }
}

/**
 * The effective control plane, cached on this instance and refreshed in the
 * background so a hot path never waits on the database after the first read.
 *
 * Fails safe both ways. A database outage in a running process keeps the last good
 * plane, so an unreadable row cannot switch a kill back on. A process that has never
 * read the database serves nothing until it can: on serverless a new process is the
 * normal case, so this path decides what a stored kill is worth.
 */
export class ControlPlaneSource {
  readonly #options: ControlPlaneSourceOptions;
  readonly #refreshMs: number;
  #current: EffectiveControlPlane | undefined;
  #freshUntil = 0;
  #refreshing: Promise<EffectiveControlPlane> | undefined;
  /**
   * The layers the current plane was built from. Building and validating the plane is synchronous
   * and took 0.4 to 2.7 s under load every 5 s (STC10), so an unchanged refresh builds nothing.
   * The build reads no clock, so the same layers always give the same plane (R2X5).
   */
  #builtFrom: string | undefined;
  #issues: readonly string[] = [];

  constructor(options: ControlPlaneSourceOptions) {
    this.#options = options;
    this.#refreshMs = options.refreshMs ?? defaultRefreshMs;
  }

  /** Problems reading a layer on the most recent refresh, for the doctor. */
  get sourceIssues() {
    return this.#issues;
  }

  /** The last plane read, without waiting. Undefined before the first read. */
  get latest() {
    return this.#current;
  }

  /**
   * The effective plane. The first call waits for the database, so a cold process
   * cannot serve traffic that a stored kill switch forbids, and it throws
   * `ControlPlaneUnavailableError` rather than guess. Later calls answer immediately
   * and refresh behind the scenes once the plane is stale. On a process that has been
   * quiet the plane could be hours old, so whoever asks first waits a moment for a new
   * one: a kill or a withdrawn sign-off holds for them too, and a slow database costs
   * them no more than that moment.
   */
  async effective(): Promise<EffectiveControlPlane> {
    const current = this.#current;
    if (!current) return this.refresh();
    const staleFor = this.#options.now() - this.#freshUntil;
    if (staleFor < 0) return current;
    const reading = this.refresh().catch(() => {
      this.#issues = ["Could not refresh the control plane."];
      return this.#current ?? current;
    });
    return staleFor < this.#refreshMs ? current : firstOf(reading, current);
  }

  /** Reload now. Concurrent callers share one read. */
  refresh(): Promise<EffectiveControlPlane> {
    this.#refreshing ??= this.#load().finally(() => {
      this.#refreshing = undefined;
    });
    return this.#refreshing;
  }

  async #load(): Promise<EffectiveControlPlane> {
    const {
      file,
      declarations,
      extraIssues,
      readEnvOverrides,
      readDbOverrides,
      readSignoffs,
      whenUnreadable = "refuse",
    } = this.#options;
    const issues: string[] = [];

    let dbEntries: readonly OverrideEntry[] = [];
    let dbFailed = false;
    if (readDbOverrides) {
      try {
        dbEntries = await readDbOverrides();
      } catch {
        dbFailed = true;
        issues.push("Could not read database overrides.");
      }
    }
    // Read with the overrides, and held to the same rule: a sign-off nobody could read does
    // not count, and one that was read keeps counting through an outage until it expires.
    let signoffs = this.#current?.signoffs ?? [];
    if (readSignoffs) {
      try {
        signoffs = await readSignoffs();
      } catch {
        dbFailed = true;
        issues.push("Could not read compliance sign-offs.");
      }
    }

    const envLayer = parseEnvOverrides(readEnvOverrides());
    if (envLayer.unreadable) issues.push(envLayer.unreadable);
    this.#issues = issues;

    if (!this.#current && whenUnreadable === "refuse") {
      if (envLayer.unreadable) {
        throw new ControlPlaneUnavailableError(envLayer.unreadable);
      }
      if (dbFailed) {
        throw new ControlPlaneUnavailableError(
          "the database overrides could not be read, and this process has never read them."
        );
      }
    }

    const layersRead = JSON.stringify([envLayer, dbEntries]);
    if (
      this.#current &&
      !dbFailed &&
      !envLayer.unreadable &&
      layersRead === this.#builtFrom
    ) {
      this.#freshUntil = this.#options.now() + this.#refreshMs;
      this.#current = { ...this.#current, signoffs };
      return this.#current;
    }
    const next = buildEffectiveControlPlane({
      file,
      declarations,
      layers: [envLayer, { source: "db", entries: dbEntries }],
      extraIssues,
    });

    this.#freshUntil = this.#options.now() + this.#refreshMs;
    if (this.#current && (dbFailed || envLayer.unreadable)) {
      this.#current = { ...this.#current, rejected: next.rejected };
      return this.#current;
    }
    this.#current = { ...next, signoffs };
    this.#builtFrom = layersRead;
    return this.#current;
  }
}
