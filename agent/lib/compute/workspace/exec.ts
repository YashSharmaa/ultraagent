/**
 * One command on a machine through the compute port, gathered: what our own plumbing runs there
 * (a look at long jobs, a resume, a search, the Python session's client), never a model's command
 * with our name on it. Each stream is kept to its last bytes, so a chatty command costs nothing.
 */
import type { Ctl } from "@core/ports/common";
import type { ComputePort } from "@core/ports/compute";
import { machineWorkspace } from "@core/ports/compute";

const keepBytes = 256 * 1024;

async function gather(stream: AsyncIterable<Uint8Array>, limit: number) {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of stream) {
    parts.push(part);
    size += part.byteLength;
    // Keep the end: what a script prints last is what it answers with.
    while (size > limit && parts.length > 1) {
      size -= parts.shift()?.byteLength ?? 0;
    }
  }
  const joined = Buffer.concat(parts);
  return joined.byteLength > limit
    ? joined.subarray(joined.byteLength - limit)
    : joined;
}

export interface Ran {
  readonly exitCode: number;
  readonly outcome: string;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
}

/** Runs one script in the workspace, to its end or its timeout, and reads both streams' ends. */
export async function runInMachine(
  compute: Pick<ComputePort, "exec">,
  machine: string,
  command: string,
  ctl: Ctl,
  options: {
    readonly stdin?: Uint8Array<ArrayBuffer> | undefined;
    readonly timeoutMs?: number | undefined;
    readonly env?: Readonly<Record<string, string>> | undefined;
    readonly keepBytes?: number | undefined;
  } = {}
): Promise<Ran> {
  const running = await compute.exec(
    machine,
    {
      command,
      workingDirectory: machineWorkspace,
      env: options.env ?? {},
      timeoutMs: options.timeoutMs,
      stdin: options.stdin,
    },
    ctl
  );
  const limit = options.keepBytes ?? keepBytes;
  const [stdout, stderr, result] = await Promise.all([
    gather(running.stdout, limit),
    gather(running.stderr, 16 * 1024),
    running.wait(),
  ]);
  return {
    exitCode: result.exitCode,
    outcome: result.outcome,
    stdout: stdout.toString("utf8"),
    stderr: stderr.toString("utf8"),
    durationMs: result.durationMs,
  };
}

/** A value as one shell word. */
export function shellWord(value: string) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}
