/**
 * The prompt registry's file layer (design 4, 5.3): the checked-in manifest is the seeds as they are
 * on disk, every seed reads, every seed is used by production code, and the one artifact batch 0
 * moved is byte for byte the words it replaced (the golden test), so moving it changed nothing.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  RegistryUnknownError,
  seedSnapshot,
} from "@core/control-plane/registry/snapshot";
import {
  signsAsThem,
  signsAsThemArtifact,
  signsAsThemCacheKey,
  signsAsThemQuestion,
} from "@core/turn/style-guard";
import { promptSeedFiles } from "@config/prompts/manifest";
import type { ArtifactId } from "@config/prompts/manifest";
import { measuredSeeds, promptSeeds } from "@config/prompts/seeds";
import { readSource, textFilesUnder } from "@tools/policy-checks/source-files";
import { seedPaths } from "../../scripts/registry-build";
import { questionWords } from "@core/ports/llm";
import { framedSlots } from "@core/control-plane/registry/types";
import { framedSlotsById } from "@core/control-plane/registry/framed-slots";

/** Every source file under these layers, tests left out, as one text. */
const sourceOf = (layers: readonly string[]) =>
  layers
    .flatMap((layer) => textFilesUnder(process.cwd(), layer))
    .filter(
      (file) =>
        /\.tsx?$/u.test(file) &&
        !/(?:^|\/)tests?\//u.test(file) &&
        !file.endsWith(".test.ts") &&
        // The seeds' own words, made from the files: not a reader of any of them.
        file !== "config/prompts/manifest.ts"
    )
    .map((file) => readSource(process.cwd(), file))
    .join("\n");
/** The questions only an eval or a script asks, which production never reads (PRG84). */
const evalOnly = (id: string) => id.startsWith("question/eval.");
/** A seed owned by an eval's or a script's code, which a server never serves (PRG86). */
const ownedByMeasuring = (seed: (typeof measuredSeeds)[number]) =>
  /^(?:evals|scripts)\//u.test(seed.owner.code);

/**
 * A framed slot as a note's or a question's declares it, or a message seed's with the kinds of words
 * it takes (registry batch 7b, PRG237).
 */
function isFramed(spec: (typeof measuredSeeds)[number]["slots"][string]) {
  return spec === "framed" || (spec instanceof Object && "framed" in spec);
}

describe("the prompt registry's manifest", () => {
  it("holds every seed file as it is on disk, and nothing else", () => {
    const onDisk = seedPaths().map((file) => ({
      path: file,
      text: readFileSync(path.join("config/prompts", file), "utf8"),
    }));
    expect(promptSeedFiles).toEqual(onDisk);
    expect(measuredSeeds.map((seed) => seed.id)).toEqual(
      onDisk.map((file) => file.path.replace(/\.md$/u, ""))
    );
  });

  it("names no seed that production code never reads (seed coverage)", () => {
    const production = sourceOf([
      "core",
      "agent",
      "compose",
      "adapters",
      "app",
    ]);
    const unused = promptSeeds.filter(
      (seed) => !evalOnly(seed.id) && !production.includes(`"${seed.id}"`)
    );
    expect(unused.map((seed) => seed.id)).toEqual([]);
  });

  it("holds each framed slot's kinds as the seeds name them, generated and never edited (PRG237)", () => {
    const fromSeeds = Object.fromEntries(
      measuredSeeds.flatMap((seed) => {
        const slots = Object.entries(seed.slots).flatMap(([name, spec]) =>
          spec instanceof Object && "framed" in spec
            ? [[name, [...spec.framed]] as const]
            : []
        );
        return slots.length === 0
          ? []
          : [[seed.id, Object.fromEntries(slots)] as const];
      })
    );
    expect(framedSlotsById).toEqual(fromSeeds);
  });

  it("lists exactly the framed slots the deployed seeds declare, and no other (PRG82)", () => {
    const declared = measuredSeeds.flatMap((seed) =>
      Object.entries(seed.slots)
        .filter(([, spec]) => isFramed(spec))
        .map(([slot]) => `${seed.id} ${slot}`)
    );
    expect(declared.toSorted()).toEqual(
      framedSlots.map((pair) => `${pair.artifact} ${pair.slot}`).toSorted()
    );
    expect(
      measuredSeeds
        .filter((seed) => Object.values(seed.slots).some(isFramed))
        .filter((seed) => seed.class !== "safety")
        .map((seed) => seed.id)
    ).toEqual([]);
  });

  it("reads each eval's own seed from an eval or a script, and never from production (PRG84)", () => {
    const measuring = sourceOf(["evals", "scripts"]);
    const evalSeeds = measuredSeeds.filter((seed) => evalOnly(seed.id));
    expect(evalSeeds.length).toBeGreaterThan(0);
    expect(
      evalSeeds
        .filter((seed) => !measuring.includes(`"${seed.id}"`))
        .map((seed) => seed.id)
    ).toEqual([]);
    // An eval's words, the framework judge's own among them, never serve a person.
    const production = sourceOf([
      "core",
      "agent",
      "compose",
      "adapters",
      "app",
      "config",
      "db",
      "shared",
      "web",
    ]);
    expect(production).not.toMatch(/["'`]question\/eval\./u);
  });

  it("serves none of an eval's own seeds, however its id is built (PRG86)", () => {
    // The framework judge's seeds are a whole prompt in trusted slots: served, they would register
    // any words. A server's seeds leave every eval's out, so an id built by joining strings, which
    // the source check above cannot see, reads as unknown and nothing is asked.
    // An eval's id is owned by an eval or a script, and nothing else is.
    expect(
      measuredSeeds
        .filter((seed) => evalOnly(seed.id) !== ownedByMeasuring(seed))
        .map((seed) => seed.id)
    ).toEqual([]);
    expect(promptSeeds.filter((seed) => evalOnly(seed.id))).toEqual([]);
    expect(promptSeeds).toEqual(
      measuredSeeds.filter((seed) => !ownedByMeasuring(seed))
    );
    const served = seedSnapshot(promptSeeds).view();
    const built = ["question", "eval.framework.boolean"].join("/");
    // An id the type knows only as a wide string takes no values (PRG241): unknown either way.
    expect(() => served.question(built)).toThrow(RegistryUnknownError);
    expect(() => served.artifact(`${built}-criteria`)).toThrow(
      RegistryUnknownError
    );
  });
});

/** One answer to the moved question, at a chance of yes. */
function answer(chance: number) {
  return [{ id: "signs_as_them", value: true, probability: chance }];
}

describe("question/signs-as-them, moved in batch 0", () => {
  const prompts = seedSnapshot(promptSeeds).view();
  const artifact: ArtifactId = signsAsThemArtifact;

  it("asks byte for byte what the code asked before it moved (the golden test)", () => {
    expect(artifact).toBe("question/signs-as-them");
    expect(questionWords(signsAsThemQuestion(prompts))).toEqual({
      id: "signs_as_them",
      kind: "predicate",
      prompt:
        "Is the letter or message in `draft` one that the person in `person_asked` will sign and send under their own name?",
      whenTrue:
        "They asked for words to send themselves, so the name under the sign-off is theirs.",
      whenFalse:
        "It is written for someone else to sign or send, on another person's behalf, or as a template for others.",
    });
    expect(signsAsThemCacheKey(prompts)).toBe("signs-as-them-v1");
  });

  it("reads its answer at the line it was read at before, 0.7", () => {
    expect(signsAsThem(answer(0.71), prompts)).toBe(true);
    expect(signsAsThem(answer(0.69), prompts)).toBe(false);
  });
});
