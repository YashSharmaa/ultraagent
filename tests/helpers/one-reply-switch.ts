/**
 * The one-reply rule (`oneReply` in `config/settings.ts`, decisions ONR1 to ONR12), switchable by a
 * test. A case about a mechanism that exists only where a turn may send more than one message (a
 * status line taken back, a partly landed reply, an unasked board) runs with it off, as a market
 * listed in `offIn` would; everything else runs with it as the file has it. Used as
 *
 *   vi.mock("@config/settings", async (importOriginal) =>
 *     (await import("@tests/helpers/one-reply-switch")).withOneReplySwitch(await importOriginal())
 *   );
 */
import { onTestFinished } from "vitest";
import type * as settings from "@config/settings";

interface OneReplySwitch {
  on: boolean | undefined;
}

/** Whether the rule holds in this test file's process; `undefined` is as the file has it. */
export const oneReplySwitch: OneReplySwitch = { on: undefined };

export function withOneReplySwitch(real: typeof settings): typeof settings {
  return {
    ...real,
    oneReply: {
      ...real.oneReply,
      get on() {
        return oneReplySwitch.on ?? real.oneReply.on;
      },
    },
  };
}

/** This test runs as a market listed in `oneReply.offIn` would, and the rule is back after it. */
export function oneReplyOffForThisTest() {
  oneReplySwitch.on = false;
  onTestFinished(() => {
    oneReplySwitch.on = undefined;
  });
}
