/**
 * One immutable reading of the registry (design 4): the seeds, the database rows, and the env's
 * kills, read in that order, like every other layer (AGENTS.md:178). A turn reads one view of one
 * snapshot for all of its calls, so no call in a turn mixes versions. Every row is checked again
 * here by the same rules `pnpm ctl prompt` applies before writing, so a row put in by hand serves
 * nothing those rules refuse; anything unknown, stale or refused falls back to the seed.
 *
 * A view and a snapshot are made here alone, by `buildSnapshot` and `seedSnapshot`, which hand
 * their constructors this module's own key (decision PRG93): a caller without it is refused at run
 * time, whether it names the class, reaches it through an instance's `constructor`, calls
 * `Reflect.construct`, subclasses it or builds an object from its prototype. Both classes, their
 * prototypes and every instance are frozen, and each keeps a frozen copy of the words it was given,
 * so no method can be swapped and no word changed after the snapshot read them.
 */
import type { DecideQuestion } from "../../ports/llm";
import { RegisteredText, registryMintKey } from "../../ports/registered-text";
import type { JsonObject } from "../types";
import { artifactDigest, setDigestOf } from "./digest";
import { fillTemplate, RegistryFillError } from "./fill";
import { frozenCopy } from "./frozen";
import type { SlotValues, SlotValuesFor } from "./fill";
import { killedByEnv, registryKillsOf } from "./kills";
import { isSeedPiece } from "./pieces";
import type { SeedPiece } from "./pieces";
import type { RegistryKills } from "./kills";
import { servingIssues } from "./rules";
import type { EvalPass } from "./rules";
import type {
  ActiveRow,
  ArtifactClass,
  ArtifactKind,
  ArtifactStatus,
  ArtifactWords,
  QuestionTerms,
  RegistryRows,
  Seed,
  VersionRow,
} from "./types";
import { emptyRegistryRows, optionValuePattern } from "./types";

/** Where a call is for, which picks the scope a version serves in (the registry design's D5). */
export interface RegistryWhere {
  readonly market?: string | undefined;
  readonly population?: string | undefined;
}

/** What one artifact is in one view. */
export interface ResolvedArtifact {
  readonly id: string;
  readonly kind: ArtifactKind;
  readonly class: ArtifactClass;
  readonly version: number;
  readonly status: Extract<ArtifactStatus, "seed" | "active" | "killed">;
  readonly words: ArtifactWords;
  readonly digest: string;
  /** The scope the serving row came from. Undefined on the seed. */
  readonly scope?: string | undefined;
}

export class RegistryUnknownError extends Error {
  constructor(id: string) {
    super(`The registry has no artifact "${id}".`);
    this.name = "RegistryUnknownError";
  }
}

/** A question's words, each registered, and its thresholds, which change by deploy only (D9). */
export interface RegisteredQuestion {
  readonly id: string;
  readonly terms: QuestionTerms;
  readonly prompt: RegisteredText;
  readonly whenTrue?: RegisteredText | undefined;
  readonly whenFalse?: RegisteredText | undefined;
  readonly options?:
    | readonly {
        readonly value: string;
        readonly description?: RegisteredText | undefined;
      }[]
    | undefined;
  readonly levels?: readonly RegisteredText[] | undefined;
}

/**
 * The question as the port takes it: its id as code asks it, and each of its words the registered
 * text itself, never a copy of its words, so the gate and the adapter see what the registry filled
 * (decision PRG81).
 */
export function asDecideQuestion(
  question: RegisteredQuestion,
  numbered?: { readonly id: string }
): DecideQuestion {
  const { terms } = question;
  // A question asked once per item code lists (one per word, one per row) carries the seed's id
  // with the item's own suffix: the seed's id always leads, so a reader keyed to it still reads it.
  if (numbered !== undefined && !numbered.id.startsWith(terms.questionId)) {
    throw new RegistryFillError(
      `${question.id} is asked as ${terms.questionId}, not ${numbered.id}.`
    );
  }
  const id = numbered?.id ?? terms.questionId;
  if (terms.kind === "predicate") {
    return {
      id,
      kind: "predicate",
      prompt: question.prompt,
      whenTrue: question.whenTrue,
      whenFalse: question.whenFalse,
    };
  }
  if (terms.kind === "choice") {
    return {
      id,
      kind: "choice",
      prompt: question.prompt,
      options: (question.options ?? []).map((option) => ({
        value: option.value,
        description: option.description,
      })),
    };
  }
  return {
    id,
    kind: "score",
    prompt: question.prompt,
    levels: question.levels ?? [],
  };
}

