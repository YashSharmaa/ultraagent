import { registeredInstructions } from "@agent/lib/registry/definitions";

// The root's standing safety rules, on every call of every mode, before the `instructions/` folder:
// the seed as deployed (`config/prompts/instruction/root.md`), safety class, so no row rewords it.
export default registeredInstructions("instruction/root");
