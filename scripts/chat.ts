/**
 * `pnpm chat`: a phone in your terminal. Type messages, and see what a person would
 * see, when they would see it, with the server's stage times after each turn.
 *
 *   /phone +4915112345678   act as someone with this verified number
 *   /new                    start a new conversation as a new person
 *   /quit                   leave
 */
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import {
  stageSummary,
  SimulatorClient,
  turnKeyOf,
} from "./simulator/client.ts";
import type { ClientEvent } from "./simulator/client.ts";
import { processEnvironment } from "../shared/environment/process.ts";

function argument(name: string) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? undefined : process.argv[index + 1];
}

/** `pnpm dev` serves webhooks on the Next port and forwards them to the agent server. */
function serverUrl() {
  return argument("url") ?? "http://localhost:3000";
}

const environment = processEnvironment();
const secret = environment.SIMULATOR_WEBHOOK_SECRET ?? "local-simulator-secret";
const client = new SimulatorClient({ baseUrl: serverUrl(), secret });
await client.start();

let conversationId = randomUUID();
let senderId = `chat-${randomUUID()}`;
let verifiedPhone = argument("phone");
let lastSentAt = Date.now();
let seen = 0;
const reportedTurns = new Set<string>();

function describe(event: ClientEvent) {
  const offset = `+${String(event.receivedAt - lastSentAt)}ms`;
  switch (event.type) {
    case "typing":
      return event.state === "on" ? `  ${offset} typing...` : undefined;
    case "reaction":
      return `  ${offset} reacted ${event.emoji ?? ""}`;
    case "bubble":
      return `  ${offset} ${event.text ?? ""}`;
    default:
      return undefined;
  }
}

async function report(turnKey: string) {
  if (reportedTurns.has(turnKey)) return;
  // Give the turn a moment to settle, so its last stages are in.
  await new Promise((resolve) => {
    setTimeout(resolve, 400);
  });
  const trace = await client.readTurn(turnKey);
  if (!trace) return;
  reportedTurns.add(turnKey);
  const stages = stageSummary(trace);
  const parts = [
    `typing ${String(stages.typing ?? "-")}`,
    `triage ${String(stages.triage ?? "-")} (${trace.tags.triage ?? "-"}, ${trace.tags.route ?? "-"})`,
    `reaction ${String(stages.reaction ?? "-")}`,
    `model first text ${String(stages.modelFirstText ?? "-")}`,
    `delivered ${String(stages.delivered ?? "-")}`,
    `eve to model ${String(stages.sendToEveFirstRequest ?? "-")}`,
  ];
  console.log(`  timings, ms from webhook: ${parts.join(" | ")}`);
}

function drain() {
  while (seen < client.events.length) {
    const event = client.events[seen];
    seen += 1;
    if (!event) continue;
    const line = describe(event);
    if (line) console.log(line);
    if (event.type === "bubble") {
      const turnKey = turnKeyOf(event);
      if (turnKey?.startsWith("turn-")) void report(turnKey);
    }
  }
}
const pump = setInterval(drain, 25);

const input = createInterface({
  input: process.stdin,
  output: process.stdout,
  prompt: "you> ",
});
const showPrompt = () => {
  // Piped input closes as soon as it ends, and a closed reader cannot prompt.
  if (process.stdin.isTTY) input.prompt();
};
showPrompt();
for await (const line of input) {
  const text = line.trim();
  if (text === "/quit") break;
  if (text === "/new") {
    conversationId = randomUUID();
    senderId = `chat-${randomUUID()}`;
    verifiedPhone = undefined;
    console.log("  new conversation");
  } else if (text.startsWith("/phone ")) {
    verifiedPhone = text.slice(7).trim();
    conversationId = randomUUID();
    senderId = `chat-${randomUUID()}`;
    console.log(`  now messaging as ${verifiedPhone}`);
  } else if (text) {
    lastSentAt = Date.now();
    const sent = await client.send({
      conversationId,
      senderId,
      text,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      verifiedPhone,
    });
    if (sent.status >= 400) {
      console.log(
        sent.status === 404
          ? "  the simulator is shut here, as it should be in production"
          : `  the server answered ${String(sent.status)}`
      );
    }
  }
  showPrompt();
}

// Piped input ends straight away, and the answers are still on their way.
await new Promise((resolve) => {
  setTimeout(resolve, Number(argument("linger") ?? 0));
});
drain();
clearInterval(pump);
await client.close();
