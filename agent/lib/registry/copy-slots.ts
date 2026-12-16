/**
 * The control plane's reviewed words that tool seeds take in a trusted slot, as slot text read from
 * the control plane's own files and nowhere else (the registry release, decision PRG210): the
 * calendar link's offer and its "not yet" line (`tool/google-connect.offering`, `.not-yet`, batch
 * 4b part 1, PRG132) and make_audio's stock voices from the settings (`tool/make-audio`). Here, in a
 * file that only reads them, so the lint proves no word of code's own is put into them first.
 */
import controlPlane from "@config/control-plane";
import { audioMaking } from "@config/settings";
import { slotFromControlPlane } from "@core/control-plane/registry/slot-text";

/** The calendar link's offer, for google-connect's offering wording. */
export const calendarLinkOffer = slotFromControlPlane(
  controlPlane.copy.calendarLink.offer
);

/** The line where no calendar link can work yet, for google-connect's not-yet wording. */
export const calendarLinkNotYet = slotFromControlPlane(
  controlPlane.copy.calendarLink.notYet
);

/**
 * Each listed stock voice by its label and accent, said once in the tool's own words, so "a British
 * voice" finds its voice (DVC5), joined as make_audio's seed has them. Undefined: no choice.
 */
export const stockVoices =
  audioMaking.narration.voices.length > 0
    ? slotFromControlPlane(
        audioMaking.narration.voices
          .map((voice) => `${voice.label} (${voice.accent}, ${voice.about})`)
          .join("; ")
      )
    : undefined;