/** One option code lists when it asks: its value, and the values its words are filled with. */
export interface ListedOption {
  readonly value: string;
  readonly values?: SlotValues | undefined;
}

/**
 * The key this module's factories hand a view's and a snapshot's constructor. Never exported: only
 * code in this file can make either, so only `buildSnapshot` and `seedSnapshot`, which stay behind
 * the mint lint's owner list (`tools/oxlint/registry/owners.ts`), make registered text from seeds.
 */
const madeHere: unique symbol = Symbol("registry.snapshot");

const refusal = "Only the prompt registry makes a registry view or snapshot.";

function fromSeed(seed: Seed, status: "seed" | "killed"): ResolvedArtifact {
  return Object.freeze({
    id: seed.id,
    kind: seed.kind,
    class: seed.class,
    version: seed.version,
    status,
    words: seed,
    digest: seed.digest,
  });
}

function versionKey(id: string, version: number) {
  return `${id}@${String(version)}`;
}

/** The most specific row that names this call: its market, then its population, then everywhere. */
function rowFor(rows: readonly ActiveRow[], where: RegistryWhere) {
  const scopes = [
    where.market === undefined ? undefined : `market:${where.market}`,
    where.population === undefined
      ? undefined
      : `population:${where.population}`,
    "all",
  ];
  for (const scope of scopes) {
    if (scope === undefined) continue;
    const row = rows.find((candidate) => candidate.scope === scope);
    if (row) return row;
  }
  return undefined;
}

/**
 * What one view of the snapshot serves. Every text it gives is registered and carries its set.
 * Made by `RegistrySnapshot.view` alone: its constructor wants this module's key (PRG93).
 */
export class RegistryView {
  readonly set: string;
  /** `id@version` of every artifact in the view, sorted. */
  readonly members: readonly string[];
  readonly #artifacts: ReadonlyMap<string, ResolvedArtifact>;

