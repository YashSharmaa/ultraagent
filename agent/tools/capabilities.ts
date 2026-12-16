/**
 * "What can you do?", answered from what this market really serves: grouped by what is done on
 * its own, what is asked about first, what needs them to connect something, and what is not in
 * their country yet, with the demo of a few things to do for them now that need nothing connected
 * (scenario 55, acceptance round 2, step S2: do, don't tell). Where they asked to be shown, the
 * model does the demo's steps at once; otherwise it offers to. Its words are the registry's
 * (`tool/what-i-can-do`, `note/demo.*`). A kill reaches it as it reaches the tools, because both
 * come from the same place.
 */
import { defineDynamic } from "eve/tools";
import { z } from "zod";
import { ageModeNow } from "@core/compliance/blocks";
import {
  capabilityGuide,
  demoPlan,
  demoSteps,
  readAbilities,
} from "@core/turn/abilities";
import { spokenReplyRefusal } from "@core/media/spoken-replies";
import { personZone } from "@core/turn/timezone/person";
import { db } from "@db";
import { zoneFactsOf } from "@db/services/messaging";
import { marketNow, planeNow } from "@agent/lib/commerce/buyer";
import { agentAppsLine } from "@agent/lib/mcp/served";
import { turnAttributes } from "@agent/lib/messaging/attributes";
import { demoPlaceOf } from "@agent/lib/messaging/guide";
import { logFailure } from "@agent/lib/messaging/trace";
import { turnPrompts } from "@agent/lib/registry/turn";
import { resolveModeTools } from "@agent/lib/turn-tools";
import { turnStack } from "@agent/lib/turn-stack";
import { registeredTool } from "@agent/lib/tools/define";

export const whatICanDo = registeredTool("tool/what-i-can-do", {
  inputSchema: z.object({}),
  async execute(_input, context) {
    const { stack, ctl, routing } = await turnStack(context);
    const control = ctl(context.abortSignal);
    const market = marketNow(routing.market);
    const plane = planeNow();
    const turn = turnAttributes(context.session.auth);
    // The turn's own view of the registry, which the demo and the apps line are worded from, or
    // none where it cannot be read: the guide still answers, and nothing is made up in its place.
    const prompts = await turnPrompts({
      turnKey: turn?.turnKey,
      market: routing.market,
    }).catch((cause: unknown) => {
      logFailure("demo", cause);
      return undefined;
    });
    // Their own AI apps' errands, with the address and the steps, where the gate serves our MCP
    // server to them (SXS2-C2-13). No turn of a person's, no line.
    const appsLine =
      turn === undefined || prompts === undefined
        ? undefined
        : await agentAppsLine(prompts, turn);
    const [abilities, forecast, facts] = await Promise.all([
      readAbilities({
        available: (port) => stack.available(port, control),
        offered: (tool) =>
          stack
            .authorize({ tool, effectClass: "reversible" }, control)
            // A rule that would ask first refuses the tool at the gate, so it is not offered (AF5).
            .then(({ outcome }) => outcome === "allow"),
        features: market?.features ?? {},
        // Where someone's age is not yet established, memory waits for it, so it is not offered.
        personalMemory:
          market !== undefined && ageModeNow(market, Date.now()) === "full",
        // Spoken replies go only where the market stands at internal now (VR2), as the guide says.
        spokenReplies:
          market !== undefined &&
          plane !== undefined &&
          spokenReplyRefusal(
            { plane, now: Date.now() },
            routing.market,
            market
          ) === undefined,
        agentApps: appsLine !== undefined,
      }),
      // The demo's weather comes from our forecast source where it serves here (S2).
      stack.available("weather", control).catch(() => false),
      turn === undefined
        ? Promise.resolve(undefined)
        : zoneFactsOf(db, turn.conversationId).catch(() => undefined),
    ]);
    // The demo in the registry's words, or none where the registry cannot be read: the guide
    // still answers, and nothing is made up in its place.
    const demo = await Promise.resolve()
      .then(() =>
        plane === undefined || prompts === undefined
          ? undefined
          : demoPlan(
              prompts,
              demoSteps(abilities, forecast),
              demoPlaceOf(
                plane,
                routing.market,
                facts === undefined
                  ? { basis: "unknown" }
                  : personZone(facts, Date.now())
              )
            )
      )
      .catch((cause: unknown) => {
        logFailure("demo", cause);
        return undefined;
      });
    return {
      note: "From what is switched on for them right now. Never offer anything that is not listed.",
      ...capabilityGuide(abilities),
      demo,
      agent_apps: appsLine,
    };
  },
});

export default defineDynamic((context) =>
  resolveModeTools(context, { interactive: { what_i_can_do: whatICanDo } })
);
