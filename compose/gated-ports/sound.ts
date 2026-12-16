import type { SoundPort } from "@core/ports/sound";
import type { PortGate } from "../gate";

/**
 * Made sound and cleaned recordings (decisions MNS1 to MNS4). Making a sound effect or music is
 * behind `soundMaking`; cleaning a person's recording, which sends their voice to the vendor, is
 * behind `audioCleanup`, so a market can allow one without the other. Both on for the founders at
 * `internal` and off for testers (FD1).
 */
export function gatedSoundPort(gate: PortGate): SoundPort {
  return {
    soundEffect: (request, ctl) =>
      gate.call(
        "sound",
        { features: ["soundMaking"] },
        ctl,
        (port, _adapter, watched) => port.soundEffect(request, watched)
      ),
    music: (request, ctl) =>
      gate.call(
        "sound",
        { features: ["soundMaking"] },
        ctl,
        (port, _adapter, watched) => port.music(request, watched)
      ),
    isolateVoice: (request, ctl) =>
      gate.call(
        "sound",
        { features: ["audioCleanup"] },
        ctl,
        (port, _adapter, watched) => port.isolateVoice(request, watched)
      ),
  };
}
