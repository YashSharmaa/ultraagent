/**
 * Registered texts put together as one, for a system message that code assembles from several
 * artifacts by its own conditions (registry batch 2, decision PRG41): the words all come out of the
 * registry and code adds only the white space between them, so the joined text reaches the model
 * byte for byte as the pieces did when they were literals joined in code. It carries the first
 * piece's id and version, the text the message is named by, and refuses pieces read from different
 * views, so no message mixes versions.
 */
import { RegisteredText, registryMintKey } from "../../ports/registered-text";

/** The only things code may put between two registered texts: no words of its own. */
const separators = ["", " ", "\n", "\n\n"] as const;
type Separator = (typeof separators)[number];

/** Whether a separator is one of the four, at run time: a cast or `any` can hand the type anything (PRG97). */
function isSeparator(value: string) {
  return separators.some((separator) => separator === value);
}

class RegistryJoinError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RegistryJoinError";
  }
}

export function joinRegistered(
  pieces: readonly [RegisteredText, ...RegisteredText[]],
  separator: Separator
): RegisteredText {
  if (!isSeparator(separator)) {
    throw new RegistryJoinError(
      "Registered texts join by nothing, a space, a new line or a blank line."
    );
  }
  const [first] = pieces;
  for (const piece of pieces) {
    if (!RegisteredText.holds(piece)) {
      throw new RegistryJoinError("Only registered text joins.");
    }
    if (piece.set !== first.set) {
      throw new RegistryJoinError(
        "Registered texts from different views never join."
      );
    }
  }
  if (pieces.length === 1) return first;
  return RegisteredText.mint(registryMintKey, {
    id: first.id,
    version: first.version,
    text: pieces.map((piece) => piece.text).join(separator),
    set: first.set,
    // Every piece's artifact, so the runtime gate checks each of them, not only the first (PRG94).
    sources: pieces.flatMap((piece) => piece.sources),
  });
}
