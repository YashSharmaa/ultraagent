/**
 * Attestations for the tests: the account settings a made-up operator recorded after checking a
 * made-up account, one for each attestation an adapter declares. The shipped control plane holds
 * none, since every deployment attests its own accounts (`config/control-plane.ts`), so a raised
 * market there denies every adapter that rests on one. `tests/setup-env.ts` lays these over the
 * file's for every test, so the tests check the same behaviour as a deployment that attested its
 * own; a test of the gate itself still takes one away (`withoutAttestation`) or reads the shipped
 * file (`vi.importActual`).
 *
 * An attestation lapses 90 days after its day, so a row's day follows the clock the test runs on
 * (`Date.now()`, a faked clock included), read each time the row is read: the day it was written
 * for while that is inside its 90 days, and two days before the clock once it is not, so the suite
 * never fails by the calendar. A test file whose moments are fixed in November and December 2026,
 * and which hands that moment to the policy itself, keeps the days the rows were written for
 * (`keepAttestationDaysAsWritten`).
 */
const by = "A made-up operator, for the tests";

const dayMs = 24 * 60 * 60 * 1000;

/** Whether this test file keeps the days the rows were written for, whatever the clock. */
let asWritten = false;

/**
 * For a test file whose moments are fixed in November and December 2026 and handed to the policy
 * as its `now`: the rows keep the days they were written for, which those moments were chosen
 * around. Call it once at the top of the file, after its imports.
 */
export function keepAttestationDaysAsWritten() {
  asWritten = true;
}

/** The day an attestation made two days before the moment is dated, as the control plane writes it. */
function madeUpAttestationDay(moment: number) {
  return new Date(moment - 2 * dayMs).toISOString().slice(0, 10);
}

/** A row's day on the clock the test runs on: as written while inside its 90 days, else recent. */
function dayOn(written: string) {
  if (asWritten) return written;
  const now = Date.now();
  const lapsesAt = Date.parse(`${written}T23:59:59.999Z`) + 90 * dayMs;
  return now < lapsesAt - dayMs ? written : madeUpAttestationDay(now);
}

/** A made-up row whose day follows the clock (`dayOn`). */
function row(checked: string, value: string, written: string) {
  return {
    checked,
    value,
    by,
    get at() {
      return dayOn(written);
    },
  };
}

export const madeUpAttestations = {
  "openai-org-data-sharing": row(
    'OpenAI organization data controls: "Share inputs and outputs with OpenAI", for all projects',
    "Disabled",
    "2026-11-04"
  ),
  "openrouter-zdr-only": row(
    "OpenRouter settings, Privacy: zero data retention on for every model group, Safety Retention set to ZDR only",
    "ZDR only, everywhere",
    "2026-11-13"
  ),
  "openrouter-no-training": row(
    "OpenRouter settings, Privacy: endpoints that train on request data or publish prompts, and the data discount",
    "Off",
    "2026-11-13"
  ),
  "elevenlabs-data-use-opt-out": row(
    'ElevenLabs account, Terms and Privacy, "Data use": opted out of using inputs and outputs to research and develop models',
    "Opted out",
    "2026-11-17"
  ),
  "elevenlabs-history-cleared": row(
    "ElevenLabs account: history of generated speech and transcripts is deleted on a schedule",
    "Deleted daily",
    "2026-11-17"
  ),
  "elevenlabs-sound-kept-accepted": row(
    "Made sound and music stay at ElevenLabs until cleared by hand",
    "Accepted, cleared by hand",
    "2026-11-17"
  ),
  "openrouter-no-logging": row(
    "OpenRouter settings, Observability: Private Input & Output Logging off, and no trace destinations",
    "Off",
    "2026-11-17"
  ),
} as const;