  constructor(token: typeof madeHere, artifacts: readonly ResolvedArtifact[]) {
    // Checked first, as `RegisteredText` checks its key (PRG23): a refused call hands no object out.
    if (token !== madeHere || new.target !== RegistryView) {
      throw new TypeError(refusal);
    }
    this.#artifacts = new Map(
      artifacts.map((artifact) => [artifact.id, artifact])
    );
    this.members = Object.freeze(
      artifacts
        .map((artifact) => versionKey(artifact.id, artifact.version))
        .toSorted()
    );
    this.set = setDigestOf(this.members);
    Object.freeze(this);
  }

  get artifacts(): readonly ResolvedArtifact[] {
    return [...this.#artifacts.values()];
  }

  artifact(id: string): ResolvedArtifact {
    const found = this.#artifacts.get(id);
    if (!found) throw new RegistryUnknownError(id);
    return found;
  }

  #mint(
    artifact: ResolvedArtifact,
    text: string,
    values: SlotValues | undefined
  ) {
    return RegisteredText.mint(registryMintKey, {
      id: artifact.id,
      version: artifact.version,
      text: fillTemplate(text, artifact.words.slots, values, artifact.id),
      set: this.set,
      // The digest the snapshot worked out from these very words, never one a caller stated, so
      // the runtime gate can tell words no live registry holds (PRG94).
      sources: [
        {
          id: artifact.id,
          version: artifact.version,
          digest: artifact.digest,
        },
      ],
    });
  }

  /**
   * The artifact's body with its slots filled. A trusted slot takes slot text alone, by the type
   * where the id is written (`SlotValuesFor`, PRG101) and by `fill` at run time.
   */
  text<const TId extends string>(
    id: TId,
    values?: SlotValuesFor<TId>
  ): RegisteredText {
    const artifact = this.artifact(id);
    return this.#mint(artifact, artifact.words.body, values);
  }

  /**
   * A seed piece's words (registry batch 7b, decision PRG238): the message seed it names, filled
   * with the values it holds, which `fill` checks here as `text` does, so a piece a store read back
   * places only what its seed's slots take. Only a message seed's words are a piece's.
   */
  piece(seed: SeedPiece): RegisteredText {
    if (!isSeedPiece(seed)) {
      throw new RegistryFillError("A piece is made by seedPiece or its store.");
    }
    const artifact = this.artifact(seed.id);
    if (artifact.kind !== "message") {
      throw new RegistryFillError(`${seed.id} is not a message seed.`);
    }
    return this.#mint(artifact, artifact.words.body, seed.values);
  }

  /**
   * A question artifact's words, each filled with the same values. A choice whose seed takes
   * options code lists at the time of asking (`listed`) needs them here, each with its value and
   * the values its own words are filled with; a choice that takes none refuses them, so code and
   * seed cannot disagree about where an option's words come from.
   */
  question<const TId extends string>(
    id: TId,
    values?: SlotValuesFor<TId>,
    listed?: readonly ListedOption[]
  ): RegisteredQuestion {
    const artifact = this.artifact(id);
    const terms = artifact.words.question;
    if (terms === undefined) {
      throw new RegistryUnknownError(`${id} as a question`);
    }
    const takesListed = terms.kind === "choice" && terms.listed !== undefined;
    if (takesListed !== (listed !== undefined)) {
      throw new RegistryFillError(
        takesListed
          ? `${id} takes the options code lists, and was given none.`
          : `${id} lists all of its own options.`
      );
    }
    const fill = (text: string) => this.#mint(artifact, text, values);
    const fillSome = (text: string | undefined) =>
      text === undefined ? undefined : fill(text);
    const prompt = fill(artifact.words.body);
    if (terms.kind === "predicate") {
      return {
        id,
        terms,
        prompt,
        whenTrue: fillSome(terms.whenTrue),
        whenFalse: fillSome(terms.whenFalse),
      };
    }
    if (terms.kind === "choice") {
      const fixed = terms.options.map((option) => ({
        value: option.value,
        description: fillSome(option.description),
      }));
      const template = terms.listed;
      // An option code lists is held to a fixed one's rules: its value well formed, and no two
      // options of the question with the same value, so the decide port is never sent a clash.
      const seen = new Set(fixed.map((option) => option.value));
      for (const option of listed ?? []) {
        if (!optionValuePattern.test(option.value) || seen.has(option.value)) {
          throw new RegistryFillError(
            `${id} was given a listed option "${option.value.slice(0, 64)}" that is malformed or taken.`
          );
        }
        seen.add(option.value);
      }
      const given = (listed ?? []).map((option) => ({
        value: option.value,
        description:
          template === undefined
            ? undefined
            : this.#mint(artifact, template.description, option.values),
      }));
      // A choice of code's options alone is asked with two at least, as a fixed one is (PRG83).
      if (fixed.length === 0 && given.length < 2) {
        throw new RegistryFillError(
          `${id} takes code's options alone, and was given fewer than two.`
        );
      }
      return {
        id,
        terms,
        prompt,
        options:
          template?.at === "start"
            ? [...given, ...fixed]
            : [...fixed, ...given],
      };
    }
    return { id, terms, prompt, levels: terms.levels.map(fill) };
  }

  /**
   * A question's threshold by name, as its seed declares it: a row cannot move one (D9), so this is
   * the deployed line. Undefined where the seed has none, which a reader takes as no clear answer.
   */
  threshold(id: string, name: string): number | undefined {
    const thresholds = this.artifact(id).words.question?.thresholds ?? {};
    return Object.hasOwn(thresholds, name)
      ? thresholds[name]?.value
      : undefined;
  }

  /**
   * A question's threshold by name, where code cannot go on without it: a seed that lost the line
   * throws, and the caller fails as it does on any failure of the call, never reading at a guess.
   */
  line(id: string, name: string): number {
    const value = this.threshold(id, name);
    if (value === undefined)
      throw new RegistryUnknownError(`${id} line ${name}`);
    return value;
  }

  /**
   * A quick decision's cache key for these artifacts (`DecideRequest.promptCacheKey`): the code's
   * own key while every one is at its seed, so a deploy changes nothing, and the key with the
   * digest of their versions once any is not, so a swapped wording starts a prefix of its own.
   */
  cacheKeyOf(base: string, ids: readonly string[]) {
    const used = ids.map((id) => this.artifact(id));
    if (used.every((artifact) => artifact.status !== "active")) return base;
    return `${base}-${setDigestOf(used.map((artifact) => versionKey(artifact.id, artifact.version))).slice(3)}`;
  }
}

