/**
 * A code job's machine, faked at eve's sandbox seam: a disk in memory, rooted at `/workspace` as
 * the real one is, and a shell that runs nothing but answers what a test says. For tools that
 * move files in and out of a machine, whose machine is a runner the founders have yet to stand up.
 * Every command a tool sent is kept, so a test can read what would have run.
 */
import { posix } from "node:path";
import type { RuntimeSandboxSession, SandboxCommandResult } from "eve/sandbox";
import type { ToolContext } from "eve/tools";

export type FakeShell = (command: string) => SandboxCommandResult;

const noShell: FakeShell = () => ({
  exitCode: 127,
  stdout: "",
  stderr: "This fake machine runs no command.",
});

function resolvePath(path: string) {
  return posix.normalize(path.startsWith("/") ? path : `/workspace/${path}`);
}

export function fakeMachine(shell: FakeShell = noShell) {
  const files = new Map<string, Uint8Array>();
  const commands: string[] = [];
  const sandbox: RuntimeSandboxSession = {
    resolvePath,
    run: ({ command }) => {
      commands.push(command);
      return Promise.resolve(shell(command));
    },
    spawn: () =>
      Promise.reject(new Error("This fake machine starts no process.")),
    readFile: ({ path }) => {
      const bytes = files.get(resolvePath(path));
      return Promise.resolve(
        bytes === undefined
          ? null
          : new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(bytes);
                controller.close();
              },
            })
      );
    },
    readBinaryFile: ({ path }) =>
      Promise.resolve(files.get(resolvePath(path)) ?? null),
    readTextFile: ({ path }) => {
      const bytes = files.get(resolvePath(path));
      return Promise.resolve(
        bytes === undefined ? null : new TextDecoder().decode(bytes)
      );
    },
    async writeFile({ path, content }) {
      // A real machine has each part on its disk as it arrives, so a failed stream leaves some.
      const chunks: Uint8Array[] = [];
      const reader = content.getReader();
      /* oxlint-disable eslint/no-await-in-loop -- A stream is written in order. */
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        files.set(resolvePath(path), new Uint8Array(Buffer.concat(chunks)));
      }
      /* oxlint-enable eslint/no-await-in-loop */
      files.set(resolvePath(path), new Uint8Array(Buffer.concat(chunks)));
    },
    writeBinaryFile: ({ path, content }) => {
      files.set(resolvePath(path), content);
      return Promise.resolve();
    },
    writeTextFile: ({ path, content }) => {
      files.set(resolvePath(path), new TextEncoder().encode(content));
      return Promise.resolve();
    },
    writeFiles: ({ files: written }) => {
      for (const file of written)
        files.set(resolvePath(file.path), file.content);
      return Promise.resolve();
    },
    removePath: ({ path }) => {
      files.delete(resolvePath(path));
      return Promise.resolve();
    },
    delete: () => Promise.resolve(),
    stop: () => Promise.resolve(),
  };
  return { files, commands, sandbox };
}

/** A file on the fake disk, as text. */
export function textOn(machine: ReturnType<typeof fakeMachine>, path: string) {
  const bytes = machine.files.get(resolvePath(path));
  return bytes === undefined ? undefined : new TextDecoder().decode(bytes);
}

/** A tool's context whose sandbox is this machine. */
export function onMachine<T extends Pick<ToolContext, "getSandbox">>(
  context: T,
  machine: ReturnType<typeof fakeMachine>
): T {
  // SAFETY: every overload of `getSandbox` resolves to the session's one sandbox, which here is
  // the fake machine; no tool under test passes an environment of its own.
  const getSandbox = (() =>
    Promise.resolve(machine.sandbox)) as ToolContext["getSandbox"];
  return { ...context, getSandbox };
}
