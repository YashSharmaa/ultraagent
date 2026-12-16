import { defineDynamic } from "eve/instructions";
import { inGroupChat } from "@agent/lib/messaging/attributes";
import {
  instructionsOf,
  sessionPrompts,
} from "@agent/lib/registry/definitions";

// Only a group turn hears this, and the room's words in it are data (decisions GR2 and GR4). The
// words are the turn's view of the registry (`instruction/group`).
export default defineDynamic(async (context) =>
  inGroupChat(context.session.auth)
    ? instructionsOf((await sessionPrompts(context)).text("instruction/group"))
    : null
);