/**
 * The class, frozen with its prototype as this module loads (as `RegisteredText` is, PRG23), so no
 * method (`text`, `artifact`) can be swapped for one that hands the mint other words. The same
 * class as `RegistryView`, which a snapshot builds its views through.
 */
const SealedView = Object.freeze(
  (Object.freeze(RegistryView.prototype), RegistryView)
);

/**
 * The registry as read at one moment. Immutable; a refresh builds a new one. Made by
 * `buildSnapshot` alone: its constructor wants this module's key (PRG93), and it keeps a frozen
 * copy of the seeds, the rows and the kills it was handed, so a caller that changes its own objects
 * afterwards changes nothing it serves.
 */
export class RegistrySnapshot {
  readonly #seeds: ReadonlyMap<string, Seed>;
  readonly #versions: ReadonlyMap<string, VersionRow>;
  readonly #servable: ReadonlySet<string>;
  readonly #active: ReadonlyMap<string, readonly ActiveRow[]>;
  readonly #kills: RegistryKills;
  readonly #views: Map<string, RegistryView>;
  /** Rows that could not serve, and why, for the doctor and `/ops`. */
  readonly issues: readonly string[];
  readonly rows: RegistryRows;

  constructor(
    token: typeof madeHere,
    given: {
      readonly seeds: readonly Seed[];
      readonly rows: RegistryRows;
      readonly kills: RegistryKills;
      readonly evalPasses: readonly EvalPass[];
      readonly toolCeilings: ReadonlyMap<string, JsonObject>;
    }
  ) {
    if (token !== madeHere || new.target !== RegistrySnapshot) {
      throw new TypeError(refusal);
    }
    // Each seed's digest worked out here from its own words, whatever it says it is: a seed copied
    // from a deployed one with other words keeps its id but never its digest, so what a view fills
    // from it carries a digest no live registry holds, and the runtime gate counts it stray (PRG94).
    const input = {
      ...given,
      seeds: frozenCopy(
        given.seeds.map((seed) => ({ ...seed, digest: artifactDigest(seed) }))
      ),
      rows: frozenCopy(given.rows),
    };
    this.#views = new Map();
    this.#seeds = new Map(input.seeds.map((seed) => [seed.id, seed]));
    // The kills' set of ids is copied, not frozen (a frozen set still adds): this copy is private.
    this.#kills = structuredClone(input.kills);
    this.rows = input.rows;
    const issues: string[] = [...input.kills.issues];
    const versions = new Map<string, VersionRow>();
    const servable = new Set<string>();
    for (const row of input.rows.versions) {
      const key = versionKey(row.artifactId, row.version);
      versions.set(key, row);
      const refused = servingIssues({
        seed: this.#seeds.get(row.artifactId),
        version: { ...row, id: row.artifactId },
        approvals: input.rows.approvals,
        evalPasses: input.evalPasses,
        toolCeiling: input.toolCeilings.get(row.artifactId),
      });
      if (refused.length === 0) servable.add(key);
      else if (
        input.rows.active.some(
          (active) =>
            active.artifactId === row.artifactId &&
            active.version === row.version
        )
      ) {
        issues.push(`${key} cannot serve: ${refused.join(" ")}`);
      }
    }
    const active = new Map<string, ActiveRow[]>();
    for (const row of input.rows.active) {
      if (!this.#seeds.has(row.artifactId)) {
        issues.push(
          `${row.artifactId} has no seed, so its row serves nothing.`
        );
        continue;
      }
      active.set(row.artifactId, [...(active.get(row.artifactId) ?? []), row]);
    }
    this.#versions = versions;
    this.#servable = servable;
    this.#active = active;
    this.issues = Object.freeze(issues);
    Object.freeze(this);
  }

