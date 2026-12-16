/**
 * Door 1's one wrapper for defining a tool (the screen-coverage design, 3.3; decision AGB-MRG-1):
 * `defineTool` from `eve/tools` reaches a tool file only through here, as the outside-text lint
 * holds (`no-raw-outside-text`, SCV3). Today it hands its names on unchanged: a tool of the agent
 * protocols round still screens what it reads itself (AGB-p4-p5-8). The screen-coverage round
 * adds the walk over an `outside` tool's output here, and every tool defined through it gets it.
 *
 * The registry's `registeredTool` (batch 4a, PRG50) is handed on here too, so a tool that already
 * came through this door takes its words from its seed and stays on the door (decision PRG102):
 * it is eve's `defineTool` but for the description. Since the safety round (SAF26), a tool whose
 * row says `reads: "outside"` and whose call noted no read of its own has its output screened and
 * the turn marked there (`readingOutside`), so every tool through this door gets it. Since registry
 * batch 4b's first part moved the last tools defined here on eve's `defineTool` (`agent_apps.ts`,
 * `agent_peers.ts`; PRG137), the door hands on `registeredTool` alone: a tool's words come from
 * its seed.
 */
export { defineDynamic } from "eve/tools";
export { registeredTool } from "@agent/lib/registry/define";
