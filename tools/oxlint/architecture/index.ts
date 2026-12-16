import { definePlugin } from "@oxlint/plugins";

import { noAmbientEnvironmentRule } from "./rules/no-ambient-environment.ts";
import { noDerivedBriefRule } from "./rules/no-derived-brief.ts";
import { noForbiddenLayerImportsRule } from "./rules/no-forbidden-layer-imports.ts";
import { noModuleMutableStateRule } from "./rules/no-module-mutable-state.ts";
import { noRawOutsideTextRule } from "./rules/no-raw-outside-text.ts";
import { noRuntimeReachRule } from "./rules/no-runtime-reach.ts";

const plugin = definePlugin({
  meta: {
    name: "local-architecture",
  },
  rules: {
    "no-ambient-environment": noAmbientEnvironmentRule,
    "no-derived-brief": noDerivedBriefRule,
    "no-forbidden-layer-imports": noForbiddenLayerImportsRule,
    "no-module-mutable-state": noModuleMutableStateRule,
    "no-raw-outside-text": noRawOutsideTextRule,
    "no-runtime-reach": noRuntimeReachRule,
  },
});

export default plugin;
