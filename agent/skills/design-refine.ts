import { registeredSkill } from "@agent/lib/registry/definitions";

// Its description and content from their seeds as deployed (registry batch 3).
export default registeredSkill(
  "skill/design-refine",
  "skill/design-refine.description",
  {
    deferred: true,
  }
);
