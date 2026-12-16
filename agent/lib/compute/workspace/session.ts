/**
 * A Python session per active project (decision HX168): one long-lived interpreter in the job's
 * machine that keeps its variables between calls, so "now split by month" works on the frame the
 * last call loaded instead of reading the file again. A reference coding harness's `REPL` is the
 * reference for the idea only; its defects are the checklist:
 * every cell is compiled whole, never fed to an interactive prompt, so a blank line or an open
 * block cannot cut it short; stderr and the traceback come back apart from stdout; a cell past its
 * time is interrupted inside the interpreter and the session keeps its state; and each project has
 * its own interpreter, never one shared across sessions.
 *
 * What it keeps outlives the interpreter and the machine: after each cell that ran, every variable
 * that can be pickled is written to `/workspace/.state/python/<project>/`, inside the project's
 * sealed copy, with each cell's imports and definitions. A lost interpreter, or a new machine after
 * the old one went, starts again from there (S24, R16): definitions first, then the values.
 *
 * The interpreter and its client are scripts of ours, written to the machine's scratch, where the
 * socket lives too, so neither ever enters a project copy. They run as the machine's own user with
 * the model's code, which is where that code runs anyway: nothing here is a boundary.
 */
import { createHash } from "node:crypto";
import { z } from "zod";

/** Where the interpreter's scripts and socket live: scratch, never in a copy. */
const sessionRunFolder = "/tmp/oi-py";
/** Where a project's session keeps its state: in the workspace, so in its sealed copy. */
const sessionStateFolder = "/workspace/.state/python";

export const sessionLimits = {
  /** One cell's own time, at most. */
  maxCellSeconds: 600,
  defaultCellSeconds: 120,
  /** An interpreter with nothing asked of it this long ends; its state is on disk already. */
  idleSeconds: 30 * 60,
  /** What one variable, and all of them, may take on disk. */
  maxVariableBytes: 256 * 1024 * 1024,
  maxStateBytes: 1024 * 1024 * 1024,
  /** What comes back of each stream and of the last expression's value. */
  outputChars: 24_000,
  resultChars: 8_000,
  maxCodeChars: 64_000,
} as const;

const projectPattern = /^[a-z0-9][a-z0-9-]{0,47}$/u;

export const sessionProjectSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(
    projectPattern,
    "A project's name: lower case letters, digits and dashes."
  );

