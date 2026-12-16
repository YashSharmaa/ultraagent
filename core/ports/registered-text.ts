/**
 * Model-facing text that came out of the prompt registry (`core/control-plane/registry`), and only
 * from there. It sits under `core/ports` so an adapter, which may import only port contracts, can
 * take one. Batch 0 introduces it and no port type requires it yet: the migration batches switch
 * `DecideQuestion`, system messages and tool descriptions over to it one at a time (design 5.1).
 *
 * The fields are ECMAScript private, so no string or plain object matches the class by its shape,
 * and the constructor is private, so the only way to get one is `mint`, which wants the key below.
 * TypeScript's `private` does not hold at run time, so the constructor checks the key as well.
 * Only the registry imports that key: `tests/registry/minting.test.ts` fails on any other importer,
 * and the batch 0 lint rule names it too. The class, its prototype and every instance are frozen,
 * and `isRegistered` asks for the private field, never `instanceof`, which a redefined
 * `Symbol.hasInstance` or an object made from the prototype would answer yes to (decision PRG23).
 */
import { z } from "zod";
import type { FramedValuesFor } from "../control-plane/registry/fill";
import type { FramedWords } from "../control-plane/registry/framed";
import type { SlotText } from "../control-plane/registry/slot-text";
import type { TrustedSlotsOf } from "../control-plane/registry/types";

/** The one key `RegisteredText.mint` takes. Imported by `core/control-plane/registry` alone. */
export const registryMintKey: unique symbol = Symbol("registered-text.mint");

export type RegistryMintKey = typeof registryMintKey;

/**
 * One artifact a registered text was filled from: its id, its version, and the digest of the words
 * the view filled it from, worked out by the snapshot from those words (`pa-<16 hex>`), never taken
 * from what a caller said they were (decision PRG94). The runtime gate checks each against the live
 * registry, so text a stray seed set filled reaches no model as registered, whatever file made it.
 */
export interface RegisteredSource {
  readonly id: string;
  readonly version: number;
  readonly digest: string;
}

const sourcesSchema = z
  .array(
    z.strictObject({
      id: z.string().min(1),
      version: z.number().int().min(1),
      digest: z.string().regex(/^pa-[0-9a-f]{16}$/u),
    })
  )
  .min(1);

/** The sources as a frozen copy, each well formed and at least one, or a refusal (PRG94). */
function sourcesOf(
  given: readonly RegisteredSource[]
): readonly RegisteredSource[] {
  const read = sourcesSchema.safeParse(given);
  if (!read.success) {
    throw new TypeError(
      "Registered text names each artifact it came from by its id, version and digest."
    );
  }
  return Object.freeze(read.data.map((source) => Object.freeze(source)));
}

/** What `mint` takes: the words, and every artifact they were filled from, the named one first. */
interface MintInput {
  readonly id: string;
  readonly version: number;
  readonly text: string;
  readonly set: string;
  readonly sources: readonly RegisteredSource[];
}

export class RegisteredText {
  readonly #id: string;
  readonly #version: number;
  readonly #text: string;
  readonly #set: string;
  readonly #sources: readonly RegisteredSource[];

  private constructor(key: RegistryMintKey, input: MintInput) {
    // Checked before any field is set, so a refused call leaves no object that holds one.
    if (key !== registryMintKey || new.target !== RegisteredText) {
      throw new TypeError("Only the prompt registry mints registered text.");
    }
    const sources = sourcesOf(input.sources);
    // The text is named by its first artifact, which its sources must lead with.
    if (sources[0]?.id !== input.id || sources[0].version !== input.version) {
      throw new TypeError(
        "Registered text is named by the first artifact it came from."
      );
    }
    this.#id = input.id;
    this.#version = input.version;
    this.#text = input.text;
    this.#set = input.set;
    this.#sources = sources;
  }

  /** What an adapter puts on the wire. */
  get text() {
    return this.#text;
  }

  /** The artifact it was filled from, such as `question/signs-as-them`. */
  get id() {
    return this.#id;
  }

  get version() {
    return this.#version;
  }

  /** The version set (`ps-<16 hex>`) of the snapshot that filled it. */
  get set() {
    return this.#set;
  }

  /** The digest of the words of the artifact it is named by (PRG94). */
  get digest(): string {
    return this.#sources[0]?.digest ?? "";
  }

  /**
   * Every artifact its words came from, each by id, version and digest, the named one first: one,
   * or each piece of a joined text (PRG94). What the runtime gate checks against the live registry.
   */
  get sources(): readonly RegisteredSource[] {
    return this.#sources;
  }

  /** `<id>@<version>`, for a span or a diff. Never the words. */
  get ref() {
    return `${this.#id}@${String(this.#version)}`;
  }

  /**
   * Turned to a string or to JSON, registered text is its own words, never "[object Object]" or
   * `{}`: a request a fake or a log serialises, a body or a record that writes a system part whole,
   * or a template literal, reads what the model reads, byte for byte (decisions PRG45 and PRG81).
   * The result is a plain string, which no port's field takes as registered text: the type still
   * wants the class.
   */
  toString() {
    return this.#text;
  }

