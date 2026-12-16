// Records every outbound TCP destination a Node process opens, to the file named by
// NET_LOG, as host and port only. Loaded with --import, so it sees what a logging
// proxy cannot: traffic that never went through the composition's egress path.
//
// oxlint-disable -- This patches a Node internal from a preload, untyped by nature, in a test tool that never runs in the app. Typed rules have nothing to hold on to here.
import { appendFileSync } from "node:fs";
import net from "node:net";
import { processEnvironment } from "../../shared/environment/process.ts";

const file = processEnvironment().NET_LOG;
const original = net.Socket.prototype.connect;
net.Socket.prototype.connect = function connect(...args) {
  try {
    const target = Array.isArray(args[0]) ? args[0][0] : args[0];
    // Both forms exist in the wild: connect({ host, port }) and connect(port, host).
    const host =
      target && typeof target === "object"
        ? (target.host ?? target.path)
        : (args[1] ?? "localhost");
    const port =
      target && typeof target === "object"
        ? (target.port ?? "")
        : String(target);
    if (file) appendFileSync(file, `${host}:${port}\n`);
  } catch {
    // Logging must never change what the process does.
  }
  return original.apply(this, args);
};
