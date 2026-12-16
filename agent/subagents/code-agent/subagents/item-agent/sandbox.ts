import { defineParentSandbox } from "eve/sandbox";

/** The code agent's own machine, shared: a fan-out never claims a machine per item (SR16). */
export default defineParentSandbox();
