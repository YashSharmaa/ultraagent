/**
 * A neutral question and what someone answers. Asked in the words the config gives, which
 * cannot show the age wanted, and read here: a year of birth or a plain age, and a two-digit year
 * with a leading zero ("05") as 20xx, since the question asks for a year. Nothing they said
 * is kept. Only the result is, with the method beside it, and a market that asks for more than
 * this takes the word of it only when it says someone is a minor.
 */
import type { AgeAssurancePort, AgeResult } from "@core/ports/age";
import type { AdapterDeps } from "@core/ports/common";

const yearAlone =
  /^(?:(?:i was )?born (?:in )?|in |the year |year )?((?:19|20)\d{2})$/iu;
/** "05" answers a question that asks for a year: 2005, never an age of five (A2B11). */
const shortYear = /^0(\d)$/u;
const ageAlone =
  /^(?:(?:i'm|im|i am|age|aged)\s+)?(\d{1,3})(?:\s*(?:years? old|yrs? old|y\/?o))?$/iu;

function statusFor(age: number, legalAge: number): AgeResult {
  if (!Number.isInteger(age) || age < 1 || age > 120) {
    return { status: "inconclusive" };
  }
  return age >= legalAge
    ? { status: "adult", method: "self_declare" }
    : { status: "minor", method: "self_declare", ageAtMost: age };
}

/**
 * A year says how old someone turns this year, which is one of two ages. Where those fall
 * either side of the line it says nothing, because stopping an adult sticks.
 */
function statusForYear(born: number, thisYear: number, legalAge: number) {
  const turning = thisYear - born;
  return born > thisYear || turning === legalAge
    ? ({ status: "inconclusive" } as const)
    : statusFor(turning, legalAge);
}

export function createSelfDeclarePort(_deps: AdapterDeps): AgeAssurancePort {
  return {
    start: () => Promise.resolve({ kind: "ask", question: "birth_year" }),
    read: ({ text, legalAge, now }) => {
      const words = text
        .normalize("NFKC")
        .replaceAll(/[‘’`]/gu, "'")
        .replace(/[.!\s]+$/u, "")
        .trim();
      const year = yearAlone.exec(words);
      if (year?.[1]) {
        return Promise.resolve(
          statusForYear(
            Number(year[1]),
            new Date(now).getUTCFullYear(),
            legalAge
          )
        );
      }
      const short = shortYear.exec(words);
      if (short?.[1]) {
        return Promise.resolve(
          statusForYear(
            2000 + Number(short[1]),
            new Date(now).getUTCFullYear(),
            legalAge
          )
        );
      }
      const age = ageAlone.exec(words);
      return Promise.resolve(
        age?.[1]
          ? statusFor(Number(age[1]), legalAge)
          : { status: "inconclusive" }
      );
    },
  };
}
