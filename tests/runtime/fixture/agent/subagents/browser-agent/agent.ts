import { defineAgent } from "eve";
import type { EveModelWords } from "eve/channels";
import { z } from "zod";
import { fixtureModel } from "../../lib/model";

export default defineAgent({
  // A runtime fixture's own words, no model's in production: eve takes a description only as the
  // registry door's brand (registry batch 7b, PRG230), the same string at run time, so the fixture
  // stands in for the door here and checks nothing.
  description: z
    .custom<EveModelWords>()
    .parse("Deterministic lifecycle fixture"),
  tool: false,
  defaultTools: false,
  model: fixtureModel(true),
});
