/**
 * What `pnpm dev:telegram` decides for itself, apart from starting things. Nothing here
 * widens who gets in: status `internal` serves the people a deployment lists and nobody else.
 */
import { z } from "zod";
import { localRunHost } from "@config/settings";
import type { ControlPlane } from "@core/control-plane/types";

/**
 * Its own folder, unless it is told otherwise. `pnpm test:e2e-sim` runs this on a cluster of its
 * own, in a folder that goes when it does, and must not start or reach a phone test's database.
 */
export function postgresDirectoryFor(
  environment: Readonly<Record<string, string | undefined>>,
  localDirectory: string
) {
  return environment.LOCAL_PG_DIR ?? `${localDirectory}/pg`;
}

/**
 * The server's environment from this run's caller. A lane's `OPERATOR_LINES_OFF` (DLN3) stays only
 * on a harness's run, which always names a state folder of its own (`LOCAL_STATE_DIR`, as
 * `pnpm test:e2e-sim` does). A developer's own run, in the shared folder, drops one a shell left
 * set: its listed people are its operators, and the switch would otherwise silence every digest,
 * page and incident line to them, since this is not production (decision DY1).
 */
export function serverEnvironmentFrom(
  caller: Readonly<Record<string, string | undefined>>
) {
  const harnessRun = (caller.LOCAL_STATE_DIR?.trim() ?? "") !== "";
  if (harnessRun) return { ...caller };
  const { OPERATOR_LINES_OFF: _laneOnly, ...rest } = caller;
  return rest;
}

/**
 * Each market a person could soon be invited to on Telegram, at status `internal`, with a
 * folder on this machine to keep a photo in on its way to a model. Nothing starts above
 * `waitlist`, so that is every market whose next step is `beta`, and each sub-national key of
 * one, so a number keeps working here whichever area code it has, and every market the file
 * itself opens to invited testers by giving it a cap (`beta.inviteCap`, which only the file may
 * raise, G4): `et` (ETP1) and the closed beta's market of places alone (CBA5). A stored
 * override can only tighten, so this is the env's job, and production would refuse the folder.
 */
export function localOverrides(plane: Pick<ControlPlane, "markets">) {
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(plane.markets)
        .filter(([, market]) => {
          const country = market.subdivision
            ? plane.markets[market.subdivision.of]
            : market;
          return (
            (country?.target === "beta" || (market.beta.inviteCap ?? 0) > 0) &&
            market.channels.telegram?.enabled === true
          );
        })
        .flatMap(([id]): [string, unknown][] => [
          [`markets.${id}.status`, "internal"],
          [`markets.${id}.overrides.blob`, ["local-fs"]],
        ])
        // Where this run's data rests, for the record's words alone (PT3).
        .concat([["host", localRunHost]])
    )
  );
}

/**
 * The overrides this run hands its server: the caller's own where it sets
 * CONTROL_PLANE_OVERRIDES, else `localOverrides`. Either way the run states where its data
 * rests (`host`, PT3), unless the caller's own already says, so a caller's overrides no longer
 * leave the record naming the hosted cell's place. Only `host` is added, which nothing that
 * decides reads; what cannot be read as an object is passed on as it was, for the server to
 * refuse and report as before.
 */
export function overridesForRun(
  callerOverrides: string | undefined,
  plane: Pick<ControlPlane, "markets">
) {
  if (callerOverrides === undefined) return localOverrides(plane);
  let parsed: unknown;
  try {
    parsed = JSON.parse(callerOverrides);
  } catch {
    return callerOverrides;
  }
  const entries = z.record(z.string(), z.unknown()).safeParse(parsed);
  if (!entries.success || Array.isArray(parsed)) return callerOverrides;
  const statesHost = Object.keys(entries.data).some(
    (path) => path === "host" || path.startsWith("host.")
  );
  return statesHost
    ? callerOverrides
    : JSON.stringify({ ...entries.data, host: localRunHost });
}

/** For this terminal only. A person's id goes here, and never into a chat. */
export function unlistedSenderNotice(
  id: string,
  listed: ReadonlySet<string>
): readonly string[] {
  const list = [...listed, id].map((entry) => `telegram:${entry}`).join(",");
  return [
    "",
    `Telegram user ${id} wrote, and is not on INTERNAL_SUBJECTS, so no model will hear them. If that is you, export this in your shell (.env.local does not set it), then press Ctrl-C and run pnpm dev:telegram again:`,
    `  export INTERNAL_SUBJECTS=${list}`,
    "",
  ];
}

/**
 * Each bot wiring name the shared file held and this run dropped, while nothing else set it: the
 * wiring is read from the shell (or a bot worktree's own file) alone (FCV6), so a fresh clone that
 * put it in `.env.local` would otherwise see nothing happen (cold audit 160). Names only, never a
 * value.
 */
export function wiringNotices(
  given: Readonly<Record<string, string | undefined>>,
  dropped: readonly string[]
) {
  return dropped
    .filter((name) => !given[name]?.trim())
    .map(
      (name) =>
        `${name} is in .env.local, which never sets it: export it in your shell instead.`
    );
}

/** What a run leaves behind it for the next one, in case it never gets to clean up. */
const runRecordSchema = z.object({
  serverPid: z.number().int().positive(),
  startedPostgres: z.boolean(),
  /** The web app beside the agent, where one ran (decision RH4). */
  webPid: z.number().int().positive().optional(),
  /** The run itself, the poller, so a later start can tell a live run from one left behind. */
  pollerPid: z.number().int().positive().optional(),
});

export type RunRecord = z.infer<typeof runRecordSchema>;

/** The record, if there is one a person has not edited into something else. */
export function parseRunRecord(text: string | undefined) {
  if (text === undefined) return undefined;
  try {
    return runRecordSchema.safeParse(JSON.parse(text)).data;
  } catch {
    return undefined;
  }
}

/**
 * The run a record names while it is still polling, and not this one: a later start on the same
 * state folder must stop nothing of it (cold audit 154). Undefined when the record is this run's
 * own, names no poller, or its poller is gone, so what it left can be cleared.
 */
export function liveRunOf(
  record: RunRecord | undefined,
  isRunning: (pid: number) => boolean,
  self: number
) {
  const poller = record?.pollerPid;
  if (poller === undefined || poller === self) return undefined;
  return isRunning(poller) ? poller : undefined;
}

/**
 * Only the server a run started, by what it is running. A process id comes round again,
 * so one in a file says nothing about whose it is by now.
 */
export function isOurServer(commandLine: string | undefined) {
  return commandLine?.includes(".output/server/index.mjs") === true;
}

/** Whether a process is the web app `pnpm dev:telegram --web` runs beside the agent. */
export function isOurWebApp(commandLine: string | undefined) {
  return commandLine?.includes("next start -H 127.0.0.1") === true;
}
