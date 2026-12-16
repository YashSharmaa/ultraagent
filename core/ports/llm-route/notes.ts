/**
 * The route model's own words on the provider's prompt (registry batch 6, decision PRG191; PRG49
 * named them): the note on a re-run with tools on, the notes after a first bubble went or a reply
 * was cut, the lines that stand where a file or a picture no longer goes, the framing line of a
 * quick decision and a model family's chat style. Each is a seed under `config/prompts/wire-note/`,
 * read from the registry's words the composition hands this call (`RouteRuntime.words`, from
 * `AdapterDeps.prompts`), so none is a string in code. Which note goes, and where, stays here and in
 * `model.ts`: the conditions are code (design 2.1), only the words moved. A call with no registry
 * words in reach fails where it needs one, never sending words of its own in its place. Each note
 * is registered text until the wire takes `registeredWords` of it where it stands, so a note of the
 * code's own does not compile in a note's place (registry batch 6's cold check, PRG200).
 */
import { RegistrySlotBoundsError } from "../../control-plane/registry/fill";
import { PortError, registryWordsMissing } from "../common";
import { workSentinel } from "../llm";
import type {
  PortSlotValuesFor,
  RegisteredText,
  RegistryWords,
} from "../registered-text";

/** The tool whose older looks the route takes the stills off (`look_at_video`, MVQ5). */
export const videoLookTool = "look_at_video";

/** The registry's words, or the call's refusal: a note never goes as words of the code's own. */
function wordsOf(words: RegistryWords | undefined): RegistryWords {
  if (words === undefined) {
    throw new PortError(
      registryWordsMissing,
      "The route's notes are not in reach of this call, so it does not go.",
      { retryable: false }
    );
  }
  return words;
}

/**
 * One note, its slots filled: the registry's words, for the provider's prompt. Its values are read
 * by the note's id, so a trusted slot takes slot text here as anywhere (PRG214).
 */
function noteText<const TId extends string>(
  words: RegistryWords | undefined,
  id: TId,
  values?: PortSlotValuesFor<TId>
): RegisteredText {
  return wordsOf(words).text(id, values);
}

/**
 * The notes one call may put on the wire, each read from the registry when it is first wanted, so
 * a call that needs none reads none.
 */
export function routeNotes(words: RegistryWords | undefined) {
  return {
    /** Told to a call re-run with tools on after the model said it needs them. */
    toolsOn: () =>
      noteText(words, "wire-note/tools-on", { sentinel: workSentinel }),
    /** Told to the run that carries on after a chat reply's first bubble went early (BOV3). */
    whatWent: () =>
      noteText(words, "wire-note/what-went", { sentinel: workSentinel }),
    /**
     * Told to a call on a turn whose replies already said something its history lacks (BOV10). It
     * never names tools or the sentinel: a call held whole may still ask for tools the usual way.
     */
    alreadySaid: () => noteText(words, "wire-note/already-said"),
    /** Where a file the market keeps off the call stood. */
    omittedFile: () => noteText(words, "wire-note/omitted-file"),
    /** Where a file sent earlier stood, once it no longer goes with the call (S4, H10, XD5). */
    droppedFile: () => noteText(words, "wire-note/dropped-file"),
    /**
     * Where an older picture a code agent read stood (FL21), by the path its read gave, or with no
     * path where its words gave none. The path is what this port read out of the tool's own words,
     * which the seed's `port-read` slot takes as read (PRG214). A path the slot cannot hold (past
     * its length, or with a control character in it) stands as the note with no path, so the call
     * still goes; any other refusal is the call's, never a quiet change of the words.
     */
    toolPicture: (path: string | undefined): RegisteredText => {
      if (path !== undefined) {
        try {
          return noteText(words, "wire-note/tool-picture.at", { path });
        } catch (cause) {
          if (!(cause instanceof RegistrySlotBoundsError)) throw cause;
        }
      }
      return noteText(words, "wire-note/tool-picture");
    },
    /** Where an older look's stills stood (MVQ5). */
    olderLook: () =>
      noteText(words, "wire-note/older-look", { tool: videoLookTool }),
    /** A model family's chat style, where its vendor says the family takes it (KC10). */
    chatStyle: () => noteText(words, "wire-note/chat-style"),
  };
}

export type RouteNotes = ReturnType<typeof routeNotes>;

/** The route's framing line on a quick decision (PRG42), from the registry's words. */
export function decisionFrame(
  words: RegistryWords | undefined
): RegisteredText {
  return noteText(words, "wire-note/decision-frame");
}