  get seeds(): readonly Seed[] {
    return [...this.#seeds.values()];
  }

  seed(id: string) {
    return this.#seeds.get(id);
  }

  /** Every version on record for an artifact, oldest first. */
  versionsOf(id: string): readonly VersionRow[] {
    return [...this.#versions.values()]
      .filter((row) => row.artifactId === id)
      .toSorted((left, right) => left.version - right.version);
  }

  /** Whether a version on record would serve, if made active. */
  servable(id: string, version: number) {
    return this.#servable.has(versionKey(id, version));
  }

  killedByEnv(id: string) {
    return killedByEnv(this.#kills, id);
  }

  /**
   * Whether anything kills an artifact here: the env's kill, or an active row killed in any scope.
   * A version a view handed a turn stops being held the moment one does (decision PRG100).
   */
  killedAnywhere(id: string) {
    return (
      killedByEnv(this.#kills, id) ||
      (this.#active.get(id) ?? []).some((row) => row.killed)
    );
  }

  #resolve(seed: Seed, where: RegistryWhere): ResolvedArtifact {
    if (killedByEnv(this.#kills, seed.id)) return fromSeed(seed, "killed");
    const rows = this.#active.get(seed.id) ?? [];
    if (rows.some((row) => row.killed && row.scope === "all")) {
      return fromSeed(seed, "killed");
    }
    const row = rowFor(rows, where);
    if (!row) return fromSeed(seed, "seed");
    if (row.mode === "seed" || row.version === undefined) {
      return fromSeed(seed, row.killed ? "killed" : "seed");
    }
    const key = versionKey(seed.id, row.version);
    const version = this.#versions.get(key);
    if (!version || !this.#servable.has(key)) return fromSeed(seed, "seed");
    return Object.freeze({
      id: seed.id,
      kind: seed.kind,
      class: version.class,
      version: version.version,
      status: "active",
      words: version,
      digest: version.digest,
      scope: row.scope,
    });
  }

  /**
   * Whether this snapshot serves these exact words somewhere (decision PRG94): the deployed seed at
   * its version and digest, or a version an active row names in any scope, that may serve and whose
   * digest is this one. A kill sends an artifact back to its seed, so a killed one serves its seed
   * alone. The runtime gate asks this of every artifact a registered text came from.
   */
  serves(id: string, version: number, digest: string): boolean {
    const seed = this.#seeds.get(id);
    if (!seed) return false;
    if (seed.version === version && seed.digest === digest) return true;
    const rows = this.#active.get(id) ?? [];
    if (
      killedByEnv(this.#kills, id) ||
      rows.some((row) => row.killed && row.scope === "all")
    ) {
      return false;
    }
    const key = versionKey(id, version);
    const row = this.#versions.get(key);
    return (
      row?.digest === digest &&
      this.#servable.has(key) &&
      rows.some(
        (active) =>
          active.mode === "version" &&
          active.version === version &&
          !active.killed
      )
    );
  }

  /** What serves a call for this market and population. One view per pair, kept on the snapshot. */
  view(where: RegistryWhere = {}): RegistryView {
    const key = `${where.market ?? ""}\n${where.population ?? ""}`;
    const kept = this.#views.get(key);
    if (kept) return kept;
    const made = new SealedView(
      madeHere,
      [...this.#seeds.values()].map((seed) => this.#resolve(seed, where))
    );
    this.#views.set(key, made);
    return made;
  }
}

/** The snapshot's class, frozen with its prototype as this module loads, as a view's is. */
const SealedSnapshot = Object.freeze(
  (Object.freeze(RegistrySnapshot.prototype), RegistrySnapshot)
);

/** The registry read from its three layers. The only way a snapshot, and so registered text, is made. */
export function buildSnapshot(input: {
  readonly seeds: readonly Seed[];
  readonly rows: RegistryRows;
  readonly kills: RegistryKills;
  readonly evalPasses?: readonly EvalPass[] | undefined;
  readonly toolCeilings?: ReadonlyMap<string, JsonObject> | undefined;
}) {
  return new SealedSnapshot(madeHere, {
    seeds: input.seeds,
    rows: input.rows,
    kills: input.kills,
    evalPasses: input.evalPasses ?? [],
    toolCeilings: input.toolCeilings ?? new Map(),
  });
}

/** The seeds alone, as deployed: what evals, scripts and a never-read process are measured on. */
export function seedSnapshot(seeds: readonly Seed[]) {
  return buildSnapshot({
    seeds,
    rows: emptyRegistryRows,
    kills: registryKillsOf(undefined),
  });
}
