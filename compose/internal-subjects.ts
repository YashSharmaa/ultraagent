/**
 * Who a deployment treats as its own operators. This fails closed in every direction:
 * a list that does not parse, a list set in production with no acknowledgement of that
 * exact list, and a hash key that is missing all leave nobody on it.
 */
import { parseInternalSubjects } from "@core/control-plane/internal-subjects";
import type { InternalSubject } from "@core/control-plane/internal-subjects";
import { subjectHash } from "@shared/identity/subject-hash";

export interface InternalSubjectsState {
  /** Compared with a subject's hash. Nothing else about a person is needed. */
  readonly hashes: ReadonlySet<string>;
  /** As configured, whether or not they count right now. */
  readonly subjects: readonly (InternalSubject & { readonly hash: string })[];
  /** Why this deployment should not start. Names of things, never an id. */
  readonly issues: readonly string[];
  /** What `INTERNAL_SUBJECTS_ACK` has to hold for this exact list in production. */
  readonly acknowledgement?: string | undefined;
}

const nobody: ReadonlySet<string> = new Set();

function readState(
  raw: string | undefined,
  given: string | undefined,
  production: boolean
): InternalSubjectsState {
  const { subjects, issues } = parseInternalSubjects(raw);
  if (issues.length > 0) return { hashes: nobody, subjects: [], issues };
  if (subjects.length === 0)
    return { hashes: nobody, subjects: [], issues: [] };

  let hashed: readonly (InternalSubject & { readonly hash: string })[];
  let acknowledgement: string;
  try {
    hashed = subjects.map(({ channel, externalId }) => ({
      channel,
      externalId,
      hash: subjectHash(channel, externalId),
    }));
    acknowledgement = subjectHash(
      "internal-subjects-in-production",
      hashed
        .map((subject) => subject.hash)
        .toSorted()
        .join(",")
    );
  } catch {
    return {
      hashes: nobody,
      subjects: [],
      issues: [
        "INTERNAL_SUBJECTS is set and no subject can be hashed, so it is ignored. Set SUBJECT_HASH_KEY.",
      ],
    };
  }
  if (production && given !== acknowledgement) {
    return {
      hashes: nobody,
      subjects: hashed,
      acknowledgement,
      issues: [
        "INTERNAL_SUBJECTS is set in production with no acknowledgement of this list, so it is ignored. `pnpm ctl internal list` prints the INTERNAL_SUBJECTS_ACK value to set.",
      ],
    };
  }
  return {
    hashes: new Set(hashed.map((subject) => subject.hash)),
    subjects: hashed,
    acknowledgement,
    issues: [],
  };
}

/** Read once per value, since this runs on every decision. */
export function internalSubjectsReader(
  readEnv: (name: string) => string | undefined,
  production: boolean
) {
  let seen: readonly [string | undefined, string | undefined] | undefined;
  let state: InternalSubjectsState = {
    hashes: nobody,
    subjects: [],
    issues: [],
  };
  return (): InternalSubjectsState => {
    const raw = readEnv("INTERNAL_SUBJECTS");
    const given = readEnv("INTERNAL_SUBJECTS_ACK");
    if (!seen || seen[0] !== raw || seen[1] !== given) {
      seen = [raw, given];
      state = readState(raw, given, production);
    }
    return state;
  };
}
