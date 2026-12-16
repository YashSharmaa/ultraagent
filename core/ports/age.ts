/**
 * Establishing someone's age. A market says what method it takes and what someone gets until
 * then, in its `age` block, and this is how a method is reached. The neutral self-declaration
 * is built, and a vendor's estimate or check is only a stub that fails closed. A method's word
 * counts only as far as `ageResultCounts` says: self-declaring can only ever say someone is a
 * minor where a market asks for more. See docs/architecture.md section 13.
 */
import type { Ctl } from "./common";

export type AgeMethod = "self_declare" | "estimate" | "verify";

export type AgeStart =
  /** Asked here in the thread, in the words the config gives for this question. */
  | { readonly kind: "ask"; readonly question: "birth_year" }
  /** On a page of the vendor's, reached by a link. */
  | { readonly kind: "handoff"; readonly url: string }
  /** Nothing can establish anyone's age this way right now, and nothing is asked. */
  | { readonly kind: "unavailable" };

export type AgeResult =
  /** Their age, as far as this method can say. Nothing they said goes any further. */
  | {
      readonly status: "adult" | "minor";
      readonly method: AgeMethod;
      /** The oldest they can be, where that was said. Only used in this turn, and never kept. */
      readonly ageAtMost?: number | undefined;
    }
  /** What they said does not answer it. It is an ordinary message. */
  | { readonly status: "inconclusive" }
  /** This method cannot say anything to anyone right now. */
  | { readonly status: "unavailable" };

export interface AgeAssurancePort {
  start(request: { readonly legalAge: number }, ctl: Ctl): Promise<AgeStart>;
  read(
    answer: {
      readonly text: string;
      readonly legalAge: number;
      /** Epoch ms, so a year of birth can be read as an age. */
      readonly now: number;
    },
    ctl: Ctl
  ): Promise<AgeResult>;
}