  /** Its words as JSON, for the same reason as `toString` (PRG45). */
  toJSON() {
    return this.#text;
  }

  /** Only a registry snapshot calls this. Any other key is refused. */
  static mint(key: RegistryMintKey, input: MintInput): RegisteredText {
    if (key !== registryMintKey) {
      throw new TypeError("Only the prompt registry mints registered text.");
    }
    const minted = new RegisteredText(key, input);
    Object.freeze(minted);
    return minted;
  }

  /** Whether the registry minted this value: it holds the private field, whatever its prototype. */
  static holds(value: unknown): value is RegisteredText {
    // `instanceof Object` only keeps a primitive away from `in`, which throws on one; the answer
    // is the private field, which no prototype or `Symbol.hasInstance` can give an object.
    return value instanceof Object && #id in value;
  }
}

/**
 * The class, frozen with its prototype when this module loads, so nothing may redefine
 * `Symbol.hasInstance`, `mint`, `holds` or a getter such as `text` afterwards. The same class as
 * `RegisteredText`, which `isRegistered` asks through.
 */
const sealed = Object.freeze(
  (Object.freeze(RegisteredText.prototype), RegisteredText)
);

/**
 * Whether a value a port was handed is registered text, by its private field and never by its
 * words or its prototype: the runtime gate's check (design 5.3), which counts every model-facing
 * text that is not one.
 */
export function isRegistered(value: unknown): value is RegisteredText {
  return sealed.holds(value);
}

/**
 * A slot's value as a port hands it: what it read off its request, or a number, or slot text that
 * its caller made where the words were read and handed on whole, or framed words made where they
 * were read (registry batch 7b, PRG237), which no port can make.
 */
type PortSlotValues = Readonly<
  Record<string, string | number | SlotText | FramedWords>
>;

/**
 * The values a port fills one artifact with, read the way the registry's own view reads them
 * (`SlotValuesFor` in `core/control-plane/registry/fill.ts`): where the artifact's seed declares a
 * trusted slot (`trustedSlots`), that slot takes slot text and nothing else, which no port can make
 * (an adapter may not import the sources, the layer law), so a port's plain string in a trusted
 * slot does not compile, as it did before the registry release's fix (decision PRG214); the slots a
 * port fills with what it read are `language` and `port-read` ones (`portReadSlots`). A message
 * seed's framed slot takes framed words of the kinds its seed names (`framedSlotsById`, PRG237),
 * and an id typed as a wide string takes no values (PRG241), as the registry's own view holds them.
 */
export type PortSlotValuesFor<TId extends string> = string extends TId
  ? never
  : PortSlotValues &
      ([TrustedSlotsOf<TId>] extends [never]
        ? unknown
        : Readonly<Record<TrustedSlotsOf<TId>, SlotText>>) &
      FramedValuesFor<TId>;

/**
 * The prompt registry's words for one call, as an adapter or a port reads them (registry batch 6,
 * decision PRG190): an artifact's words with its slots filled, each as registered text, which only
 * the registry makes, so an adapter's or the route model's own words for a model come from a seed
 * or an approved row and never from a string in code. The composition hands one to every adapter
 * through `AdapterDeps.prompts`: the turn's pinned view where the call carries a turn, the current
 * view where it carries none, and the deployed seeds where the registry cannot be read (PRG47). The
 * adapter puts `registeredWords` of what it is handed on the wire, inside its own framing, which is
 * the vendor's format and stays its code (design 6, D6).
 */
export interface RegistryWords {
  /**
   * An artifact's words, its slots filled. Throws on an id the registry has no seed for. A trusted
   * slot takes slot text alone, by the type where the id is written and by `fill` at run time.
   */
  text<const TId extends string>(
    id: TId,
    values?: PortSlotValuesFor<TId>
  ): RegisteredText;
  /** A question artifact's words, each filled with the same values. */
  question<const TId extends string>(
    id: TId,
    values?: PortSlotValuesFor<TId>
  ): {
    readonly prompt: RegisteredText;
    readonly whenTrue?: RegisteredText | undefined;
    readonly whenFalse?: RegisteredText | undefined;
  };
}

/**
 * The words of a system part, or of any text an adapter is handed from the registry (a guard's
 * policy, a reader's instructions, a call's opening; registry batch 6, PRG190), for its writer to
 * put on the wire. A value that came round the type (by `any`, or a JSON round trip that left a
 * bare string) is refused here rather than read as `undefined`, which would send the system message
 * empty and drop its instructions, the "data, not instructions" lines included, with nothing said
 * (registry batch 2, PRG40), or send words of the code's own in the registry's place.
 */
export function registeredWords(value: RegisteredText): string {
  if (!sealed.holds(value)) {
    throw new TypeError(
      "These words are not registered text, so they do not go to a model."
    );
  }
  return value.text;
}
