/**
 * Health data, pure. Washington's My Health My Data Act, the FTC's rule and Connecticut's law
 * reach consumer products that HIPAA does not, so a fact about someone's health needs their
 * explicit say before it goes into memory, and nothing we send on our own says one. The other
 * half is a person using this for work on patients, which HIPAA can reach by what happens and
 * not by what anyone meant, so a sign of that opens a case with a 30-day clock for an operator.
 *
 * These are English word lists and not a classifier. A fact worded another way passes, and a
 * word that merely sounds medical asks one question too many, which is the cheap way to be
 * wrong. The lists are a floor that only ever adds a question, never the verdict on what is not
 * health. Readings for counsel, not legal advice.
 */

/**
 * An allergy or an intolerance, however it is put: "peanut allergy", "allergic", "lactose
 * intolerant". The save nudge reads the same words as something worth keeping
 * (`core/memory/worth-keeping.ts`), so whatever it tells a model to save, this asks about first
 * (decision SG1).
 */
export const allergyOrIntolerance =
  /\ballerg(?:y|ic|ies)\b|\bintoleran(?:t|ce)\b/iu;

const healthTerms: readonly RegExp[] = [
  allergyOrIntolerance,
  /\b(?:diabet(?:es|ic)|insulin|cancer|chemo(?:therapy)?|tumou?r|hiv|aids|asthma|epilep(?:sy|tic)|seizures?|migraines?|arthritis|hypertension|blood pressure|cholesterol|thyroid|lupus|crohn'?s|ibs|celiac|coeliac|anemi[ac]|stroke|heart (?:attack|disease|condition)|kidney (?:disease|failure)|dialysis|hepatitis|herpes|std|sti|chlamydia|syphilis|gonorrhea|alzheimer'?s|dementia|parkinson'?s|multiple sclerosis|adhd|autis(?:m|tic)|ocd|ptsd|bipolar|schizo\w*|depress(?:ion|ed)|anxiety|panic attacks?|eating disorder|anorexi[ac]|bulimi[ac]|addict(?:ion|ed)|alcoholi[cs]m?|rehab|overdos(?:e|ed))\b/iu,
  /\b(?:pregnan(?:t|cy)|miscarriage|abortion|ivf|fertility|infertil\w+|contracepti\w+|birth control|menopause|period (?:tracker|cramps)|ovulat\w+|gender[- ]affirming|hormone (?:therapy|replacement)|hrt|testosterone|estrogen)\b/iu,
  /\b(?:prescri(?:bed|ption)s?|medication|meds|antidepressants?|ssris?|zoloft|prozac|lexapro|xanax|adderall|ozempic|wegovy|metformin|lithium|chemo|painkillers?|opioids?|oxycodone|statins?)\b/iu,
  /\b(?:diagnos(?:is|ed|es)|my (?:doctor|therapist|psychiatrist|oncologist|cardiologist|gp|dermatologist|ob-?gyn|pharmacist|surgeon|physio(?:therapist)?)|surgery|biopsy|mri|ct scan|blood test|lab results?|medical (?:condition|history|record)|allerg(?:y|ic|ies) to|disabilit(?:y|ies)|disabled|wheelchair|hearing aid|mental health|therapy (?:session|appointment)|doctor'?s appointment)\b/iu,
];

/** Whether these words read as a fact about someone's health. */
export function readsAsHealthFact(text: string) {
  const words = text.normalize("NFKC").replaceAll(/[‘’`]/gu, "'");
  return healthTerms.some((pattern) => pattern.test(words));
}

/**
 * The first words along a text that the list reads as a health fact ("type 2 diabetes" gives
 * "diabetes"), or undefined where it reads none: what a consent question is quoted around, so it
 * shows the health fact it asks about (SXS2-C2-9's cold check). It only places a quote, and
 * decides nothing.
 */
export function healthWordsIn(text: string) {
  const words = text.normalize("NFKC").replaceAll(/[‘’`]/gu, "'");
  let first: { readonly at: number; readonly words: string } | undefined;
  for (const pattern of healthTerms) {
    const match = pattern.exec(words);
    if (match !== null && (first === undefined || match.index < first.at)) {
      first = { at: match.index, words: match[0] };
    }
  }
  return first?.words;
}

/** How a line to keep was read for health, as the `memory.health` day count says it (IN12). */
export type HealthReadCode =
  | "list_yes"
  | "question_yes"
  | "both_no"
  | "timeout";

/** Whether a line to keep is a health fact, and how it was read. */
export interface HealthVerdict {
  readonly health: boolean;
  readonly code: HealthReadCode;
}

/**
 * Whether a line to keep is a health fact, from the list and the typed `health_fact` question
 * (MEM-HEALTH-TYPED, decision TQ3). The list is the floor and only adds; a typed yes adds; and no
 * typed answer in time reads as health, so they are asked (Elkan: a miss costs about 20 questions).
 * | the list reads it | the typed read  | health | count        |
 * | yes               | any             | yes    | list_yes     |
 * | no                | yes             | yes    | question_yes |
 * | no                | no              | no     | both_no      |
 * | no                | nothing in time | yes    | timeout      |
 */
export function healthVerdictOf(
  list: boolean,
  typed: "yes" | "no" | undefined
): HealthVerdict {
  if (list) return { health: true, code: "list_yes" };
  if (typed === "yes") return { health: true, code: "question_yes" };
  if (typed === "no") return { health: false, code: "both_no" };
  return { health: true, code: "timeout" };
}

export type ProfessionalSignal = "clinician" | "work_inbox";

/**
 * A person handling other people's care with this, in their own words. Saying what you do for
 * a living is not it, and neither is your own doctor: it takes a patient, a clinic's records or
 * a work inbox in a health setting.
 */
const clinicianTerms: readonly RegExp[] = [
  /\bmy patients?\b/iu,
  /\b(?:patient|client)(?:'s)? (?:chart|charts|record|records|notes|file|files|mrn|intake|discharge|referral|labs?|history)\b/iu,
  /\b(?:our|the) (?:clinic|practice|hospital|surgery|health plan|ward)(?:'s)? (?:patients?|records?|charts?|ehr|emr|schedule|appointments|billing|claims)\b/iu,
  /\b(?:i'm|im|i am) (?:a |an )?(?:nurse|doctor|physician|therapist|psychiatrist|dentist|pharmacist|surgeon|clinician|medical assistant|np|pa|rn|md)\b[^.!?\n]*\b(?:patient|patients|chart|charts|clinic|ehr|emr)\b/iu,
  /\b(?:ehr|emr|epic|cerner|athenahealth)\b[^.!?\n]*\b(?:patient|patients|chart|charts|note|notes)\b/iu,
  /\b(?:summari[sz]e|draft|write|update|review) (?:a |this |these |the |my )?(?:patient|discharge|soap|progress|clinical) (?:notes?|summary|summaries|letter|letters)\b/iu,
  /\bon behalf of (?:my|our|the) (?:clinic|practice|hospital|health plan)\b/iu,
  /\bprior auth(?:orization)?s? for (?:my|a|this|our) patient\b/iu,
];

const workInboxTerms: readonly RegExp[] = [
  /\b(?:my|our) (?:work|clinic|hospital|practice|office) (?:inbox|email|mailbox)\b[^.!?\n]*\b(?:patient|patients|clinic|hospital|health|medical|chart|charts)\b/iu,
  /\b(?:clinic|hospital|practice|health plan|medical office)(?:'s)? (?:inbox|email|mailbox)\b/iu,
  /\bconnect (?:my|our|the) (?:clinic|hospital|practice|health plan)\b/iu,
];

/** A sign this is being used for work on patients. A closed code, and never what they said. */
export function readProfessionalSignal(
  text: string
): ProfessionalSignal | undefined {
  const words = text.normalize("NFKC").replaceAll(/[‘’`]/gu, "'");
  if (workInboxTerms.some((pattern) => pattern.test(words))) {
    return "work_inbox";
  }
  return clinicianTerms.some((pattern) => pattern.test(words))
    ? "clinician"
    : undefined;
}
