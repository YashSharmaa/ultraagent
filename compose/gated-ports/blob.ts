import { assertBlobKey } from "@core/ports/blob";
import type { BlobPort } from "@core/ports/blob";
import type { Ctl } from "@core/ports/common";
import type { PortGate } from "../gate";

/**
 * The first adapter a market may use is the store. Blob adapters mark no failure as
 * retryable, so a read in an outage fails rather than falling through to another store
 * that has never heard of the key. The key is checked here, before any adapter. A delete
 * only takes away, so it reaches the market's listed store whatever the market now allows
 * (`gate.releaseListed`, finding 83): a kill or a hold never keeps a person's bytes.
 */
export function gatedBlobPort(gate: PortGate): BlobPort {
  const keyed =
    <TResult>(
      invoke: (port: BlobPort, key: string, ctl: Ctl) => Promise<TResult>
    ) =>
    async (key: string, ctl: Ctl) => {
      assertBlobKey(key);
      return gate.call("blob", {}, ctl, (port) => invoke(port, key, ctl));
    };
  const released =
    <TResult>(
      invoke: (port: BlobPort, key: string, ctl: Ctl) => Promise<TResult>
    ) =>
    async (key: string, ctl: Ctl) => {
      assertBlobKey(key);
      return gate.releaseListed("blob", ctl, (port) => invoke(port, key, ctl));
    };
  return {
    put: async (key, bytes, options, ctl) => {
      assertBlobKey(key);
      await gate.call("blob", {}, ctl, (port) =>
        port.put(key, bytes, options, ctl)
      );
    },
    get: keyed((port, key, ctl) => port.get(key, ctl)),
    delete: released((port, key, ctl) => port.delete(key, ctl)),
    list: keyed((port, key, ctl) => port.list(key, ctl)),
    deletePrefix: released((port, key, ctl) => port.deletePrefix(key, ctl)),
    // A copy writes, so it is the market's own store, as a put is (C3A5).
    copy: async (from, to, ctl) => {
      assertBlobKey(from);
      assertBlobKey(to);
      await gate.call("blob", {}, ctl, (port) => port.copy(from, to, ctl));
    },
  };
}

/**
 * The store as a deletion reads it (A2G3): what it must find before it takes it out (a list, a link
 * state's owner) reaches the market's listed store whatever the market now allows, as its deletes
 * do, because finding what to delete only takes away. A deletion writes nothing.
 */
export function releasedBlobPort(gate: PortGate): BlobPort {
  const released =
    <TResult>(
      invoke: (port: BlobPort, key: string, ctl: Ctl) => Promise<TResult>
    ) =>
    async (key: string, ctl: Ctl) => {
      assertBlobKey(key);
      return gate.releaseListed("blob", ctl, (port) => invoke(port, key, ctl));
    };
  return {
    put: () => Promise.reject(new Error("A deletion writes nothing.")),
    get: released((port, key, ctl) => port.get(key, ctl)),
    delete: released((port, key, ctl) => port.delete(key, ctl)),
    list: released((port, key, ctl) => port.list(key, ctl)),
    deletePrefix: released((port, key, ctl) => port.deletePrefix(key, ctl)),
    copy: () => Promise.reject(new Error("A deletion writes nothing.")),
  };
}
