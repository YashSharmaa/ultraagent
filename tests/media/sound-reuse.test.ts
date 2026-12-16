/**
 * The same sound asked twice is made once (the sound round's verifier, SNY5). A made video whose
 * look refuses its stills, or a step the framework runs again, asks the vendor for the same music
 * and effects a second time; the vendor charges again and keeps both, and nothing can delete them.
 * `reusingSound` hands back the one already made, in the same conversation, for a while. Made-up
 * descriptions only.
 */
import { describe, expect, it } from "vitest";
import { madeVideo } from "@config/settings";
import { reusingSound } from "@agent/lib/media/sound-checks";
import type { Ctl } from "@core/ports/common";
import type {
  MusicRequest,
  SoundDescription,
  SoundEffectRequest,
  SoundPort,
} from "@core/ports/sound";

const ctl: Ctl = { market: "au", signal: AbortSignal.timeout(5_000) };

/** A checked description, as a test may make one: the port's own type, never a cast in production. */
function described(text: string): text is SoundDescription {
  return text.length > 0;
}

function asked(text: string): SoundDescription {
  if (!described(text)) throw new Error("empty");
  return text;
}

function fakePort(fails = 0) {
  const calls: string[] = [];
  let failing = fails;
  const made = (what: string) => {
    calls.push(what);
    if (failing > 0) {
      failing -= 1;
      return Promise.reject(new Error("the vendor did not answer"));
    }
    return Promise.resolve({
      bytes: new TextEncoder().encode(`${what}#${String(calls.length)}`),
      mediaType: "audio/mpeg",
    });
  };
  const port: Pick<SoundPort, "soundEffect" | "music"> = {
    soundEffect: (request: SoundEffectRequest) =>
      made(
        `effect:${request.prompt}:${String(request.seconds)}:${String(request.loop)}`
      ),
    music: (request: MusicRequest) =>
      made(`music:${request.prompt}:${String(request.seconds)}`),
  };
  return { port, calls };
}

/** A conversation of the test's own: what one process made is kept across tests, as in use. */
let conversations = 0;
function conversation(name: string) {
  conversations += 1;
  return `${name}-${String(conversations)}`;
}

const piano: MusicRequest = {
  prompt: asked("soft solo piano, calm"),
  seconds: 31,
};

describe("the same sound asked twice (SNY5)", () => {
  it("is made once in one conversation, and handed back the same", async () => {
    const { port, calls } = fakePort();
    const clock = { now: 0 };
    const c1 = conversation("c-1");
    const c2 = conversation("c-2");
    const first = await reusingSound(c1, port, () => clock.now).music(
      piano,
      ctl
    );
    clock.now += 60_000;
    const again = await reusingSound(c1, port, () => clock.now).music(
      piano,
      ctl
    );
    expect(calls).toHaveLength(1);
    expect(again.bytes).toEqual(first.bytes);
    // Asked at the same moment, as a step run twice would: still one.
    const both = await Promise.all([
      reusingSound(c2, port, () => clock.now).soundEffect(
        { prompt: asked("steady light rain"), seconds: 6, loop: true },
        ctl
      ),
      reusingSound(c2, port, () => clock.now).soundEffect(
        { prompt: asked("steady light rain"), seconds: 6, loop: true },
        ctl
      ),
    ]);
    expect(calls).toHaveLength(2);
    expect(both[1].bytes).toEqual(both[0].bytes);
  });

  it("is made again for another conversation, another length or loop, or once the while has passed", async () => {
    const { port, calls } = fakePort();
    const clock = { now: 0 };
    const c1 = conversation("c-1");
    const at = (id: string) => reusingSound(id, port, () => clock.now);
    await at(c1).music(piano, ctl);
    await at(conversation("c-9")).music(piano, ctl);
    await at(c1).music({ ...piano, seconds: 20 }, ctl);
    await at(c1).soundEffect(
      { prompt: asked("steady light rain"), seconds: 6, loop: true },
      ctl
    );
    await at(c1).soundEffect(
      { prompt: asked("steady light rain"), seconds: 6, loop: false },
      ctl
    );
    expect(calls).toHaveLength(5);
    clock.now += madeVideo.sound.reuseMs + 1;
    await at(c1).music(piano, ctl);
    expect(calls).toHaveLength(6);
  });

  it("keeps nothing that failed, so asking again asks the vendor again", async () => {
    const { port, calls } = fakePort(1);
    const sound = reusingSound(conversation("c-1"), port, () => 0);
    await expect(sound.music(piano, ctl)).rejects.toThrow(/did not answer/u);
    const made = await sound.music(piano, ctl);
    expect(calls).toHaveLength(2);
    expect(new TextDecoder().decode(made.bytes)).toMatch(/#2$/u);
  });

  it("holds at most its setting's count, the oldest going first", async () => {
    const { port, calls } = fakePort();
    const sound = reusingSound(conversation("c-1"), port, () => 0);
    for (let n = 0; n <= madeVideo.sound.reuseEntries; n += 1) {
      // oxlint-disable-next-line eslint/no-await-in-loop -- One after another, in order.
      await sound.music({ ...piano, seconds: 3 + n }, ctl);
    }
    const before = calls.length;
    await sound.music({ ...piano, seconds: 3 }, ctl);
    expect(calls.length).toBe(before + 1);
    await sound.music(
      { ...piano, seconds: 3 + madeVideo.sound.reuseEntries },
      ctl
    );
    expect(calls.length).toBe(before + 1);
  });
});
