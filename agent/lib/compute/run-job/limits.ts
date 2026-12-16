/**
 * How long `run_job` runs and how often it looks. Plain values, because the workflow's body reads
 * them between its durable sleeps, and its bundle may hold nothing that reaches a Node.js API.
 */
export const runJobLimits = {
  /**
   * Kept back from the job's deadline, for the agent to write up what came of it. The job's own
   * deadline is the only ceiling: the watch keeps its card moving and its project saved while it
   * runs (HX165), so no shorter one of its own is needed.
   */
  wrapUpMs: 90_000,
  outTailBytes: 4000,
  errTailBytes: 1200,
  /**
   * Looks: every 10 s for the first minute, then every 20 s. Each look notes the job's progress,
   * and a code worker with none for 30 s is swept as dead, so no wait between looks is longer.
   */
  firstLooksMs: 10_000,
  laterLooksMs: 20_000,
  slowLooksMs: 20_000,
} as const;
