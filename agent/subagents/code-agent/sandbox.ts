import { defineSandbox } from "eve/sandbox";
import { MachineSandbox } from "@agent/lib/compute/machine-sandbox";
import {
  builtCodeMachineTemplate,
  codeMachineTemplate,
} from "@agent/lib/compute/template";
import { projectOfJob } from "./lib/project";

/**
 * The only file that opens a machine (decisions HX1 and HX40, AD1): this job's own Linux machine
 * on a gVisor runner in the cell, through the gated `compute` port, with no network (`deny-all`
 * is the only egress it ever asks for). It starts from the conversation's project (HX-D), and dies
 * with the job; nothing else of ours has a shell, and nothing in it holds a key of ours.
 */
export const environment = MachineSandbox.environment({
  template: builtCodeMachineTemplate,
  templateAtStart: codeMachineTemplate,
  project: projectOfJob,
});

export default defineSandbox(() => environment.open());
