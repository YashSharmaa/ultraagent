import { registeredSkill } from "@agent/lib/registry/definitions";

// Its description and content from their seeds as deployed (registry batch 3).
export default registeredSkill(
  "skill/design-charts",
  "skill/design-charts.description",
  {
    deferred: true,
  }
);
