/**
 * A chain's plan's words as the model sent them (the cold check on batch 7b's fixes, R2): framed
 * as the model's own where `plan_errand`'s and `errand_update`'s call is read, which alone call
 * this (`framedRelays`), on the plan their input holds. The chain keeps them by their pieces, and
 * its legs and its reminders are worded from those alone; a plan built in code is handed none.
 */
import { hostOfAddress } from "@core/browser/domains";
import { framedFromModel } from "@core/control-plane/registry/framed";
import type { FramedWords } from "@core/control-plane/registry/framed";
import type { ChainPlan, ChainPlanWords } from "@core/errands/plan";

/**
 * The plan's name, and each step's name and what its leg is told, its reminder says or its draft
 * says, as the model's words, word for word as the plan its call sent holds them: a job's
 * assignment, an act's words (a reminder's), a make's brief (a draft's), a checkout's or a fare's
 * page, and nothing more of any step, as `wordsAreThePlans` holds them.
 */
export function modelPlanWords(
  plan: ChainPlan
): ChainPlanWords<FramedWords<"model">> {
  return {
    label: framedFromModel(plan.label),
    steps: plan.steps.map((step) => {
      // The page a checkout or a fare opens where what it reads finds none of its own, as
      // `plannedPageOf` reads the plan: its own address, or the page its watch watches, and the
      // site it names, or that page's host.
      const opens =
        step.kind === "act" &&
        (step.action === "checkout" || step.action === "flight");
      const source =
        opens && step.from !== undefined
          ? plan.steps[step.from - 1]
          : undefined;
      const watched =
        source?.kind === "watch" &&
        (source.target.kind === "price" ||
          source.target.kind === "slot" ||
          source.target.kind === "page")
          ? source.target.url
          : undefined;
      const address = opens ? (step.url ?? watched) : undefined;
      const site =
        address === undefined
          ? undefined
          : ((step.kind === "act" ? step.site : undefined) ??
            hostOfAddress(address));
      return {
        label: framedFromModel(step.label),
        told:
          step.kind === "job"
            ? framedFromModel(step.assignment)
            : step.kind === "act" && step.text !== undefined
              ? framedFromModel(step.text)
              : // What a draft says, which the draft's offer hands the turn that writes it.
                step.kind === "make" && step.brief !== undefined
                ? framedFromModel(step.brief)
                : undefined,
        address: address === undefined ? undefined : framedFromModel(address),
        site: site === undefined ? undefined : framedFromModel(site),
      };
    }),
  };
}
