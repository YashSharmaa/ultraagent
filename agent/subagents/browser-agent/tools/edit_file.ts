import { disableTool } from "eve/tools";

/**
 * Eve 1.0.0-rc.4 gives every agent `edit_file`. A dynamic subagent cannot say `defaultTools: false`
 * (eve refuses it at run time), so it is switched off here, as the worker's other defaults are
 * (decision HX13).
 */
export default disableTool();