const kernelSource = String.raw`
import ast, contextlib, io, json, os, pickle, signal, socket, sys, time, traceback, types

PROJECT = sys.argv[1]
STATE = os.path.join(${JSON.stringify(sessionStateFolder)}, PROJECT)
RUN = ${JSON.stringify(sessionRunFolder)}
SOCK = os.path.join(RUN, PROJECT + ".sock")
IDLE = ${String(sessionLimits.idleSeconds)}
MAX_VAR = ${String(sessionLimits.maxVariableBytes)}
MAX_ALL = ${String(sessionLimits.maxStateBytes)}
OUT = ${String(sessionLimits.outputChars)}
RESULT = ${String(sessionLimits.resultChars)}

try:
    import cloudpickle as picker
except Exception:
    picker = pickle

user = {"__name__": "__main__", "__builtins__": __builtins__}
restored = {"values": 0, "definitions": 0, "lost": []}


class CellTimeout(Exception):
    pass


def on_alarm(signum, frame):
    raise CellTimeout()


signal.signal(signal.SIGALRM, on_alarm)


def tail(text, limit):
    return text if len(text) <= limit else "..." + text[-limit:]


def definitions_of(code):
    try:
        tree = ast.parse(code)
    except SyntaxError:
        return None
    kinds = (ast.Import, ast.ImportFrom, ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)
    keep = [node for node in tree.body if isinstance(node, kinds)]
    return ast.Module(body=keep, type_ignores=[]) if keep else None


def restore():
    cells = os.path.join(STATE, "cells.jsonl")
    if os.path.exists(cells):
        with open(cells, encoding="utf-8") as handle:
            for line in handle:
                try:
                    tree = definitions_of(json.loads(line)["code"])
                except Exception:
                    continue
                if tree is None:
                    continue
                try:
                    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                        exec(compile(tree, "<restore>", "exec"), user)
                    restored["definitions"] += 1
                except Exception:
                    pass
    values = os.path.join(STATE, "values.pkl")
    if os.path.exists(values):
        try:
            with open(values, "rb") as handle:
                blobs = pickle.load(handle)
        except Exception:
            blobs = {}
        for name, data in blobs.items():
            try:
                user[name] = picker.loads(data)
                restored["values"] += 1
            except Exception:
                restored["lost"].append(name)


def save():
    saved, skipped, blobs, total = [], [], {}, 0
    for name, value in list(user.items()):
        if name.startswith("_") or isinstance(value, types.ModuleType):
            continue
        if callable(value) and getattr(value, "__module__", "") != "__main__":
            continue
        try:
            data = picker.dumps(value, protocol=5)
        except Exception:
            skipped.append(name)
            continue
        if len(data) > MAX_VAR or total + len(data) > MAX_ALL:
            skipped.append(name)
            continue
        blobs[name] = data
        total += len(data)
        saved.append(name)
    os.makedirs(STATE, exist_ok=True)
    temporary = os.path.join(STATE, "values.pkl.tmp")
    with open(temporary, "wb") as handle:
        pickle.dump(blobs, handle, protocol=5)
    os.replace(temporary, os.path.join(STATE, "values.pkl"))
    return saved, skipped


def remember(code):
    os.makedirs(STATE, exist_ok=True)
    with open(os.path.join(STATE, "cells.jsonl"), "a", encoding="utf-8") as handle:
        handle.write(json.dumps({"at": time.time(), "code": code}) + "\n")


def run(code, seconds):
    out, err = io.StringIO(), io.StringIO()
    reply = {"ok": True, "result": None, "error": None}
    started = time.time()
    try:
        tree = ast.parse(code, "<cell>", "exec")
        last = None
        if tree.body and isinstance(tree.body[-1], ast.Expr):
            last = ast.Expression(tree.body.pop().value)
        signal.alarm(max(1, int(seconds)))
        try:
            with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
                exec(compile(tree, "<cell>", "exec"), user)
                if last is not None:
                    value = eval(compile(last, "<cell>", "eval"), user)
                    if value is not None:
                        user["_"] = value
                        reply["result"] = tail(repr(value), RESULT)
        finally:
            signal.alarm(0)
    except CellTimeout:
        reply["ok"] = False
        reply["error"] = "timeout"
    except KeyboardInterrupt:
        reply["ok"] = False
        reply["error"] = "interrupted"
    except BaseException:
        reply["ok"] = False
        reply["error"] = tail(traceback.format_exc(limit=12), OUT)
    reply["stdout"] = tail(out.getvalue(), OUT)
    reply["stderr"] = tail(err.getvalue(), OUT)
    reply["seconds"] = round(time.time() - started, 3)
    if reply["ok"]:
        remember(code)
    try:
        reply["saved"], reply["not_saved"] = save()
    except Exception:
        reply["saved"], reply["not_saved"] = [], ["(the state could not be written)"]
    return reply


def receive(connection):
    parts = []
    while True:
        part = connection.recv(65536)
        if not part:
            break
        parts.append(part)
    return b"".join(parts)


def main():
    os.makedirs(RUN, exist_ok=True)
    try:
        os.unlink(SOCK)
    except FileNotFoundError:
        pass
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    server.bind(SOCK)
    os.chmod(SOCK, 0o600)
    server.listen(4)
    with open(os.path.join(RUN, PROJECT + ".pid"), "w") as handle:
        handle.write(str(os.getpid()))
    os.makedirs(os.path.join("/workspace/projects", PROJECT), exist_ok=True)
    os.chdir(os.path.join("/workspace/projects", PROJECT))
    restore()
    first = True
    server.settimeout(IDLE)
    while True:
        try:
            connection, _ = server.accept()
        except socket.timeout:
            break
        with connection:
            connection.settimeout(None)
            try:
                request = json.loads(receive(connection) or b"{}")
            except Exception:
                request = {}
            if request.get("op") == "run" and isinstance(request.get("code"), str):
                reply = run(request["code"], request.get("seconds", 120))
            else:
                reply = {"ok": False, "error": "bad request"}
            reply["restored"] = restored if first else None
            first = False
            connection.sendall(json.dumps(reply).encode("utf-8"))
    try:
        os.unlink(SOCK)
    except FileNotFoundError:
        pass


main()
`;

