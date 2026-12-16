/**
 * The server's ping on a phone's live-view socket (F55, CH-4, decision KF6), on a fake clock: a
 * phone that answers is pinged for as long as it stays; one that vanished with no close is cut
 * once it has said nothing for 30 s, once; any message counts as hearing it; and the phone's page
 * answers the ping at once without counting it as their input.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  liveHeartbeat,
  pingMessage,
  pongMessage,
  SocketHeartbeat,
} from "@agent/lib/live/heartbeat";
import { viewerScript } from "@agent/lib/live/viewer/script";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

function socket() {
  const sent: string[] = [];
  let cut = 0;
  const beat = new SocketHeartbeat({
    ping: () => {
      sent.push(pingMessage);
    },
    silent: () => {
      cut += 1;
    },
  });
  return { beat, sent, cuts: () => cut };
}

describe("the server's ping on the live view (KF6)", () => {
  it("pings every 10 s and keeps a phone that answers, for as long as it answers", () => {
    const { beat, sent, cuts } = socket();
    beat.start();
    for (let minute = 0; minute < 5; minute += 1) {
      vi.advanceTimersByTime(liveHeartbeat.everyMs);
      beat.heard();
    }
    expect(sent).toHaveLength(5);
    expect(cuts()).toBe(0);
    beat.stop();
  });

  it("cuts a phone silent for 30 s, once, and pings it no more", () => {
    const { beat, sent, cuts } = socket();
    beat.start();
    vi.advanceTimersByTime(liveHeartbeat.silentMs - 1);
    expect(cuts()).toBe(0);
    vi.advanceTimersByTime(liveHeartbeat.everyMs);
    expect(cuts()).toBe(1);
    const pings = sent.length;
    vi.advanceTimersByTime(5 * liveHeartbeat.silentMs);
    expect(cuts()).toBe(1);
    expect(sent).toHaveLength(pings);
  });

  it("keeps cutting nothing once stopped, as on a socket that closed", () => {
    const { beat, cuts } = socket();
    beat.start();
    beat.stop();
    vi.advanceTimersByTime(10 * liveHeartbeat.silentMs);
    expect(cuts()).toBe(0);
  });

  it("is answered by the phone's page at once, before anything else it reads", () => {
    expect(pingMessage).toBe('{"t":"ping"}');
    expect(pongMessage).toBe('{"t":"pong"}');
    expect(viewerScript).toContain(
      `if (m.t === "ping") { try { sock.send('${pongMessage}'); }`
    );
  });
});
