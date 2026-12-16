import type { SoundPort } from "@core/ports/sound";
import { describeAdapterContract } from "@tests/helpers/adapter-contract";
import { silentMp3 } from "@tests/helpers/fake-elevenlabs-audio";
import { elevenlabsSoundDefinition } from "./definition";

/**
 * The port takes only a checked description (the sound round, SNB; [Review R2]). Only tests stand a
 * text in for a checked one; in production only `core/media/made-sound.ts` makes one.
 */
type Described = Parameters<SoundPort["soundEffect"]>[0]["prompt"];

/** Every description in this file is made up and names no one, so each stands in for a checked one. */
function madeUpHere(_text: string): _text is Described {
  return true;
}

function described(text: string): Described {
  if (!madeUpHere(text)) throw new Error("Not a description of this file's.");
  return text;
}

describeAdapterContract("elevenlabs-sound", {
  definition: elevenlabsSoundDefinition,
  // Built at run time, and obviously not a key.
  env: { ELEVENLABS_API_KEY: ["fake", "x".repeat(24)].join("_") },
  expectedHost: "api.elevenlabs.io",
  respond: () =>
    new Response(Buffer.from(silentMp3(2)), {
      headers: { "content-type": "audio/mpeg" },
    }),
  exercise: async (port, ctl) => {
    await port.soundEffect(
      { prompt: described("a door creaking open"), seconds: 2 },
      ctl
    );
    await port.music(
      { prompt: described("calm piano for studying"), seconds: 10 },
      ctl
    );
  },
});
