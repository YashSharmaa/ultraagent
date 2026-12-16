import type { VoicePort } from "@core/ports/voice";
import type { PortGate } from "../gate";

export function gatedVoicePort(gate: PortGate): VoicePort {
  return {
    // A recording asked for with its word times is its own feature, which a market turns on by
    // itself and an adapter declares on its own terms (decision MTH1); a voice note is not.
    transcribe: (request, ctl) =>
      gate.call(
        "voice",
        request.timed === true
          ? { features: ["timedTranscripts"], span: "voice.transcribe" }
          : {},
        ctl,
        (port, _adapter, watched) => port.transcribe(request, watched)
      ),
    // A narration is a file they asked for, its own feature apart from spoken replies (MNS1).
    speak: (request, ctl) =>
      gate.call(
        "voice",
        {
          features: [
            request.length === "narration" ? "narration" : "voiceReplies",
          ],
          span: "voice.speak",
        },
        ctl,
        (port, _adapter, watched) => port.speak(request, watched)
      ),
  };
}
