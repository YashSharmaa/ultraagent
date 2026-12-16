/**
 * One confirmation per request (decision WV7). A model often writes a line on its way to a tool,
 * "theek hai, subah 9 aur shaam 6 yaad dilaunga", and then the answer once the tool is back,
 * "Meera wale dono reminders set hain": two confirmations of one thing, in an acceptance run
 * of 2026-11-08. So a status line waits to see what follows it. Before a quick tool that only
 * writes something down, such as a reminder, it waits for the answer, and the answer says it
 * instead. Before anything else, such as research or a browser, it goes at once, as before.
 *
 * Process memory, per turn, as `runningTurns` is: a status line is a courtesy, and a replica that
 * never sees the tool start says it after a short wait, exactly as it would have.
 */

/** Tools quick enough that the answer after them is the confirmation. */
const quickTools =
  /^(?:schedules-(?:create|update|answer)|set_time_zone|voice_replies|time_at|[\w-]+__(?:save|correct|remove|forget)_memory|personal_info__update)$/u;

/** With no tool seen in this long, the line goes as it would have. */
const toolWaitMs = 800;
/** After a quick tool, how long the answer has to come before the line goes after all. */
const answerWaitMs = 8000;

type Decision = "say" | "drop";

interface Held {
  readonly decide: (decision: Decision) => void;
  timer: ReturnType<typeof setTimeout>;
}

const held = new Map<string, Held>();

function settle(turnKey: string, decision: Decision) {
  const line = held.get(turnKey);
  if (!line) return;
  clearTimeout(line.timer);
  held.delete(turnKey);
  line.decide(decision);
}

function waitFor(turnKey: string, ms: number) {
  const timer = setTimeout(() => {
    settle(turnKey, "say");
  }, ms);
  timer.unref();
  return timer;
}

/** A status line is ready. Whether it goes is known once the next thing on this turn is. */
export function holdStatusLine(turnKey: string): Promise<Decision> {
  // A newer line on the same turn says more than an older one still waiting.
  settle(turnKey, "drop");
  const { promise, resolve } = Promise.withResolvers<Decision>();
  held.set(turnKey, { decide: resolve, timer: waitFor(turnKey, toolWaitMs) });
  return promise;
}

/** A tool started on this turn. Its name, when the session's view had it. */
export function statusLineToolStarted(
  turnKey: string,
  name: string | undefined
) {
  const line = held.get(turnKey);
  if (!line) return;
  if (name === undefined || !quickTools.test(name)) {
    settle(turnKey, "say");
    return;
  }
  clearTimeout(line.timer);
  line.timer = waitFor(turnKey, answerWaitMs);
}

/** The answer is on its way, and it is the one confirmation. */
export function statusLineAnswered(turnKey: string) {
  settle(turnKey, "drop");
}

/** The turn is over with no answer: what the line said is all they will hear. */
export function statusLineTurnOver(turnKey: string) {
  settle(turnKey, "say");
}