const clientSource = String.raw`
import json, os, signal, socket, subprocess, sys, time

PROJECT = sys.argv[1]
KERNEL = sys.argv[2]
RUN = ${JSON.stringify(sessionRunFolder)}
SOCK = os.path.join(RUN, PROJECT + ".sock")
request = sys.stdin.buffer.read()
seconds = json.loads(request).get("seconds", 120)


def connect():
    handle = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    handle.connect(SOCK)
    return handle


def end_kernel():
    try:
        with open(os.path.join(RUN, PROJECT + ".pid")) as handle:
            os.kill(int(handle.read().strip()), signal.SIGKILL)
    except Exception:
        pass
    try:
        os.unlink(SOCK)
    except FileNotFoundError:
        pass


state = "running"
try:
    connection = connect()
except OSError:
    end_kernel()
    os.makedirs(RUN, exist_ok=True)
    log = open(os.path.join(RUN, PROJECT + ".log"), "ab")
    subprocess.Popen([sys.executable, "-u", KERNEL, PROJECT], stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)
    state = "started"
    deadline = time.time() + 60
    while True:
        try:
            connection = connect()
            break
        except OSError:
            if time.time() > deadline:
                print(json.dumps({"ok": False, "error": "the session did not start", "kernel": "failed"}))
                sys.exit(0)
            time.sleep(0.05)

connection.settimeout(seconds + 90)
connection.sendall(request)
connection.shutdown(socket.SHUT_WR)
parts = []
try:
    while True:
        part = connection.recv(65536)
        if not part:
            break
        parts.append(part)
except socket.timeout:
    end_kernel()
    print(json.dumps({"ok": False, "error": "timeout", "kernel": "ended"}))
    sys.exit(0)
try:
    reply = json.loads(b"".join(parts))
except Exception:
    end_kernel()
    reply = {"ok": False, "error": "the session ended while it ran", "kernel": "ended"}
    print(json.dumps(reply))
    sys.exit(0)
reply["kernel"] = state
print(json.dumps(reply))
`;

function versionOf(source: string) {
  return createHash("sha256").update(source).digest("hex").slice(0, 12);
}

/** The scripts, by a name that changes when they do, so a machine never runs an older one. */
export const sessionScripts = {
  kernel: {
    path: `${sessionRunFolder}/kernel-${versionOf(kernelSource)}.py`,
    source: kernelSource,
  },
  client: {
    path: `${sessionRunFolder}/client-${versionOf(clientSource)}.py`,
    source: clientSource,
  },
} as const;

/** The exit a call ends with when the scripts are not on this machine yet. */
export const scriptsMissingExit = 97;

/** The command that asks a project's session to run one cell, read from stdin. */
export function sessionCommand(project: string) {
  const { kernel, client } = sessionScripts;
  return `[ -f ${kernel.path} ] && [ -f ${client.path} ] || exit ${String(scriptsMissingExit)}; exec python3 -I -S ${client.path} ${project} ${kernel.path}`;
}

/** What a cell asks of the session. */
export function sessionRequest(code: string, seconds: number) {
  return new TextEncoder().encode(
    JSON.stringify({ op: "run", code, seconds: Math.round(seconds) })
  );
}

const restoredSchema = z
  .object({
    values: z.number().int().nonnegative(),
    definitions: z.number().int().nonnegative(),
    lost: z.array(z.string()).max(1000),
  })
  .nullable()
  .optional();

const replySchema = z.object({
  ok: z.boolean(),
  result: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
  stdout: z.string().optional(),
  stderr: z.string().optional(),
  seconds: z.number().optional(),
  saved: z.array(z.string()).optional(),
  not_saved: z.array(z.string()).optional(),
  restored: restoredSchema,
  kernel: z.enum(["running", "started", "ended", "failed"]).optional(),
});
export type SessionReply = z.infer<typeof replySchema>;

/** The client's last line, read as a reply, or a plain failure when it said something else. */
export function readSessionReply(stdout: string): SessionReply {
  const line = stdout.trim().split("\n").at(-1) ?? "";
  try {
    const parsed = replySchema.safeParse(JSON.parse(line));
    if (parsed.success) return parsed.data;
  } catch {
    // Not a reply: said below.
  }
  return { ok: false, error: "the session gave no answer", kernel: "failed" };
}
