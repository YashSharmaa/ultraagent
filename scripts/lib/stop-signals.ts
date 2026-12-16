/**
 * One Ctrl-C reaches a script more than once. The terminal sends it to every process in the
 * foreground job, pnpm's runner then sends its own SIGINT to the script it started
 * (`procInterrupt` in its runner), and `tsx` passes one on again when the script has not said
 * within 30ms that it heard it. So a signal within `repeatedSignalMs` of the first is the same
 * press, and only one after that means "stop now". `pnpm dev:telegram` and `pnpm telegram:poll`
 * both stop by this rule.
 */

export const repeatedSignalMs = 1000;

/**
 * Calls `first` on the first of these signals and `again` on each one a later press sends.
 * Not `once`: a signal with no listener left ends the process on the spot, in the middle of
 * whatever it was doing.
 */
export function onStopSignals(
  signals: readonly NodeJS.Signals[],
  handlers: { readonly first: () => void; readonly again: () => void }
): void {
  let firstAt: number | undefined;
  for (const signal of signals) {
    process.on(signal, () => {
      if (firstAt === undefined) {
        firstAt = Date.now();
        handlers.first();
      } else if (Date.now() - firstAt >= repeatedSignalMs) {
        handlers.again();
      }
    });
  }
}
