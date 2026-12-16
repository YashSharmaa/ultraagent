/**
 * The machine's own refusal of the network, read from the error classes its resolver and kernel
 * return, never from which program ran (decision PPR4). Made-up output only.
 */
import { describe, expect, it } from "vitest";
import { refusedTheNetwork } from "../egress";

const failed = (stderr: string, stdout = "") => ({
  exitCode: 1,
  stdout,
  stderr,
});

describe("a failed command that wanted the network (PPR4)", () => {
  it.each([
    "curl: (6) Could not resolve host: news.example.test",
    "wget: unable to resolve host address 'news.example.test'",
    "urllib.error.URLError: <urlopen error [Errno -3] Temporary failure in name resolution>",
    "socket.gaierror: [Errno -2] Name or service not known",
    "getaddrinfo EAI_AGAIN registry.example.test",
    "Error: getaddrinfo ENOTFOUND cdn.example.test",
    "connect ENETUNREACH 203.0.113.9:443",
    "ping: sendmsg: Network is unreachable",
  ])("is read as refused: %s", (stderr) => {
    expect(refusedTheNetwork(failed(stderr))).toBe(true);
  });

  it.each([
    "KeyError: 'amount'",
    "ValueError: could not convert string to float: 'n/a'",
    'Traceback (most recent call last):\n  File "run.py", line 3\nZeroDivisionError: division by zero',
  ])("is not read as refused: %s", (stderr) => {
    expect(refusedTheNetwork(failed(stderr))).toBe(false);
  });

  it("is never read from a command that worked", () => {
    expect(
      refusedTheNetwork({
        exitCode: 0,
        stdout: "",
        stderr: "Could not resolve host: a.example.test",
      })
    ).toBe(false);
  });
});
