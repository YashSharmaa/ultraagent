/**
 * A lead's words for a test, built from the copy schema's own defaults (decision CNX11): every
 * key `LeadWords` has, so a test that words a few lines its own way still runs every line the lead
 * can say. Tests built these by hand and left out `pickCondition` and `pickNoCall`, so no test ran
 * the pick's condition or the no-call line (DDD5, DDD6). `Required` makes a key added to
 * `LeadWords` a type error here until it is worded.
 */
import { taskCopySchema } from "@core/control-plane/types";
import type { LeadWords } from "@core/orchestration/pick";

const copy = taskCopySchema.parse({});

const defaults: Required<LeadWords> = {
  pickLead: copy.pickLead,
  pickDoubt: copy.pickDoubt,
  pickUnsettled: copy.pickUnsettled,
  pickCondition: copy.pickCondition,
  pickNoCall: copy.pickNoCall,
  pickDerived: copy.pickDerived,
  pickUnread: copy.pickUnread,
  pickUnsettledNext: copy.pickUnsettledNext,
  partNotFound: copy.partNotFound,
  partDoubt: copy.partDoubt,
  partAdvice: copy.partAdvice,
  rankingLead: copy.rankingLead,
  rankingItem: copy.rankingItem,
  rankingItemDoubt: copy.rankingItemDoubt,
  rankingRow: copy.rankingRow,
  rankingSkip: copy.rankingSkip,
  rankingSkipDoubt: copy.rankingSkipDoubt,
  caveatLine: copy.caveatLine,
  planLead: copy.planLead,
  planSteps: copy.planSteps,
  planStep: copy.planStep,
  adviceLead: copy.adviceLead,
};

/** Every lead line's words: the schema's defaults, with the test's own wording over them. */
export function leadWordsFor(
  own: Partial<LeadWords> = {}
): Required<LeadWords> {
  return { ...defaults, ...own };
}
